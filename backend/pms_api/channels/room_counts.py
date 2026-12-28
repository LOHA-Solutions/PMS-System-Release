"""Physical unit counts are shared by every rate plan of a mapped room type."""

from sqlalchemy import func, select

from ..catalog.models import PhysicalRoom, RoomType
from ..extensions import db
from .client import ProviderError
from .models import ChannelMapping


def physical_counts(tenant_id):
    return dict(
        db.session.execute(
            select(
                PhysicalRoom.room_type_id,
                func.count(PhysicalRoom.id),
            )
            .where(PhysicalRoom.tenant_id == tenant_id, PhysicalRoom.active.is_(True))
            .group_by(PhysicalRoom.room_type_id)
        ).all()
    )


def source_rooms(tenant_id):
    counts = physical_counts(tenant_id)
    return [
        {
            "id": room.id,
            "name": room.name,
            "price": str(room.base_price),
            "capacity": room.capacity,
            "countOfRooms": counts.get(room.id, 0),
        }
        for room in db.session.scalars(
            select(RoomType)
            .where(
                RoomType.tenant_id == tenant_id,
                RoomType.active.is_(True),
            )
            .order_by(RoomType.name)
        )
    ]


def mapped_counts(tenant_id):
    counts = physical_counts(tenant_id)
    return {
        mapping.remote_room_type_id: counts.get(mapping.room_type_id, 0)
        for mapping in db.session.scalars(
            select(ChannelMapping).where(
                ChannelMapping.tenant_id == tenant_id,
                ChannelMapping.active.is_(True),
            )
        )
    }


def sync_counts(client, room_catalog, desired):
    for room in room_catalog:
        count = desired.get(room.get("id"))
        attributes = room.get("attributes") or {}
        current = attributes.get("count_of_rooms")
        # Channex requires a positive unit count. Zero stock still publishes via ARI.
        # Older catalog projections may omit physical metadata; never invent occupancy.
        if count is None or count == 0 or current is None:
            continue
        if type(current) is not int:
            raise ProviderError("provider_invalid_response")
        if current == count:
            continue
        fields = ("title", "occ_adults", "occ_children", "occ_infants", "default_occupancy")
        if any(key not in attributes for key in fields):
            raise ProviderError("provider_invalid_response")
        result = client.write_catalog(
            "room_types",
            {
                **{key: attributes[key] for key in fields},
                "count_of_rooms": count,
            },
            room["id"],
        )
        saved = result.get("attributes") if isinstance(result, dict) else None
        if (
            not isinstance(saved, dict)
            or result.get("id") != room["id"]
            or type(saved.get("count_of_rooms")) is not int
            or saved["count_of_rooms"] != count
            or any(saved.get(key) != attributes[key] for key in fields)
        ):
            raise ProviderError("provider_invalid_response")


def verify_counts(room_catalog, desired):
    for room in room_catalog:
        count = desired.get(room.get("id"))
        current = (room.get("attributes") or {}).get("count_of_rooms")
        if count and current is not None and (type(current) is not int or current != count):
            raise ProviderError("channel_snapshot_changed", retryable=True)
