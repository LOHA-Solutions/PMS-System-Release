"""Explicit manual ARI sends execute now while retaining a durable audit record."""

from flask import current_app, g, request
from sqlalchemy import select

from ..core_models import utcnow
from ..extensions import db
from ..pricing.engine import business_date
from ..security import ApiError, audit, set_context
from .ari_window import selected_window
from .models import ChannelJob


def publish_now(tenant_id, connection, details):
    from .publication import publisher_lock, recover_jobs
    from .queue_policy import blocked
    from .routes import job_json
    from .service import TRANSPORT_ERRORS, _process_jobs, queue_job

    selected_window(details.get("start"), details.get("end"), business_date(g.tenant))
    reason = blocked(connection, "push_ari", details)
    if reason:
        raise ApiError(409, "channel_queue_paused", reason)

    if connection.ari_available_at and connection.ari_available_at > utcnow():
        raise ApiError(
            409,
            "channel_ari_pacing",
            "Chưa đến lượt gửi ARI tiếp theo. Vui lòng thử lại sau thời điểm hiển thị.",
            {"availableAt": connection.ari_available_at.isoformat()},
        )
    with publisher_lock(tenant_id) as acquired:
        if not acquired:
            raise ApiError(
                409,
                "channel_inventory_publishing",
                "Khách sạn đang có lượt đồng bộ khác. Vui lòng đợi lượt đó hoàn tất rồi gửi lại.",
            )
        row = queue_job(tenant_id, g.user.id, "push_ari", {**details, "manualImmediate": True})
        row.available_at = min(row.available_at, utcnow())  # not after an earlier failure
        identifier, actor_id = row.id, g.user.id
        support = (request.endpoint or "").startswith("channels.support_")
        audit(
            "channel.manual_processing_requested", "channel_job", identifier, {"kind": "push_ari"}
        )
        db.session.commit()
        # The publication mutex stays held while the normal worker releases the
        # tenant mutation lock for network I/O and rechecks before final opening.
        with current_app.app_context():
            recover_jobs(tenant_id)
            _process_jobs(tenant_id, limit=1, target_job_id=identifier, retry_errors=False)
        set_context(actor_id, tenant_id, is_system=support, channel_support=support)
        saved = db.session.scalar(
            select(ChannelJob)
            .where(ChannelJob.tenant_id == tenant_id, ChannelJob.id == identifier)
            .with_for_update()
        )
        if saved.status == "queued" and saved.error_code:
            return {**job_json(saved), "syncStatus": "pending", "otaDeliveryVerified": False}, 202
        if saved.status == "queued":
            saved.status, saved.error_code, saved.completed_at = (
                "failed",
                "channel_job_not_ready",
                utcnow(),
            )
            audit(
                "channel.sync_error",
                "channel_job",
                identifier,
                {"kind": "push_ari", "errorCode": saved.error_code},
            )
            db.session.commit()
            set_context(actor_id, tenant_id, is_system=support, channel_support=support)
        result = job_json(saved)
        if saved.status != "succeeded":
            # Not 502: Cloudflare replaces that body and the browser sees no reason.
            raise ApiError(
                503 if saved.error_code in TRANSPORT_ERRORS else 422,
                saved.error_code or "channel_publish_interrupted",
                "Chưa hoàn tất đồng bộ với Channex. Kiểm tra lỗi và các mã tác vụ đã được tiếp nhận trong lịch sử trước khi gửi lại.",
                {"job": result},
            )
        return {**result, "syncStatus": "accepted", "otaDeliveryVerified": False}, 200
