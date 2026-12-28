"""Preview and atomically apply PMS-owned prices from the client quick-entry form."""

import hashlib
import hmac
import json
import re
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal, localcontext

from flask import g
from sqlalchemy import select

from common import CommonMethodView

from ..extensions import db
from ..security import ApiError, audit, payload, require_tenant
from .models import DailyPlanRate, DailyRate, RoomRatePlan, RoomType
from .routes import date_range, money_value


def invalid(message):
    raise ApiError(422, "invalid_rate_bulk", message)


def bulk_input(data):
    if isinstance(data, dict) and "targetIds" in data:
        if "roomTypeIds" in data:
            invalid("Chỉ gửi một danh sách gói giá áp dụng.")
        data = {
            ("roomTypeIds" if key == "targetIds" else key): value for key, value in data.items()
        }
    if not isinstance(data, dict) or set(data) != {"roomTypeIds", "ranges", "adjustment", "cells"}:
        invalid("Phạm vi nhập nhanh không hợp lệ.")
    ids = data["roomTypeIds"]
    if (
        not isinstance(ids, list)
        or not 1 <= len(ids) <= 100
        or any(not isinstance(key, str) or not 1 <= len(key) <= 40 for key in ids)
        or len(set(ids)) != len(ids)
    ):
        invalid("Chọn loại phòng hợp lệ, không trùng lặp.")
    ranges = data["ranges"]
    if not isinstance(ranges, list) or not 1 <= len(ranges) <= 12:
        invalid("Chọn từ 1 đến 12 khoảng ngày.")
    days = set()
    for value in ranges:
        if not isinstance(value, dict) or set(value) != {"start", "end", "weekdays"}:
            invalid("Khoảng ngày không hợp lệ.")
        weekdays = value["weekdays"]
        if (
            not isinstance(weekdays, list)
            or not 1 <= len(weekdays) <= 7
            or any(type(day) is not int or not 1 <= day <= 7 for day in weekdays)
            or len(set(weekdays)) != len(weekdays)
        ):
            invalid("Chọn ít nhất một thứ trong tuần, từ Thứ Hai đến Chủ nhật.")
        days.update(
            day for day in date_range(value["start"], value["end"]) if day.isoweekday() in weekdays
        )
    if not days or len(days) > 366 or len(days) * len(ids) > 10000:
        invalid("Phạm vi cần có ngày áp dụng, tối đa 366 ngày và 10.000 ô giá.")
    cells = data["cells"]
    if cells is not None:
        if not isinstance(cells, list) or not 1 <= len(cells) <= 10000:
            invalid("Danh sách ô đã chọn không hợp lệ.")
        mask = set()
        for cell in cells:
            if (
                not isinstance(cell, dict)
                or set(cell) != {"roomTypeId", "date"}
                or not isinstance(cell["roomTypeId"], str)
                or not isinstance(cell["date"], str)
            ):
                invalid("Ô đã chọn không hợp lệ.")
            mask.add((cell["roomTypeId"], cell["date"]))
        if any(
            key not in ids or day not in {value.isoformat() for value in days} for key, day in mask
        ):
            invalid("Ô đã chọn nằm ngoài phạm vi phòng hoặc ngày.")
    else:
        mask = None
    adjustment = data["adjustment"]
    if not isinstance(adjustment, dict) or set(adjustment) != {"operation", "unit", "value"}:
        invalid("Chọn cách điều chỉnh giá hợp lệ.")
    operation, unit, value = (adjustment.get(key) for key in ("operation", "unit", "value"))
    if operation not in ("set", "increase", "decrease") or unit not in ("amount", "percent"):
        invalid("Cách điều chỉnh giá không được hỗ trợ.")
    if operation == "set" and unit != "amount":
        invalid("Đặt giá trực tiếp cần một số tiền mỗi đêm.")
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,15}(?:\.[0-9]{1,4})?", value):
        invalid(
            "Giá trị phải là chuỗi số, tối đa 4 chữ số thập phân; không dùng dấu phẩy hoặc 1e3."
        )
    amount = money_value(value)
    if amount <= 0:
        invalid("Giá trị điều chỉnh phải lớn hơn 0.")
    return sorted(ids), sorted(days), mask, operation, unit, amount


def adjusted_price(price, operation, unit, amount):
    with localcontext() as context:
        context.prec = 50
        delta = price * amount / 100 if unit == "percent" else amount
        result = (
            amount
            if operation == "set"
            else price + delta
            if operation == "increase"
            else price - delta
        )
        result = result.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    if result <= 0 or result > Decimal("999999999999999.9999"):
        invalid("Giá sau điều chỉnh phải lớn hơn 0 và không vượt 999999999999999.9999.")
    return result


def preview_bulk(tenant_id, data, *, lock=False):
    ids, days, mask, operation, unit, amount = bulk_input(data)
    statement = (
        select(RoomType)
        .where(RoomType.tenant_id == tenant_id, RoomType.id.in_(ids))
        .order_by(RoomType.id)
    )
    if lock:
        statement = statement.with_for_update()
    rooms = list(db.session.scalars(statement))
    plan_statement = (
        select(RoomRatePlan)
        .where(RoomRatePlan.tenant_id == tenant_id, RoomRatePlan.id.in_(ids))
        .order_by(RoomRatePlan.id)
    )
    if lock:
        plan_statement = plan_statement.with_for_update()
    plans = list(db.session.scalars(plan_statement))
    physical = {
        row.id: row
        for row in db.session.scalars(
            select(RoomType).where(
                RoomType.tenant_id == tenant_id,
                RoomType.id.in_([plan.room_type_id for plan in plans]),
            )
        )
    }
    if (
        len(rooms) + len(plans) != len(ids)
        or any(not room.active for room in rooms)
        or any(
            not plan.active
            or plan.room_type_id not in physical
            or not physical[plan.room_type_id].active
            for plan in plans
        )
    ):
        invalid(
            "Có loại phòng không thuộc khách sạn hoặc đã ngừng hoạt động. Tải lại danh sách phòng."
        )
    overrides = {
        (row.room_type_id, row.date): row
        for row in db.session.scalars(
            select(DailyRate).where(
                DailyRate.tenant_id == tenant_id,
                DailyRate.room_type_id.in_(ids),
                DailyRate.date.in_(days),
            )
        )
    }
    changes = []
    for row in db.session.scalars(
        select(DailyPlanRate).where(
            DailyPlanRate.tenant_id == tenant_id,
            DailyPlanRate.rate_plan_id.in_(ids),
            DailyPlanRate.date.in_(days),
        )
    ):
        overrides[row.rate_plan_id, row.date] = row
    for room in rooms + plans:
        for day in days:
            if mask is not None and (room.id, day.isoformat()) not in mask:
                continue
            row = overrides.get((room.id, day))
            price = row.price if row else room.base_price
            changes.append(
                {
                    "roomTypeId": room.id,
                    "targetId": room.id,
                    "inventoryRoomTypeId": room.room_type_id
                    if isinstance(room, RoomRatePlan)
                    else room.id,
                    "ratePlanId": room.id if isinstance(room, RoomRatePlan) else None,
                    "syncEligible": bool(room.remote_rate_plan_id)
                    if isinstance(room, RoomRatePlan)
                    else True,
                    "roomTypeName": f"{physical[room.room_type_id].name} · {room.name}"
                    if isinstance(room, RoomRatePlan)
                    else room.name,
                    "date": day.isoformat(),
                    "price": str(price),
                    "nextPrice": str(adjusted_price(price, operation, unit, amount)),
                    "stopSell": row.stop_sell if row else False,
                }
            )
    if not changes:
        invalid("Không có ô giá nào khớp phạm vi đã chọn.")
    settings = g.tenant.settings or {}
    result = {
        "changes": changes,
        "currency": settings.get("currency", "VND"),
        "timezone": settings.get("timezone", "Asia/Ho_Chi_Minh"),
    }
    result["revision"] = hashlib.sha256(
        json.dumps([tenant_id, data, result], sort_keys=True).encode()
    ).hexdigest()
    return result, overrides


class PreviewRateBulkView(CommonMethodView):
    @staticmethod
    @require_tenant("settings.write")
    def dispatch_request(tenant_id):
        result, _ = preview_bulk(tenant_id, payload())
        return result


class SaveRateBulkView(CommonMethodView):
    @staticmethod
    @require_tenant("settings.write")
    def dispatch_request(tenant_id):
        data = payload()
        if set(data) != {"input", "revision", "confirm"} or data["confirm"] is not True:
            invalid("Xem trước và xác nhận thay đổi giá trước khi lưu.")
        current, overrides = preview_bulk(tenant_id, data["input"], lock=True)
        revision = data["revision"]
        if (
            not isinstance(revision, str)
            or not re.fullmatch(r"[0-9a-f]{64}", revision)
            or not hmac.compare_digest(revision, current["revision"])
        ):
            raise ApiError(
                409,
                "rate_bulk_changed",
                "Giá hoặc phạm vi đã thay đổi. Tải lại bản xem trước trước khi lưu.",
            )
        changed_days = {}
        for change in current["changes"]:
            room_id, day = change["roomTypeId"], date.fromisoformat(change["date"])
            row = overrides.get((room_id, day))
            if row is None:
                row = (
                    DailyPlanRate(
                        tenant_id=tenant_id, rate_plan_id=room_id, date=day, stop_sell=False
                    )
                    if change["ratePlanId"]
                    else DailyRate(
                        tenant_id=tenant_id, room_type_id=room_id, date=day, stop_sell=False
                    )
                )
                db.session.add(row)
            row.price = Decimal(change["nextPrice"])
            changed_days.setdefault(
                (change["inventoryRoomTypeId"], change["syncEligible"]), set()
            ).add(day)
        db.session.flush()
        for (room_id, sync_eligible), days in changed_days.items():
            days = sorted(days)
            first = last = days[0]
            for day in days[1:] + [None]:
                if day is not None and day == last + timedelta(days=1):
                    last = day
                    continue
                audit(
                    "rates.saved" if sync_eligible else "rate_plan_prices.saved",
                    "room_type",
                    room_id,
                    {
                        "start": first.isoformat(),
                        "end": (last + timedelta(days=1)).isoformat(),
                        "source": "matrix_quick_entry",
                    },
                )
                first = last = day
        from ..channels.save_status import ari_save_status

        return {
            "savedCells": len(current["changes"]),
            "otaDeliveryVerified": False,
            "channelSync": ari_save_status(
                tenant_id, eligible=any(change["syncEligible"] for change in current["changes"])
            ),
        }
