"""Hotel owners read hotel activity; employees read only their own actor."""

from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import g, request
from sqlalchemy import func, or_, select

from common import CommonMethodView

from ..catalog.routes import parse_date
from ..core_models import AuditLog, TenantUser, User
from ..extensions import db
from ..security import ApiError, require_tenant

CATEGORIES = {
    "reservation",
    "guest",
    "room",
    "master",
    "rates",
    "room_to_sell",
    "rate_plan",
    "channel",
    "channex",
    "pricing",
    "inventory",
    "pos",
    "cashbook",
    "night_audit",
    "membership",
}
# Categories whose events do not all start with the category's own name.
EVENT_PREFIXES = {
    "room": ("room", "housekeeping"),
    "master": ("master", "settings", "notifications"),
    "rate_plan": ("rate_plan", "rate_plan_prices"),
    "cashbook": ("cash", "commission"),
    "night_audit": ("night_audit", "reconciliation"),
}


def tenant_actor_ids(tenant_id):
    """Ordinary hotel members, including disabled members' historical actions."""
    return (
        select(TenantUser.user_id)
        .join(User, User.id == TenantUser.user_id)
        .where(TenantUser.tenant_id == tenant_id, User.global_role == "USER")
    )


class TenantActivityView(CommonMethodView):
    @staticmethod
    @require_tenant("profile.view")
    def dispatch_request(tenant_id):
        allowed = {"scope", "userId", "category", "start_date", "end_date", "page", "pageSize"}
        if set(request.args) - allowed or any(
            len(request.args.getlist(key)) != 1 for key in request.args
        ):
            raise ApiError(422, "invalid_filter", "Bộ lọc lịch sử không hợp lệ.")
        owner = g.role == "HOTEL_OWNER"
        scope = request.args.get("scope", "all" if owner else "own")
        if scope not in {"all", "own"}:
            raise ApiError(422, "invalid_filter", "Phạm vi lịch sử không hợp lệ.")
        actor = request.args.get("userId")
        if (scope == "all" and not owner) or (actor and not owner and actor != g.user.id):
            raise ApiError(403, "activity_scope_denied", "Bạn chỉ có quyền xem thao tác của mình.")
        if actor is not None and (not actor.strip() or len(actor) > 40):
            raise ApiError(422, "invalid_filter", "Người thao tác không hợp lệ.")
        # Scope both the action and its actor to this hotel. Support/automation
        # can write tenant-tagged logs without being part of the hotel's staff.
        # Retain past actions of disabled members whose membership still exists.
        conditions = [
            AuditLog.tenant_id == tenant_id,
            AuditLog.user_id.in_(tenant_actor_ids(tenant_id)),
        ]
        if scope == "own":
            conditions.append(AuditLog.user_id == g.user.id)
        elif actor:
            conditions.append(AuditLog.user_id == actor)
        category = request.args.get("category")
        if category is not None:
            if category not in CATEGORIES:
                raise ApiError(422, "invalid_filter", "Nhóm thao tác không hợp lệ.")
            conditions.append(
                or_(
                    *(
                        AuditLog.event.startswith(prefix + ".", autoescape=True)
                        for prefix in EVENT_PREFIXES.get(category, (category,))
                    )
                )
            )
        zone_name = (g.tenant.settings or {}).get("timezone") or "Asia/Ho_Chi_Minh"
        try:
            zone = ZoneInfo(zone_name)
        except ValueError, TypeError, ZoneInfoNotFoundError:
            raise ApiError(422, "invalid_timezone", "Múi giờ khách sạn không hợp lệ.") from None
        start = parse_date(request.args["start_date"]) if "start_date" in request.args else None
        end = parse_date(request.args["end_date"]) if "end_date" in request.args else None
        if start and end and start > end:
            raise ApiError(422, "invalid_dates", "Đến ngày không được trước Từ ngày.")
        if start:
            conditions.append(AuditLog.created_at >= datetime.combine(start, time.min, zone))
        if end:
            if end.year == 9999 and end.month == 12 and end.day == 31:
                raise ApiError(422, "invalid_dates", "Ngày kết thúc vượt phạm vi hỗ trợ.")
            conditions.append(
                AuditLog.created_at < datetime.combine(end + timedelta(days=1), time.min, zone)
            )
        try:
            page, size = int(request.args.get("page", "1")), int(request.args.get("pageSize", "25"))
        except ValueError:
            raise ApiError(422, "invalid_pagination", "Phân trang không hợp lệ.") from None
        if not 1 <= page <= 100000 or not 1 <= size <= 100:
            raise ApiError(422, "invalid_pagination", "Mỗi trang tối đa 100 lượt thao tác.")
        total = db.session.scalar(select(func.count()).select_from(AuditLog).where(*conditions))
        rows = list(
            db.session.scalars(
                select(AuditLog)
                .where(*conditions)
                .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
                .offset((page - 1) * size)
                .limit(size)
            )
        )
        actors = dict(
            db.session.execute(
                select(User.id, User.name).where(
                    User.id.in_({row.user_id for row in rows if row.user_id})
                )
            ).all()
        )
        return {
            "scope": scope,
            "canViewAll": owner,
            "timezone": zone_name,
            "auditLogs": [
                {
                    "id": row.id,
                    "userId": row.user_id,
                    "userName": actors.get(row.user_id, ""),
                    "event": row.event,
                    "entityType": row.entity_type,
                    "entityId": row.entity_id,
                    "ipAddress": row.ip_address,
                    "createdAt": row.created_at.isoformat(),
                }
                for row in rows
            ],
            "pagination": {
                "page": page,
                "pageSize": size,
                "totalItems": total,
                "totalPages": (total + size - 1) // size,
            },
        }
