"""Client-owned, independent nightly prices for channel rate plans."""

from flask import g
from sqlalchemy import select

from common import CommonMethodView

from ..extensions import db
from ..security import ApiError, audit, payload, require_tenant
from .models import DailyPlanRate, RoomRatePlan
from .routes import bool_value, date_range, get_room_type, money_value, text_value


def plan_json(plan):
    return {
        "id": plan.id,
        "roomTypeId": plan.room_type_id,
        "name": plan.name,
        "channel": plan.channel,
        "price": str(plan.base_price),
        "active": plan.active,
        "remoteRatePlanId": plan.remote_rate_plan_id,
        "environment": plan.environment,
        "propertyId": plan.property_id,
    }


def plan_for(tenant_id, identifier, *, lock_room=True):
    plan = db.session.scalar(
        select(RoomRatePlan)
        .where(RoomRatePlan.tenant_id == tenant_id, RoomRatePlan.id == identifier)
        .with_for_update()
    )
    if not plan or not plan.active:
        raise ApiError(422, "rate_plan_invalid", "Gói giá không tồn tại hoặc đã ngừng hoạt động.")
    get_room_type(tenant_id, plan.room_type_id, lock=lock_room)
    return plan


class SaveRoomRatePlanView(CommonMethodView):
    @staticmethod
    @require_tenant("settings.write")
    def dispatch_request(tenant_id):
        return save_room_rate_plan(tenant_id, payload())


def save_room_rate_plan(tenant_id, data, client=None, *, lock_room=True, mapping_only=False):
    if set(data) - {
        "id",
        "roomTypeId",
        "name",
        "channel",
        "price",
        "active",
        "remoteRatePlanId",
    }:
        raise ApiError(422, "rate_plan_invalid", "Thông tin gói giá không hợp lệ.")
    room = get_room_type(tenant_id, data.get("roomTypeId"), lock=lock_room)
    plan = (
        plan_for(tenant_id, data["id"], lock_room=lock_room)
        if data.get("id")
        else RoomRatePlan(tenant_id=tenant_id, room_type_id=room.id)
    )
    if plan.room_type_id != room.id:
        raise ApiError(422, "rate_plan_invalid", "Không thể chuyển gói giá sang loại phòng khác.")
    plan.name = text_value(data.get("name"), "Tên gói giá", 120)
    plan.channel = text_value(data.get("channel"), "Kênh bán", 40)
    if plan.channel in {"Direct", "Hotel"} and (
        data.get("remoteRatePlanId") or plan.remote_rate_plan_id
    ):
        raise ApiError(422, "direct_plan_ota_link", "Gói giá khách sạn không liên kết kênh OTA.")
    plan.base_price = money_value(data.get("price"))
    if plan.base_price <= 0:
        raise ApiError(422, "rate_plan_invalid", "Giá phải lớn hơn 0.")
    plan.active = bool_value(data.get("active", True))
    remote_id = data.get("remoteRatePlanId") or None
    if remote_id != plan.remote_rate_plan_id:
        if plan.remote_rate_plan_id:
            raise ApiError(
                409,
                "rate_plan_mapping_locked",
                "Gói đã liên kết Channex; cần đối soát trước khi đổi mã.",
            )
        if remote_id:
            from ..channels.client import ChannexClient, ProviderError
            from ..channels.client import remote_id as validate_id
            from ..channels.credentials import load_credentials
            from ..channels.models import ChannelConnection, ChannelMapping
            from ..channels.service import validate_mapping_target

            connection = db.session.scalar(
                select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
            )
            mapping = db.session.scalar(
                select(ChannelMapping).where(
                    ChannelMapping.tenant_id == tenant_id,
                    ChannelMapping.room_type_id == room.id,
                    ChannelMapping.active.is_(True) if not mapping_only else True,
                    ChannelMapping.pause_requested.is_(False),
                )
            )
            if not connection or not mapping:
                raise ApiError(
                    422,
                    "rate_plan_mapping_required",
                    "Ghép loại phòng với Channex trước khi liên kết gói giá.",
                )
            try:
                remote_id = validate_id(remote_id)
                client = client or ChannexClient(
                    connection.environment, load_credentials(connection)["apiKey"]
                )
                validate_mapping_target(
                    connection,
                    client,
                    mapping.remote_room_type_id,
                    remote_id,
                    [],
                    (g.tenant.settings or {}).get("currency", "VND"),
                )
            except ProviderError as failure:
                raise ApiError(
                    422,
                    failure.code,
                    "Chưa xác minh được gói Channex đúng loại phòng. Kiểm tra liên kết và thử lại.",
                ) from None
            plan.environment, plan.property_id = connection.environment, connection.property_id
        plan.remote_rate_plan_id = remote_id
    if plan.remote_rate_plan_id and not plan.active:
        raise ApiError(
            409,
            "rate_plan_mapping_locked",
            "Đóng bán và đối soát gói OTA trước khi ngừng gói đã liên kết.",
        )
    db.session.add(plan)
    db.session.flush()
    audit(
        "channel.rate_plan_linked" if mapping_only else "rate_plan.saved",
        "rate_plan",
        plan.id,
        {"roomTypeId": room.id},
    )
    if plan.remote_rate_plan_id and not mapping_only:
        audit(
            "rates.saved",
            "room_type",
            room.id,
            {
                "ratePlanId": plan.id,
            },
        )
    return plan_json(plan)


class SavePlanPricesView(CommonMethodView):
    @staticmethod
    @require_tenant("settings.write")
    def dispatch_request(tenant_id, plan_id):
        plan = plan_for(tenant_id, plan_id)
        data = payload()
        if set(data) - {"start", "end", "stopSell"} or "stopSell" not in data:
            raise ApiError(422, "rate_plan_invalid", "Dùng nhập nhanh để cập nhật giá gói.")
        days = date_range(data.get("start"), data.get("end"))
        stopped = bool_value(data["stopSell"])
        for day in days:
            row = db.session.scalar(
                select(DailyPlanRate).where(
                    DailyPlanRate.tenant_id == tenant_id,
                    DailyPlanRate.rate_plan_id == plan.id,
                    DailyPlanRate.date == day,
                )
            )
            if row is None:
                row = DailyPlanRate(
                    tenant_id=tenant_id, rate_plan_id=plan.id, date=day, price=plan.base_price
                )
                db.session.add(row)
            row.stop_sell = stopped
        audit(
            "rates.saved" if plan.remote_rate_plan_id else "rate_plan_prices.saved",
            "room_type",
            plan.room_type_id,
            {"start": data["start"], "end": data["end"], "ratePlanId": plan.id},
        )
        from ..channels.save_status import ari_save_status

        return {
            "savedDays": len(days),
            "channelSync": ari_save_status(tenant_id, eligible=bool(plan.remote_rate_plan_id)),
        }


class DirectRatePlansView(CommonMethodView):
    @staticmethod
    @require_tenant("reservations.write")
    def dispatch_request(tenant_id):
        plans = db.session.scalars(
            select(RoomRatePlan)
            .where(
                RoomRatePlan.tenant_id == tenant_id,
                RoomRatePlan.active.is_(True),
                RoomRatePlan.channel.in_(["Direct", "Hotel"]),
                RoomRatePlan.remote_rate_plan_id.is_(None),
            )
            .order_by(RoomRatePlan.name)
        )
        return {"ratePlans": [plan_json(plan) for plan in plans]}
