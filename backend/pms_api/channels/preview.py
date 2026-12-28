"""Read-only preview of the validated outbound ARI snapshot."""

from datetime import date

from flask import g
from sqlalchemy import select

from common import CommonMethodView, RequestData

from ..admin.channex_remote import query_values
from ..catalog.models import DailyPlanRate, DailyRate, RoomType
from ..extensions import db
from ..security import ApiError
from . import service
from .access import require_channel_access
from .client import ProviderError
from .credentials import load_credentials, valid_secret
from .models import ChannelMapping
from .onboarding import require_reconciled
from .routes import connection


class AriPreviewView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.view")
    def dispatch_request(tenant_id):
        start, end = RequestData.date_range()
        query_values({"start", "end", "start_date", "end_date"})
        details = {"start": start, "end": end}
        days = service.window(start, end)
        saved = connection(tenant_id, active=True)
        require_reconciled(saved)
        try:
            credentials = load_credentials(saved)
            if not valid_secret(credentials.get("apiKey")):
                raise ProviderError("credentials_unavailable")
            client = service.ChannexClient(saved.environment, credentials["apiKey"])
            snapshot = service.ari_snapshot(tenant_id, saved, client, details)
        except ProviderError as error:
            raise ApiError(
                503
                if error.retryable
                or error.code in {"credentials_unavailable", "credential_storage_unavailable"}
                else 422,
                error.code,
                "Chưa thể xem trước giá OTA. Kiểm tra kết nối, ghép nối và giá đang mở bán.",
            ) from None
        mappings = db.session.scalars(
            select(ChannelMapping).where(
                ChannelMapping.tenant_id == tenant_id,
                ChannelMapping.active.is_(True),
            )
        ).all()
        types = {row.remote_room_type_id: row.room_type_id for row in mappings}
        # A Channex rate plan sells at the prices of the PMS plan linked to it, or else at
        # those of the room type.
        plans = {
            plan.remote_rate_plan_id: plan.id
            for plan in service.linked_plans(saved, types.values())
        }
        linked = {(row.remote_rate_plan_id, row.remote_room_type_id) for row in mappings}
        if any(
            room not in types or (rate not in plans and (rate, room) not in linked)
            for rate, room in snapshot.rooms.items()
        ):
            raise ApiError(
                409, "channel_snapshot_changed", "Ghép nối vừa thay đổi. Tải lại giá xem trước."
            )
        room_names = dict(
            db.session.execute(
                select(RoomType.id, RoomType.name).where(
                    RoomType.tenant_id == tenant_id,
                    RoomType.id.in_(types.values()),
                )
            ).all()
        )
        daily = {
            tuple(row)
            for model, owner, owners in (
                (DailyRate, DailyRate.room_type_id, types.values()),
                (DailyPlanRate, DailyPlanRate.rate_plan_id, plans.values()),
            )
            for row in db.session.execute(
                select(owner, model.date).where(
                    model.tenant_id == tenant_id, owner.in_(owners), model.date.in_(days)
                )
            )
        }
        stock = {
            (row["room_type_id"], row["date"]): row["availability"] for row in snapshot.availability
        }
        currency = (g.tenant.settings or {}).get("currency", "VND")
        return {
            "start": start,
            "end": end,
            "currency": currency,
            "inventoryHeld": snapshot.held > 0 or service.bookings_pending(tenant_id),
            "warning": "Giá OTA dùng giá cơ bản hoặc giá theo ngày. Quy tắc cuối tuần, số đêm, voucher và khuyến mãi PMS không tự áp dụng lên OTA.",
            "rows": [
                {
                    "date": row["date"],
                    "roomTypeId": types[remote_type],
                    "roomTypeName": room_names[types[remote_type]],
                    "priceSource": "daily"
                    if (
                        plans.get(row["rate_plan_id"], types[remote_type]),
                        date.fromisoformat(row["date"]),
                    )
                    in daily
                    else "base",
                    "rate": row.get("rate"),
                    "currency": currency,
                    "channexRoomTypeId": remote_type,
                    "channexRatePlanId": row["rate_plan_id"],
                    "availability": stock[remote_type, row["date"]],
                    "stopSell": row["stop_sell"],
                    "minStayArrival": row["min_stay_arrival"],
                    "minStayThrough": row["min_stay_through"],
                    "maxStay": row["max_stay"],
                    "closedToArrival": row["closed_to_arrival"],
                    "closedToDeparture": row["closed_to_departure"],
                }
                for row in snapshot.restrictions
                for remote_type in [snapshot.rooms[row["rate_plan_id"]]]
            ],
        }
