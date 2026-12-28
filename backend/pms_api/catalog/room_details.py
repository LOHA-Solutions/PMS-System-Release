"""Room presentation metadata in the existing tenant-scoped master JSON storage."""

import hmac
from urllib.parse import urlsplit

from flask import g, request
from sqlalchemy import select

from ..core_models import uid
from ..extensions import db
from ..security import ApiError, check_origin
from .models import Master

TYPE_DETAILS = "_room_type_details"
ROOM_DETAILS = "_physical_room_details"
PRIVATE_CATALOGS = {TYPE_DETAILS, ROOM_DETAILS}


def authorize_details_write(data):
    if not {"description", "amenities", "images", "roomDetails"}.intersection(data):
        return
    check_origin()
    token = request.headers.get("X-CSRF-Token", "")
    session = getattr(g, "auth_session", None)
    if session is None or not token.isascii() or not hmac.compare_digest(token, session.csrf_token):
        raise ApiError(403, "csrf_failed", "Phiên thao tác không hợp lệ. Vui lòng tải lại trang.")


def invalid(message):
    raise ApiError(422, "VALIDATION_ERROR", message)


def clean(value, label, maximum):
    if not isinstance(value, str) or len(value) > maximum:
        invalid(f"{label} không hợp lệ (tối đa {maximum} ký tự).")
    return value.strip()


def metadata(tenant_id, catalog, identifier):
    row = db.session.scalar(
        select(Master).where(
            Master.tenant_id == tenant_id, Master.catalog == catalog, Master.name == identifier
        )
    )
    return row.data if row and isinstance(row.data, dict) else {}


def store(tenant_id, catalog, identifier, values):
    row = db.session.scalar(
        select(Master)
        .where(Master.tenant_id == tenant_id, Master.catalog == catalog, Master.name == identifier)
        .with_for_update()
    )
    if row is None:
        row = Master(
            id=uid(), tenant_id=tenant_id, catalog=catalog, name=identifier, data={}, active=True
        )
        db.session.add(row)
    row.data = {**(row.data or {}), **values}


def save_content(tenant_id, room_type_id, data):
    changes = {}
    if "description" in data:
        changes["description"] = clean(data["description"], "Mô tả", 5000)
    if "amenities" in data:
        values = data["amenities"]
        if not isinstance(values, list) or len(values) > 50:
            invalid("Danh sách tiện nghi tối đa 50 mục.")
        values = [clean(value, "Tiện nghi", 80) for value in values]
        if any(not value for value in values) or len(values) != len(set(values)):
            invalid("Tiện nghi không được trống hoặc trùng nhau.")
        changes["amenities"] = values
    if "images" in data:
        values = data["images"]
        if not isinstance(values, list) or len(values) > 12:
            invalid("Mỗi loại phòng có tối đa 12 ảnh.")
        images = []
        for value in values:
            if not isinstance(value, dict) or set(value) != {"url", "caption"}:
                invalid("Thông tin ảnh không hợp lệ.")
            url = clean(value["url"], "Đường dẫn ảnh", 2000)
            try:
                parts = urlsplit(url)
                valid = (
                    parts.scheme == "https"
                    and bool(parts.hostname)
                    and not parts.username
                    and not parts.password
                    and not any(char.isspace() for char in url)
                )
                _ = parts.port
            except ValueError:
                valid = False
            if not valid:
                invalid("Ảnh cần đường dẫn HTTPS hợp lệ, không kèm thông tin đăng nhập.")
            images.append({"url": url, "caption": clean(value["caption"], "Chú thích ảnh", 200)})
        if len({image["url"] for image in images}) != len(images):
            invalid("Đường dẫn ảnh bị trùng.")
        changes["images"] = images
    if changes:
        store(tenant_id, TYPE_DETAILS, room_type_id, changes)


def save_rooms(tenant_id, room_type_id, values, rooms):
    if not isinstance(values, list) or not 1 <= len(values) <= 500:
        invalid("Chọn từ 1 đến 500 phòng cần cập nhật.")
    by_number = {room.number: room for room in rooms if room.room_type_id == room_type_id}
    stored = {
        row.name: row
        for row in db.session.scalars(
            select(Master)
            .where(
                Master.tenant_id == tenant_id,
                Master.catalog == ROOM_DETAILS,
                Master.name.in_([room.id for room in by_number.values()]),
            )
            .with_for_update()
        )
    }
    seen = set()
    updates = []
    for value in values:
        if not isinstance(value, dict) or set(value) != {
            "id",
            "name",
            "floor",
            "expectedName",
            "expectedFloor",
        }:
            invalid("Thông tin phòng cần mã, tên, tầng và giá trị đang chỉnh sửa.")
        if not isinstance(value["expectedName"], str) or not isinstance(
            value["expectedFloor"], str
        ):
            invalid("Giá trị đang chỉnh sửa không hợp lệ.")
        number = clean(value["id"], "Số phòng", 40)
        if number in seen or number not in by_number:
            invalid("Phòng bị trùng hoặc không thuộc loại phòng đang chọn.")
        seen.add(number)
        room = by_number[number]
        current = stored[room.id].data if room.id in stored else {}
        if value["expectedName"] != current.get("name", "") or value["expectedFloor"] != (
            room.floor or ""
        ):
            raise ApiError(
                409, "room_details_changed", "Thông tin phòng đã thay đổi. Tải lại trước khi lưu."
            )
        updates.append(
            (room, clean(value["name"], "Tên phòng", 120), clean(value["floor"], "Tầng", 120))
        )
    for room, name, floor in updates:
        entry = stored.get(room.id)
        if entry is None:
            entry = Master(
                id=uid(),
                tenant_id=tenant_id,
                catalog=ROOM_DETAILS,
                name=room.id,
                data={},
                active=True,
            )
            db.session.add(entry)
        entry.data = {**(entry.data or {}), "name": name}
        room.floor = floor or None
