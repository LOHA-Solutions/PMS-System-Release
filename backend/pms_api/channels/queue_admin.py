"""Hotel-scoped admin controls using the same durable worker and publication locks."""

from flask import current_app, g
from sqlalchemy import case, func, or_, select

from common import CommonMethodView

from ..core_models import utcnow
from ..extensions import db
from ..security import ApiError, audit, payload
from ..worker_health import WorkerHeartbeat
from .access import authorize_channel_support, require_channel_access
from .models import ChannelJob
from .queue_policy import blocked, policy
from .routes import connection, connection_json, job_json


def worker_status(tenant_id, now):
    rows = list(
        db.session.scalars(
            select(WorkerHeartbeat).where(
                WorkerHeartbeat.kind == "channels",
                or_(WorkerHeartbeat.tenant_id.is_(None), WorkerHeartbeat.tenant_id == tenant_id),
            )
        )
    )
    if not rows:
        return {
            "status": "missing",
            "lastSeenAt": None,
            "lastSuccessAt": None,
            "ageSeconds": None,
            "intervalSeconds": None,
            "staleAfterSeconds": None,
        }
    row = max(rows, key=lambda item: item.last_seen_at)
    age = max(0, int((now - row.last_seen_at).total_seconds()))
    stale_after = max(120, row.interval_seconds * 3)
    fresh = (now - row.last_seen_at).total_seconds() <= stale_after
    return {
        "status": "ok" if fresh and row.last_success_at else "starting" if fresh else "stale",
        "lastSeenAt": row.last_seen_at.isoformat(),
        "lastSuccessAt": row.last_success_at.isoformat() if row.last_success_at else None,
        "ageSeconds": age,
        "intervalSeconds": row.interval_seconds,
        "staleAfterSeconds": stale_after,
    }


def blocked_reason(row, config, now):
    from .service import waits_for_reconciliation

    if config and blocked(config, row.kind, row.payload):
        return blocked(config, row.kind, row.payload)
    if row.payload.get("supersededRange"):
        return "Khoảng ngày đã được thay thế."
    if row.status != "queued":
        return "Tác vụ không ở trạng thái chờ."
    if not config or not config.active:
        return "Kết nối đang tạm dừng."
    if row.available_at > now:
        return "Chưa đến thời điểm thử lại."
    if (
        row.kind in {"push_ari", "pause_mapping"}
        and config.ari_available_at
        and config.ari_available_at > now
    ):
        return "Đang chờ nhịp gửi ARI của Channex."
    if waits_for_reconciliation(row, config):
        return "Cần đối chiếu tồn phòng trước khi gửi ARI."
    if row.kind == "setup_webhook" and not current_app.config.get("CHANNEX_WEBHOOK_BASE_URL"):
        return "Chưa cấu hình địa chỉ HTTPS nhận webhook."
    return None


def waiting_reason(row, config, now, worker):
    """Explain automatic waiting without disabling independent manual processing."""
    if row.status != "queued":
        return None
    return blocked_reason(row, config, now) or {
        "missing": "Chưa có worker nền cho khách sạn này. Cần khởi động dịch vụ Channex worker.",
        "stale": "Worker nền mất phản hồi. Cần kiểm tra và khởi động lại dịch vụ Channex worker.",
        "starting": "Worker đang khởi động, chưa hoàn tất lượt kiểm tra đầu tiên.",
    }.get(worker["status"], "Đang chờ worker nền lấy tác vụ.")


def queue_summary(tenant_id):
    now = utcnow()
    config = connection(tenant_id)
    worker = worker_status(tenant_id, now)
    counts = {
        status: 0 for status in ("queued", "processing", "succeeded", "failed", "needs_review")
    }
    counts.update(
        dict(
            db.session.execute(
                select(ChannelJob.status, func.count())
                .where(
                    ChannelJob.tenant_id == tenant_id,
                )
                .group_by(ChannelJob.status)
            ).all()
        )
    )
    rows = db.session.scalars(
        select(ChannelJob)
        .where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.status.in_(("queued", "processing", "failed", "needs_review")),
        )
        .order_by(
            case((ChannelJob.status == "processing", 0), else_=1),
            ChannelJob.created_at,
            ChannelJob.id,
        )
        .limit(25)
    )
    return {
        "checkedAt": now.isoformat(),
        "worker": worker,
        "policy": policy(config) if config else None,
        "counts": counts,
        "connection": connection_json(config) if config else None,
        "webhookRegistrationAvailable": bool(current_app.config.get("CHANNEX_WEBHOOK_BASE_URL")),
        "items": [
            {
                **job_json(row),
                "availableAt": row.available_at.isoformat(),
                "canRun": blocked_reason(row, config, now) is None,
                "blockedReason": blocked_reason(row, config, now),
                "waitingReason": waiting_reason(row, config, now, worker),
                "canRetry": row.status in {"failed", "needs_review"}
                and not row.payload.get("supersededRange"),
            }
            for row in rows
        ],
    }


def confirmed(allowed=()):
    data = payload()
    if set(data) != {"confirm", *allowed} or data.get("confirm") is not True:
        raise ApiError(
            422,
            "channel_confirmation_required",
            "Xác nhận thực hiện tác vụ cho khách sạn đang chọn.",
        )
    return data


def execute_selected(tenant_id, row):
    from .service import process_jobs

    identifier = row.id
    reason = blocked_reason(row, connection(tenant_id), utcnow())
    if reason:
        raise ApiError(409, "channel_job_not_ready", reason)
    audit("channel.manual_processing_requested", "channel_job", identifier, {"kind": row.kind})
    # Release the caller's tenant lock before entering the worker's own transaction.
    # A separate app context also isolates SQLAlchemy sessions and Flask g/auth state.
    db.session.commit()
    with current_app.app_context():
        processed = process_jobs(tenant_id, limit=1, target_job_id=identifier)
    authorize_channel_support(tenant_id, "channels.view")
    saved = db.session.scalar(
        select(ChannelJob).where(ChannelJob.tenant_id == tenant_id, ChannelJob.id == identifier)
    )
    return {"processed": processed, "job": job_json(saved), "queue": queue_summary(tenant_id)}


class QueueView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.view")
    def dispatch_request(tenant_id):
        from ..admin.channex_remote import query_values

        query_values(set())
        return queue_summary(tenant_id)


class RunJobView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.write")
    def dispatch_request(tenant_id, job_id):
        confirmed()
        row = db.session.scalar(
            select(ChannelJob).where(ChannelJob.tenant_id == tenant_id, ChannelJob.id == job_id)
        )
        if row is None:
            raise ApiError(404, "not_found", "Không tìm thấy tác vụ.")
        return execute_selected(tenant_id, row)


class SetupView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.write")
    def dispatch_request(tenant_id):
        from .service import queue_job

        data = confirmed({"kind"})
        if not isinstance(data["kind"], str) or data["kind"] not in {
            "setup_webhook",
            "pull_bookings",
        }:
            raise ApiError(
                422, "invalid_channel_job", "Chỉ chọn thiết lập webhook hoặc kiểm tra booking."
            )
        connection(tenant_id, active=True)
        if data["kind"] == "setup_webhook" and not current_app.config.get(
            "CHANNEX_WEBHOOK_BASE_URL"
        ):
            raise ApiError(
                422,
                "webhook_registration_unavailable",
                "Chưa cấu hình địa chỉ HTTPS nhận webhook; kết nối API vẫn được giữ.",
            )
        row = queue_job(tenant_id, g.user.id, data["kind"], {})
        return execute_selected(tenant_id, row)


class PolicyView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.write")
    def dispatch_request(tenant_id):
        from .queue_policy import put

        config = connection(tenant_id)
        if config is None:
            raise ApiError(
                409, "channel_unconfigured", "Thiết lập kết nối trước khi cấu hình tác vụ."
            )
        put(config, payload())
        audit(
            "channel.queue_policy_updated",
            "channel_connection",
            config.id,
            {"version": policy(config)["version"]},
        )
        return queue_summary(tenant_id)


class ResumeQueueView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.write")
    def dispatch_request(tenant_id):
        from .queue_policy import resume

        data = confirmed({"version"})
        config = connection(tenant_id, active=True)
        resume(config, data["version"])
        audit(
            "channel.queue_resumed",
            "channel_connection",
            config.id,
            {"version": policy(config)["version"]},
        )
        return queue_summary(tenant_id)
