"""Atomic room/rate mapping editor shared by tenant and support workspaces."""

import hashlib
import json
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal, InvalidOperation

from flask import g
from sqlalchemy import select

from common import CommonMethodView

from ..catalog.models import DailyPlanRate, DailyRate, RoomRatePlan, RoomType
from ..catalog.rate_plans import plan_json, save_room_rate_plan
from ..extensions import db
from ..security import ApiError, audit, payload
from .access import require_channel_access
from .client import ChannexClient, ProviderError
from .credentials import load_credentials, valid_secret
from .models import ChannelConnection, ChannelMapping
from .onboarding import invalidate_inventory
from .routes import mapping_json, save_mapping, uuid_input

POLICY_KEY = "_mappingWorkspace"


def policy_for(connection):
    return (connection.onboarding_state or {}).get(POLICY_KEY, {}) if connection else {}


def allocated_stock(connection, room_id, available):
    ratio = Decimal(str(policy_for(connection).get("rooms", {}).get(room_id, 100)))
    return max(0, int((Decimal(available) * ratio / 100).to_integral_value(rounding=ROUND_DOWN)))


def adjusted_price(connection, rate_id, price):
    percent = Decimal(str(policy_for(connection).get("rates", {}).get(rate_id, 0)))
    return (Decimal(price) * (1 + percent / 100)).quantize(
        Decimal("0.0001"), rounding=ROUND_HALF_UP
    )


def workspace_snapshot(tenant_id, configuration):
    rooms = list(
        db.session.scalars(
            select(RoomType)
            .where(RoomType.tenant_id == tenant_id, RoomType.active.is_(True))
            .order_by(RoomType.id)
        )
    )
    mappings = list(
        db.session.scalars(
            select(ChannelMapping)
            .where(ChannelMapping.tenant_id == tenant_id)
            .order_by(ChannelMapping.id)
        )
    )
    plans = list(
        db.session.scalars(
            select(RoomRatePlan)
            .where(RoomRatePlan.tenant_id == tenant_id, RoomRatePlan.active.is_(True))
            .order_by(RoomRatePlan.id)
        )
    )
    state = {
        "environment": configuration.environment if configuration else None,
        "propertyId": configuration.property_id if configuration else None,
        "roomTypes": [
            {"id": room.id, "name": room.name, "price": str(room.base_price)} for room in rooms
        ],
        "mappings": [mapping_json(row) for row in mappings],
        "ratePlans": [plan_json(row) for row in plans],
        "policy": policy_for(configuration),
    }
    state["revision"] = hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()
    return state


def percentage(value, low, high):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ApiError(422, "mapping_percentage_invalid", "Tỷ lệ phải là một số hợp lệ.")
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not low <= number <= high or number.as_tuple().exponent < -2:
            raise InvalidOperation
    except InvalidOperation:
        raise ApiError(
            422,
            "mapping_percentage_invalid",
            f"Tỷ lệ phải từ {low} đến {high}, tối đa 2 chữ số thập phân.",
        ) from None
    return str(number)


class CachedCatalog:
    def __init__(self, client):
        self.client, self.cache = client, {}

    def catalog(self, resource, property_id):
        key = resource, property_id
        if key not in self.cache:
            self.cache[key] = self.client.catalog(resource, property_id)
        return self.cache[key]


def catalog_plan(tenant_id, configuration, client, room, remote_room, remote_rate):
    """Select a real provider product; never create a freely named OTA product here."""
    from .service import catalog_options

    try:
        catalog = catalog_options(
            configuration, client, (g.tenant.settings or {}).get("currency", "VND")
        )
    except ProviderError as error:
        raise ApiError(
            503 if error.retryable else 422,
            error.code,
            "Chưa đọc được danh mục gói Channex. Tải lại trước khi ghép.",
        ) from None
    remote = next((rate for rate in catalog["ratePlans"] if rate["id"] == remote_rate), None)
    if not remote or remote["roomTypeId"] != remote_room or not remote["supported"]:
        raise ApiError(422, "rate_plan_invalid", "Chọn gói Channex có sẵn thuộc đúng hạng phòng.")
    linked = db.session.scalar(
        select(RoomRatePlan).where(
            RoomRatePlan.tenant_id == tenant_id,
            RoomRatePlan.environment == configuration.environment,
            RoomRatePlan.property_id == configuration.property_id,
            RoomRatePlan.remote_rate_plan_id == remote_rate,
        )
    )
    if linked:
        if not linked.active or linked.room_type_id != room["id"]:
            raise ApiError(
                409,
                "rate_plan_mapping_locked",
                "Gói đã liên kết với nguồn khác; cần đối soát trước khi đổi.",
            )
        return plan_json(linked)
    name = remote["name"]
    if len(name) > 120 or db.session.scalar(
        select(RoomRatePlan.id).where(
            RoomRatePlan.tenant_id == tenant_id,
            RoomRatePlan.room_type_id == room["id"],
            RoomRatePlan.name == name,
        )
    ):
        raise ApiError(
            409,
            "rate_plan_source_conflict",
            "Tên gói đã có trong PMS hoặc quá dài. Chọn gói PMS hiện có để ghép.",
        )
    return {
        "roomTypeId": room["id"],
        "name": name,
        "channel": "Channex",
        "price": room["price"],
        "active": True,
        "_fromCatalog": True,
    }


class MappingWorkspaceView(CommonMethodView):
    @staticmethod
    @require_channel_access("channels.view")
    def get(tenant_id):
        configuration = db.session.scalar(
            select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
        )
        return workspace_snapshot(tenant_id, configuration)

    @staticmethod
    @require_channel_access("channels.write")
    def put(tenant_id):
        data = payload()
        if (
            set(data) != {"revision", "rooms"}
            or not isinstance(data["rooms"], list)
            or not 1 <= len(data["rooms"]) <= 50
        ):
            raise ApiError(422, "mapping_workspace_invalid", "Chọn từ 1 đến 50 hạng phòng để lưu.")
        configuration = db.session.scalar(
            select(ChannelConnection)
            .where(ChannelConnection.tenant_id == tenant_id)
            .with_for_update()
        )
        if not configuration:
            raise ApiError(
                409, "channel_unconfigured", "Kết nối khách sạn Channex trước khi ghép phòng."
            )
        before = workspace_snapshot(tenant_id, configuration)
        if data["revision"] != before["revision"]:
            raise ApiError(
                409,
                "mapping_workspace_changed",
                "Cấu hình đã thay đổi. Tải lại trước khi lưu để tránh ghi đè.",
            )
        try:
            credentials = load_credentials(configuration)
            if not valid_secret(credentials.get("apiKey")):
                raise ProviderError("credentials_unavailable")
            client = CachedCatalog(ChannexClient(configuration.environment, credentials["apiKey"]))
        except ProviderError as error:
            raise ApiError(
                503, error.code, "Không đọc được khóa Channex. Kiểm tra kết nối rồi thử lại."
            ) from None
        policy = {
            "rooms": dict(before["policy"].get("rooms", {})),
            "rates": dict(before["policy"].get("rates", {})),
        }
        plans = {row["id"]: row for row in before["ratePlans"]}
        previous = {row["channexRoomTypeId"]: row for row in before["mappings"]}
        policy_invalidated = False
        seen_rooms, seen_local, seen_rates, seen_plans = set(), set(), set(), set()
        for room in data["rooms"]:
            if not isinstance(room, dict) or set(room) != {
                "remoteRoomId",
                "roomTypeId",
                "active",
                "primaryRatePlanId",
                "allocationPercent",
                "ratePlans",
            }:
                raise ApiError(
                    422, "mapping_workspace_invalid", "Thông tin hạng phòng không hợp lệ."
                )
            remote_room = uuid_input(room["remoteRoomId"])
            primary = uuid_input(room["primaryRatePlanId"])
            local_room = room["roomTypeId"]
            if not isinstance(room["active"], bool):
                raise ApiError(422, "mapping_workspace_invalid", "Trạng thái gửi giá không hợp lệ.")
            if (
                not isinstance(local_room, str)
                or remote_room in seen_rooms
                or local_room in seen_local
            ):
                raise ApiError(
                    422,
                    "mapping_workspace_duplicate",
                    "Mỗi hạng phòng PMS chỉ được ghép một hạng phòng Channex.",
                )
            seen_rooms.add(remote_room)
            seen_local.add(local_room)
            if not any(item["id"] == local_room for item in before["roomTypes"]):
                raise ApiError(422, "room_type_invalid", "Chọn hạng phòng PMS đang hoạt động.")
            existing = next(
                (item for item in before["mappings"] if item["roomTypeId"] == local_room), None
            )
            if (
                existing
                and existing["channexRoomTypeId"] != remote_room
                and any(
                    plan["roomTypeId"] == local_room and plan["remoteRatePlanId"]
                    for plan in plans.values()
                )
            ):
                raise ApiError(
                    409,
                    "rate_plan_mapping_locked",
                    "Hạng phòng có gói giá đã liên kết; cần đối soát trước khi đổi phòng Channex.",
                )
            if not isinstance(room["ratePlans"], list) or len(room["ratePlans"]) > 100:
                raise ApiError(422, "mapping_workspace_invalid", "Danh sách gói giá không hợp lệ.")
            links = []
            for rate in room["ratePlans"]:
                if not isinstance(rate, dict) or set(rate) - {"useCatalogRate"} != {
                    "remoteRatePlanId",
                    "localRatePlanId",
                    "adjustmentPercent",
                }:
                    raise ApiError(
                        422, "mapping_workspace_invalid", "Thông tin gói giá không hợp lệ."
                    )
                remote_rate = uuid_input(rate["remoteRatePlanId"])
                plan_id = rate["localRatePlanId"]
                use_catalog = rate.get("useCatalogRate", False)
                if not isinstance(use_catalog, bool) or use_catalog and plan_id:
                    raise ApiError(422, "rate_plan_invalid", "Chỉ chọn một nguồn gói giá.")
                if (
                    not isinstance(plan_id, str)
                    or remote_rate in seen_rates
                    or (plan_id and plan_id in seen_plans)
                ):
                    raise ApiError(422, "mapping_workspace_duplicate", "Gói giá bị chọn trùng.")
                plan = plans.get(plan_id)
                if use_catalog:
                    local = next(
                        (item for item in before["roomTypes"] if item["id"] == local_room), None
                    )
                    plan = catalog_plan(
                        tenant_id, configuration, client, local, remote_room, remote_rate
                    )
                if (plan_id or remote_rate != primary) and (
                    not plan or plan["roomTypeId"] != local_room
                ):
                    raise ApiError(
                        422, "rate_plan_invalid", "Chọn gói giá thuộc đúng hạng phòng PMS."
                    )
                seen_rates.add(remote_rate)
                if room["active"]:
                    from .service import validate_mapping_target

                    try:
                        validate_mapping_target(
                            configuration,
                            client,
                            remote_room,
                            remote_rate,
                            [],
                            (g.tenant.settings or {}).get("currency", "VND"),
                        )
                    except ProviderError as error:
                        raise ApiError(
                            503 if error.retryable else 422,
                            error.code,
                            "Gói gửi giá phải thuộc đúng hạng phòng, tiền tệ và hỗ trợ manual/per-room trên Channex.",
                        ) from None
                if plan_id:
                    seen_plans.add(plan_id)
                policy["rates"][remote_rate] = percentage(rate["adjustmentPercent"], -99, 1000)
                if plan:
                    links.append((plan, remote_rate))
            # Existing aliases are retained to protect booking/history routing.
            old = previous.get(remote_room, {})
            aliases = sorted(
                (set(old.get("inboundRatePlanIds", [])) | {remote for _, remote in links})
                - {primary}
            )
            policy["rooms"][remote_room] = percentage(room["allocationPercent"], 0, 100)
            if policy != before["policy"] and not policy_invalidated:
                # Price/allotment edits invalidate ARI receipts, not booking sign-off.
                # Structural changes still reset sign-off in save_mapping below.
                invalidate_inventory(configuration, require_reconciliation=False)
                policy_invalidated = True
            save_mapping(
                tenant_id,
                {
                    "roomTypeId": local_room,
                    "channexRoomTypeId": remote_room,
                    "channexRatePlanId": primary,
                    "active": room["active"],
                    "inboundRatePlanIds": aliases,
                },
                client,
            )
            for plan, remote_rate in links:
                save_room_rate_plan(
                    tenant_id,
                    {
                        key: plan[key]
                        for key in ("id", "roomTypeId", "name", "channel", "price", "active")
                        if key in plan
                    }
                    | {"remoteRatePlanId": remote_rate},
                    client,
                    # Support may edit OTA links, but cannot UPDATE room_types.
                    # The channel access guard already serializes on the tenant.
                    lock_room=False,
                    mapping_only=True,
                )
                if plan.get("_fromCatalog"):
                    linked = db.session.scalar(
                        select(RoomRatePlan).where(
                            RoomRatePlan.tenant_id == tenant_id,
                            RoomRatePlan.environment == configuration.environment,
                            RoomRatePlan.property_id == configuration.property_id,
                            RoomRatePlan.remote_rate_plan_id == remote_rate,
                        )
                    )
                    for value in db.session.scalars(
                        select(DailyRate).where(
                            DailyRate.tenant_id == tenant_id,
                            DailyRate.room_type_id == local_room,
                        )
                    ):
                        db.session.add(
                            DailyPlanRate(
                                tenant_id=tenant_id,
                                rate_plan_id=linked.id,
                                date=value.date,
                                price=value.price if value.price > 0 else linked.base_price,
                                stop_sell=value.stop_sell,
                            )
                        )
        if policy != before["policy"]:
            configuration.onboarding_state = {
                **(configuration.onboarding_state or {}),
                POLICY_KEY: policy,
            }
            audit("channel.mapping_policy_saved", "channel_connection", configuration.id)
        db.session.flush()
        return {
            **workspace_snapshot(tenant_id, configuration),
            "savedRooms": len(data["rooms"]),
            "otaDeliveryVerified": False,
        }
