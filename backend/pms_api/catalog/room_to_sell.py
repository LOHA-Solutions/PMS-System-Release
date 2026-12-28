"""Atomic OTA allotment changes. Physical rooms remain available to the front desk."""

from datetime import date, timedelta

from common import CommonMethodView

from ..extensions import db
from ..security import ApiError, audit, payload, require_tenant
from ..subscriptions import enforce_entitlements
from .routes import get_room_type, lock_inventory


def invalid(message):
    raise ApiError(422, "invalid_room_to_sell", message)


def nonnegative_integer(value):
    return type(value) is int and 0 <= value <= 1_000_000


def bulk_input(data):
    if set(data) != {"cells", "operation", "amount"}:
        invalid("Dữ liệu Room to Sell không hợp lệ.")
    operation, amount, cells = data["operation"], data["amount"], data["cells"]
    if operation not in ("set", "increase", "decrease", "reset"):
        invalid("Cách điều chỉnh số phòng không hợp lệ.")
    if not nonnegative_integer(amount) or (operation == "reset" and amount != 0):
        invalid("Số phòng phải là số nguyên không âm.")
    if not isinstance(cells, list) or not 1 <= len(cells) <= 3100:
        invalid("Chọn từ 1 đến 3100 ô tồn phòng.")
    targets, days = {}, []
    for cell in cells:
        if not isinstance(cell, dict) or set(cell) != {"roomTypeId", "date", "expectedAvailable"}:
            invalid("Ô tồn phòng không hợp lệ.")
        type_id = cell["roomTypeId"]
        if not isinstance(type_id, str) or not 1 <= len(type_id) <= 40:
            invalid("Loại phòng không hợp lệ.")
        if not nonnegative_integer(cell["expectedAvailable"]):
            invalid("Tải lại số phòng trước khi điều chỉnh.")
        try:
            day = date.fromisoformat(cell["date"])
        except ValueError, TypeError:
            invalid("Ngày không hợp lệ.")
        if day.isoformat() != cell["date"] or day == date.max:
            invalid("Ngày phải có định dạng YYYY-MM-DD.")
        key = (type_id, day)
        if key in targets:
            invalid("Mỗi ô tồn phòng chỉ được chọn một lần.")
        targets[key] = cell["expectedAvailable"]
        days.append(day)
    if (max(days) - min(days)).days >= 31 or len({key[0] for key in targets}) > 100:
        invalid("Chọn tối đa 31 ngày và 100 loại phòng mỗi lần.")
    return targets, operation, amount


class SaveRoomToSellView(CommonMethodView):
    @staticmethod
    @require_tenant("settings.write")
    def dispatch_request(tenant_id):
        enforce_entitlements("rates.write")
        targets, operation, amount = bulk_input(payload())
        type_ids = sorted({type_id for type_id, _ in targets})
        for type_id in type_ids:
            room_type = get_room_type(tenant_id, type_id, lock=True)
            if not room_type.active:
                invalid("Loại phòng đã ngừng hoạt động.")
        changes = []
        # The tenant and room-type locks also serialize bookings and absent day rows.
        for (type_id, day), expected in sorted(targets.items()):
            row = lock_inventory(
                tenant_id, [type_id], day.isoformat(), (day + timedelta(days=1)).isoformat()
            )[type_id, day]
            physical = max(0, row.total_rooms - row.booked_rooms)
            current = max(0, physical - row.withheld_rooms)
            if expected != current:
                raise ApiError(
                    409,
                    "room_to_sell_changed",
                    "Tồn phòng đã thay đổi. Tải lại và chọn lại số phòng cần bán.",
                )
            desired = (
                physical
                if operation == "reset"
                else amount
                if operation == "set"
                else current + amount
                if operation == "increase"
                else current - amount
            )
            if not 0 <= desired <= physical:
                raise ApiError(
                    409,
                    "room_to_sell_capacity",
                    "Số phòng bán phải từ 0 đến số phòng trống thực tế.",
                    {"roomTypeId": type_id, "date": day.isoformat(), "physicalAvailable": physical},
                )
            row.withheld_rooms = physical - desired
            changes.append(
                {
                    "roomTypeId": type_id,
                    "date": day.isoformat(),
                    "roomsToSell": desired,
                    "withheld": row.withheld_rooms,
                }
            )
        db.session.flush()
        for type_id in type_ids:
            days = sorted(day for target_type, day in targets if target_type == type_id)
            audit(
                "room_to_sell.saved",
                "room_type",
                type_id,
                {
                    "start": days[0].isoformat(),
                    "end": (days[-1] + timedelta(days=1)).isoformat(),
                    "operation": operation,
                    "amount": amount,
                    "changes": [change for change in changes if change["roomTypeId"] == type_id],
                },
            )
        from ..channels.save_status import ari_save_status

        return {
            "savedCells": len(changes),
            "changes": changes,
            "otaDeliveryVerified": False,
            "channelSync": ari_save_status(tenant_id),
        }
