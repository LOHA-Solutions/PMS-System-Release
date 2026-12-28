"""Normalize an authoritative provider revision, then use canonical stay locks.

Mapped stays preserve room prices and split documented taxes/services exactly.
Later revisions post only the difference on the append-only folio. Ambiguous
financials and changes to operational/settled stays remain unacked for explicit
operator reconciliation. Card guarantees and prepaid OTA flags are never stored
as local payments.
"""

import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from flask import g
from sqlalchemy import delete, func, or_, select

from ..bookings.models import (
    BookingNote,
    Charge,
    Guest,
    Reservation,
    ReservationGuest,
    ReservationNight,
    ReservationRoom,
)
from ..bookings.routes import (
    add_stay,
    commission_snapshot,
    inventory,
    money_value,
    stay_dates,
    totals,
)
from ..catalog.models import Master, PhysicalRoom, RoomBlock, RoomType
from ..catalog.routes import lock_inventory
from ..core_models import uid, utcnow
from ..currencies import is_hotel_currency
from ..extensions import db
from ..pricing.engine import allocate_discount, snapshot_money
from ..security import ApiError, audit
from ..subscriptions import lock_tenant
from .client import ProviderError, remote_id
from .models import (
    ChannelBooking,
    ChannelBookingReview,
    ChannelMapping,
    ChannelReviewResolution,
    ChannelRevision,
    ChannelSyncIncident,
)

# Channex sends its own channel codes; hotels name booking sources as guests know them.
CHANNEL_NAMES = {
    "airbnb": "Airbnb",
    "bookingcom": "Booking.com",
    "ctrip": "Trip.com",
    "tripcom": "Trip.com",
}


def invalid(code="unsupported_booking"):
    raise ApiError(409, code, "Đặt phòng kênh cần được kiểm tra trước khi xác nhận đồng bộ.")


def identifier(value):
    try:
        return remote_id(value)
    except ProviderError:
        invalid("invalid_booking_revision")


def text(value, length, *, required=False):
    value = "" if value is None else value
    if (
        not isinstance(value, str)
        or len(value) > length
        or (required and not value.strip())
        or any(ord(c) < 32 for c in value)
    ):
        invalid("invalid_booking_revision")
    return value.strip()


def contact(value, length):
    """Optional guest data never blocks a booking; Channex returns *** once it is ACKed."""
    if not isinstance(value, str) or not value.strip("* \t\r\n"):
        return ""
    return " ".join("".join(c if c.isprintable() else " " for c in value).split())[:length].strip()


def channel_name(name):
    return CHANNEL_NAMES.get(re.sub(r"[\W_]", "", name).casefold(), name)


def guest_details(raw):
    customer = raw.get("customer") if isinstance(raw.get("customer"), dict) else {}
    names = [contact(customer.get(key), 160) for key in ("name", "surname")]
    arrival = raw.get("arrival_hour")
    return {
        "name": " ".join(filter(None, names))[:160].strip(),
        "phone": contact(customer.get("phone"), 40),
        "email": contact(customer.get("mail"), 254),
        "notes": contact(raw.get("notes"), 1800),
        "arrivalHour": arrival
        if isinstance(arrival, str) and re.fullmatch(r"\d{2}:\d{2}", arrival)
        else None,
    }


def revision_identity(entity, property_id):
    if (
        not isinstance(entity, dict)
        or entity.get("type") != "booking_revision"
        or not isinstance(entity.get("attributes"), dict)
    ):
        invalid("invalid_booking_revision")
    raw = entity["attributes"]
    if (
        raw.get("property_id") != property_id
        or not isinstance(raw.get("status"), str)
        or raw["status"] not in {"new", "modified", "cancelled"}
    ):
        invalid("invalid_booking_revision")
    try:
        inserted = datetime.fromisoformat(raw["inserted_at"].replace("Z", "+00:00"))
        # Channex examples use naive ISO timestamps; their timestamps are UTC.
        inserted = (
            inserted.replace(tzinfo=UTC) if inserted.tzinfo is None else inserted.astimezone(UTC)
        )
    except KeyError, ValueError, TypeError, AttributeError, OverflowError:
        invalid("invalid_booking_revision")
    return {
        "id": identifier(entity.get("id")),
        "bookingId": identifier(raw.get("booking_id")),
        "status": raw["status"],
        "insertedAt": inserted,
    }


def financial_lines(items, kind):
    """Provider total_price is authoritative; included lines are split, not added twice."""
    if items is None:
        items = []
    if not isinstance(items, list) or len(items) > 100:
        invalid("booking_financial_extras_unsupported")
    lines = []
    for item in items:
        if not isinstance(item, dict) or item.get("is_withheld"):
            invalid("booking_financial_extras_unsupported")
        if kind == "tax" and type(item.get("is_inclusive")) is not bool:
            invalid("booking_financial_extras_unsupported")
        try:
            amount = money_value(item.get("total_price"), allow_zero=True)
            description = text(item.get("name"), 200, required=True)
        except ApiError:
            invalid("booking_financial_extras_unsupported")
        lines.append(
            {
                "kind": kind,
                "description": description,
                "amount": amount,
                "included": item.get("is_inclusive") is True,
            }
        )
    return lines


def active_rooms(rooms):
    """A booking keeps listing rooms the guest cancelled; they are no longer sold."""
    return [
        room
        for room in (rooms if isinstance(rooms, list) else [])
        if not isinstance(room, dict) or room.get("is_cancelled") is not True
    ]


def normalize(entity, property_id):
    result = revision_identity(entity, property_id)
    raw = entity["attributes"]
    if result["status"] == "cancelled":
        return result
    start, end = stay_dates(raw.get("arrival_date"), raw.get("departure_date"))
    if not is_hotel_currency(raw.get("currency")):
        invalid("unsupported_booking_currency")
    # Channex documents room taxes; undocumented booking-level/withheld totals need reconciliation.
    if raw.get("taxes") or raw.get("collected_taxes"):
        invalid("booking_financial_extras_unsupported")
    rooms = active_rooms(raw.get("rooms"))
    if not 1 <= len(rooms) <= 20:
        invalid()
    nights = {(start + timedelta(days=i)).isoformat() for i in range((end - start).days)}
    parsed = []
    extras = financial_lines(raw.get("services"), "service")
    for room in rooms:
        if isinstance(room, dict) and room.get("collected_taxes"):
            invalid("booking_financial_extras_unsupported")
        if (
            not isinstance(room, dict)
            or room.get("checkin_date") != start.isoformat()
            or room.get("checkout_date") != end.isoformat()
        ):
            invalid()
        if room.get("room_type_id") is None or room.get("rate_plan_id") is None:
            invalid("booking_unmapped")
        prices = room.get("days")
        if not isinstance(prices, dict) or set(prices) != nights:
            invalid("booking_rates_incomplete")
        prices = {day: money_value(value, allow_zero=True) for day, value in prices.items()}
        if sum(prices.values(), Decimal(0)) != money_value(room.get("amount"), allow_zero=True):
            invalid("booking_amount_mismatch")
        room_extras = financial_lines(room.get("taxes"), "tax") + financial_lines(
            room.get("services"), "service"
        )
        included = sum(
            (line["amount"] for line in room_extras if line["kind"] == "tax" and line["included"]),
            Decimal(0),
        )
        if included > sum(prices.values(), Decimal(0)):
            invalid("booking_amount_mismatch")
        original_prices = dict(prices)
        prices = dict(zip(prices, allocate_discount(list(prices.values()), included)))
        extras.extend(room_extras)
        occupancy = room.get("occupancy")
        if not isinstance(occupancy, dict) or any(
            isinstance(occupancy.get(k), bool)
            or not isinstance(occupancy.get(k), int)
            or not 0 <= occupancy[k] <= 50
            for k in ("adults", "children", "infants")
        ):
            invalid("invalid_booking_occupancy")
        guests = {k: occupancy[k] for k in ("adults", "children", "infants")}
        if not any(guests.values()):
            invalid("invalid_booking_occupancy")
        parsed.append(
            {
                "typeId": identifier(room.get("room_type_id")),
                "rateId": identifier(room.get("rate_plan_id")),
                "prices": prices,
                "providerPrices": original_prices,
                "occupancy": guests,
            }
        )
    amount = money_value(raw.get("amount"), allow_zero=True)
    nightly = [(room["prices"], day) for room in parsed for day in room["prices"]]
    lodging = sum((prices[day] for prices, day in nightly), Decimal(0))
    total = lodging + sum((line["amount"] for line in extras), Decimal(0))
    bundled = sum(
        (line["amount"] for line in extras if line["kind"] == "service" and line["included"]),
        Decimal(0),
    )
    if total != amount:
        if total - bundled != amount or bundled > lodging:
            invalid("booking_amount_mismatch")
        # The room price already contains these services, such as breakfast.
        reduced = allocate_discount([prices[day] for prices, day in nightly], bundled)
        for (prices, day), price in zip(nightly, reduced):
            prices[day] = price
    commission = raw.get("ota_commission")
    if commission is not None:
        try:
            commission = money_value(commission, allow_zero=True, limit=amount)
        except ApiError:
            invalid("booking_commission_unsupported")
    guest = guest_details(raw)
    payment_collect = raw.get("payment_collect")
    if payment_collect is not None and (
        not isinstance(payment_collect, str) or payment_collect not in {"property", "ota"}
    ):
        invalid("invalid_booking_revision")
    result.update(
        start=start,
        end=end,
        rooms=parsed,
        extras=extras,
        amount=amount,
        currency=raw["currency"],
        name=guest["name"],
        phone=guest["phone"],
        email=guest["email"],
        notes=guest["notes"],
        arrivalHour=guest["arrivalHour"],
        otaCode=contact(raw.get("ota_reservation_code"), 160),
        uniqueId=contact(raw.get("unique_id"), 160),
        source=channel_name(text(raw.get("ota_name"), 160, required=True)),
        paymentCollect=payment_collect,
        otaCommission=commission,
    )
    return result


def review_details(entity):
    """Retain bounded reconciliation fields, never guarantees or arbitrary provider data."""
    raw = entity["attributes"]

    def value(item, length):
        return "".join(c for c in item[:length] if ord(c) >= 32) if isinstance(item, str) else None

    details = {
        key: value(raw.get(source), limit)
        for key, source, limit in (
            ("source", "ota_name", 160),
            ("bookingCode", "unique_id", 160),
            ("arrivalDate", "arrival_date", 10),
            ("departureDate", "departure_date", 10),
            ("currency", "currency", 3),
            ("amount", "amount", 48),
            ("otaCommission", "ota_commission", 48),
        )
    }
    details["source"] = channel_name(details["source"] or "") or None
    details["hasTaxes"] = bool(raw.get("taxes"))
    details["hasCollectedTaxes"] = bool(raw.get("collected_taxes"))
    details["paymentCollect"] = value(raw.get("payment_collect"), 20)

    def extras(items):
        return (
            [
                {
                    "name": value(line.get("name"), 200),
                    "totalPrice": value(line.get("total_price"), 48),
                    "type": value(line.get("type"), 80),
                    "included": line.get("is_inclusive") is True,
                    "withheld": line.get("is_withheld") is True,
                }
                for line in items[:100]
                if isinstance(line, dict)
            ]
            if isinstance(items, list)
            else []
        )

    details["services"] = extras(raw.get("services"))
    details["taxes"] = extras(raw.get("taxes"))
    details["collectedTaxes"] = extras(raw.get("collected_taxes"))
    details["rooms"] = []
    for room in active_rooms(raw.get("rooms"))[:200]:
        if not isinstance(room, dict):
            continue
        occupancy = room.get("occupancy")
        details["rooms"].append(
            {
                "roomTypeId": value(room.get("room_type_id"), 36),
                "ratePlanId": value(room.get("rate_plan_id"), 36),
                "amount": value(room.get("amount"), 48),
                "hasTaxes": bool(room.get("taxes")),
                "hasCollectedTaxes": bool(room.get("collected_taxes")),
                "taxes": extras(room.get("taxes")),
                "collectedTaxes": extras(room.get("collected_taxes")),
                "services": extras(room.get("services")),
                "days": {
                    day: value(amount, 48)
                    for day, amount in list(room["days"].items())[:366]
                    if isinstance(day, str) and len(day) == 10
                }
                if isinstance(room.get("days"), dict)
                else {},
                "occupancy": {
                    key: occupancy.get(key)
                    for key in ("adults", "children", "infants")
                    if isinstance(occupancy, dict)
                    and type(occupancy.get(key)) is int
                    and 0 <= occupancy[key] <= 50
                },
            }
        )
    return details


def hotel_charges(tenant_id, row):
    """Total of folio lines the hotel entered itself; None when there are none."""
    imported = ((row.pricing_snapshot or {}).get("channel") or {}).get("chargeIds") or []
    return db.session.scalar(
        select(func.sum(Charge.amount)).where(
            Charge.tenant_id == tenant_id,
            Charge.reservation_id == row.id,
            Charge.id.not_in(imported),
        )
    )


def extra_changes(previous, current):
    """The folio is append-only: return only what differs from the lines already posted."""
    if not previous:
        return [(line["kind"], line["description"], line["amount"]) for line in current]
    change = Counter()
    for line in current:
        change[line["kind"], line["description"]] += line["amount"]
    for line in previous:
        change[line["kind"], line["description"]] -= Decimal(line["amount"])
    return [(*key, amount) for key, amount in change.items() if amount]


def post_extras(tenant_id, row, changes, reversal):
    posted = []
    for kind, description, amount in changes:
        charge = Charge(
            id=uid(),
            tenant_id=tenant_id,
            reservation_id=row.id,
            description=(description if amount >= 0 else f"{reversal}: {description}")[:240],
            kind=kind if amount >= 0 else "discount",
            quantity=1,
            unit_price=abs(amount),
            amount=amount,
            currency=row.currency,
            user_id=g.user.id,
            **snapshot_money(tenant_id, row.currency, amount, source=row),
        )
        db.session.add(charge)
        posted.append(charge.id)
    return posted


def import_revision(
    tenant_id, entity, property_id, *, retry_review=False, verify_cancellation=None
):
    from .exceptions import STAY_CHANGE_TASK, close_stay_tasks, raise_task
    from .service import request_publication

    # The tenant lock also serializes two first revisions before a booking link exists.
    lock_tenant(tenant_id)
    revision = revision_identity(entity, property_id)
    existing = db.session.scalar(
        select(ChannelRevision).where(
            ChannelRevision.tenant_id == tenant_id, ChannelRevision.revision_id == revision["id"]
        )
    )
    if existing:
        if existing.booking_id != revision["bookingId"]:
            invalid("invalid_booking_revision")
        return existing
    review = db.session.scalar(
        select(ChannelBookingReview)
        .where(
            ChannelBookingReview.tenant_id == tenant_id,
            ChannelBookingReview.revision_id == revision["id"],
        )
        .with_for_update()
    )
    if review and (
        review.booking_id != revision["bookingId"]
        or review.provider_status != revision["status"]
        or review.revision_at != revision["insertedAt"]
    ):
        invalid("invalid_booking_revision")
    if review and not retry_review:
        return review
    link = db.session.scalar(
        select(ChannelBooking)
        .where(
            ChannelBooking.tenant_id == tenant_id,
            ChannelBooking.booking_id == revision["bookingId"],
        )
        .with_for_update()
    )
    first = link is None
    if first:
        link = ChannelBooking(
            tenant_id=tenant_id,
            booking_id=revision["bookingId"],
            latest_revision_at=revision["insertedAt"],
            latest_revision_id=revision["id"],
            latest_status=revision["status"],
        )
        db.session.add(link)
        db.session.flush()
    row = (
        db.session.scalar(
            select(Reservation)
            .where(
                Reservation.tenant_id == tenant_id,
                Reservation.id == link.reservation_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if link.reservation_id
        else None
    )
    had_stay, touched = row is not None, booking_nights(tenant_id, entity, row)
    unverified_cancellation = (
        row is None and link.latest_status == "cancelled" and not link.cancellation_verified_at
    )
    # A rejected update cannot supersede a create until a local stay exists.
    missing_create = (
        row is None and revision["status"] == "new" and link.latest_status != "cancelled"
    )
    stale = (
        revision["insertedAt"] < link.latest_revision_at
        and not unverified_cancellation
        and not missing_create
    )
    watermark = revision
    try:
        # A rejected modification must leave its original stay and inventory intact.
        with db.session.begin_nested():
            if unverified_cancellation and revision["status"] != "cancelled":
                if verify_cancellation is None:
                    invalid("channel_cancellation_unverified")
                watermark = verify_cancellation()
                link.cancellation_verified_at = utcnow()
                link.latest_revision_at = watermark["insertedAt"]
                link.latest_revision_id = watermark["id"]
                stale = revision["insertedAt"] < watermark["insertedAt"]
            if stale:
                if row is None and link.latest_status != "cancelled":
                    invalid("channel_booking_not_found")
                outcome = "stale"
            elif (
                not first
                and revision["insertedAt"] == link.latest_revision_at
                and link.latest_revision_id != revision["id"]
            ):
                invalid("revision_order_conflict")
            elif revision["status"] == "cancelled":
                if row is None:
                    if verify_cancellation is None:
                        invalid("channel_cancellation_unverified")
                    watermark = verify_cancellation()
                link.cancellation_verified_at = utcnow()
                if row and row.status not in {"CONFIRMED", "CANCELLED", "NO_SHOW"}:
                    invalid("booking_requires_review")
                if row and row.status == "CONFIRMED":
                    if hotel_charges(tenant_id, row) is not None:
                        invalid("booking_requires_review")
                    from ..reconciliation.business_days import ensure_open_day

                    ensure_open_day(tenant_id, row.check_in)
                    rooms = list(
                        db.session.scalars(
                            select(ReservationRoom).where(
                                ReservationRoom.tenant_id == tenant_id,
                                ReservationRoom.reservation_id == row.id,
                                ReservationRoom.active.is_(True),
                            )
                        )
                    )
                    inventory(tenant_id, rooms, row.check_in, row.check_out, -1)
                    for room in rooms:
                        room.active = False
                    channel = (row.pricing_snapshot or {}).get("channel") or {}
                    reversed_ids = post_extras(
                        tenant_id, row, extra_changes(channel.get("extras") or [], []), "Hủy OTA"
                    )
                    if reversed_ids:
                        row.pricing_snapshot = {
                            **row.pricing_snapshot,
                            "channel": {
                                **channel,
                                "extras": [],
                                "chargeIds": [*channel["chargeIds"], *reversed_ids],
                            },
                        }
                    row.status, row.cancelled_at = "CANCELLED", utcnow()
                    audit(
                        "reservation.status",
                        "reservation",
                        row.id,
                        {
                            "from": "CONFIRMED",
                            "to": "CANCELLED",
                            "checkIn": row.check_in.isoformat(),
                            "checkOut": row.check_out.isoformat(),
                        },
                    )
                if row:
                    close_stay_tasks(tenant_id, row.id, "OTA đã gửi bản hủy của booking này.")
                outcome = "cancelled"
            else:
                if not first and link.latest_status == "cancelled":
                    invalid("booking_requires_review")
                if row and settled_by_hand(tenant_id, entity, row):
                    revision["source"] = row.source_name
                    revision["notes"] = guest_details(entity["attributes"])["notes"]
                else:
                    revision = normalize(entity, property_id)
                    unchanged = (
                        row
                        and row.status in {"IN_HOUSE", "CHECKED_OUT"}
                        and same_stay(row, revision)
                    )
                    if row and not unchanged:
                        added = hotel_charges(tenant_id, row)
                        channel = (row.pricing_snapshot or {}).get("channel") or {}
                        if (
                            row.status != "CONFIRMED"
                            or row.currency != revision["currency"]
                            # Manually matched folios may already contain the OTA's own lines.
                            or (added is not None and "chargeIds" not in channel)
                        ):
                            invalid("booking_requires_review")
                        if totals(row)[1] > revision["amount"] + (added or 0):
                            invalid("booking_refund_required")
                    if unchanged:
                        apply_terms(revision, row)
                    else:
                        row = apply_stay(tenant_id, revision, row)
                        close_stay_tasks(
                            tenant_id,
                            row.id,
                            "Ngày và phòng của booking đã khớp với OTA.",
                            ChannelSyncIncident.error_type == STAY_CHANGE_TASK,
                        )
                save_note(tenant_id, revision, row)
                link.reservation_id = row.id
                outcome = "imported"
            if not stale and watermark["insertedAt"] >= link.latest_revision_at:
                link.latest_revision_at = watermark["insertedAt"]
                link.latest_revision_id = watermark["id"]
                link.latest_status = watermark["status"]
            receipt = ChannelRevision(
                tenant_id=tenant_id,
                revision_id=revision["id"],
                booking_id=revision["bookingId"],
                reservation_id=row.id if row else None,
                outcome=outcome,
                money_snapshot={
                    key: value
                    for key, value in row.pricing_snapshot["channel"].items()
                    if key != "guestName"
                }
                if outcome == "imported"
                else {},
            )
            db.session.add(receipt)
            db.session.flush()
    except ApiError as error:
        if revision["insertedAt"] > link.latest_revision_at:
            link.latest_revision_at = revision["insertedAt"]
            link.latest_revision_id = revision["id"]
            # An unresolved later update cannot clear an established cancellation.
            if link.latest_status != "cancelled":
                link.latest_status = revision["status"]
        if review is None:
            review = ChannelBookingReview(
                tenant_id=tenant_id,
                revision_id=revision["id"],
                booking_id=revision["bookingId"],
                provider_status=revision["status"],
                revision_at=revision["insertedAt"],
                details={**review_details(entity), "guest": guest_details(entity["attributes"])},
            )
            db.session.add(review)
        review.error_code = (
            "room_unavailable"
            if error.code in {"NO_AVAILABILITY", "INVENTORY_CONFLICT"}
            else error.code
        )
        db.session.flush()
        request_publication(tenant_id, touched)
        return review
    pending = open_reviews(
        tenant_id,
        revision["bookingId"],
        or_(
            ChannelBookingReview.revision_at < watermark["insertedAt"],
            ChannelBookingReview.revision_id.in_({revision["id"], watermark["id"]}),
        ),
    )
    for pending_review in pending:
        pending_review.resolved_at = utcnow()
        if pending_review.revision_id != receipt.revision_id:
            db.session.add(
                ChannelRevision(
                    tenant_id=tenant_id,
                    revision_id=pending_review.revision_id,
                    booking_id=revision["bookingId"],
                    reservation_id=row.id if row else None,
                    outcome="cancelled"
                    if pending_review.revision_id == watermark["id"]
                    and watermark["status"] == "cancelled"
                    else "stale",
                )
            )
    db.session.flush()
    if outcome == "imported" and pending and not had_stay and review is None:
        # Someone may have entered it by hand while its earlier update waited for a person.
        raise_task(
            tenant_id,
            row.id,
            receipt.id,
            row.source_name,
            "reviewed_booking_imported_check_duplicate",
        )
    request_publication(tenant_id, touched)
    return receipt


def open_reviews(tenant_id, booking_id, *scope):
    return db.session.scalars(
        select(ChannelBookingReview).where(
            ChannelBookingReview.tenant_id == tenant_id,
            ChannelBookingReview.booking_id == booking_id,
            ChannelBookingReview.resolved_at.is_(None),
            *scope,
        )
    ).all()


def settled_by_hand(tenant_id, entity, row):
    """A person already matched this stay with exactly what the OTA sends once more."""
    channel = (row.pricing_snapshot or {}).get("channel") or {}
    settled = db.session.scalar(
        select(ChannelBookingReview.details)
        .join(
            ChannelReviewResolution,
            (ChannelReviewResolution.tenant_id == ChannelBookingReview.tenant_id)
            & (ChannelReviewResolution.review_id == ChannelBookingReview.id),
        )
        .where(
            ChannelReviewResolution.tenant_id == tenant_id,
            ChannelReviewResolution.id == channel.get("lastManualResolutionId"),
        )
    )
    if settled is None:
        return False
    guest, name = settled.get("guest") or {}, guest_details(entity["attributes"])["name"]
    return {**review_details(entity), "guest": guest} == settled and name in {
        "",
        guest.get("name"),
    }


def booking_nights(tenant_id, entity, row):
    """What the OTA sells now and sold before: Channex may adjust its own stock for these.

    It lowers stock for every new booking and, depending on the property, also moves or
    restores it for a change or cancellation, whatever the hotel decided about the stay.
    https://docs.channex.io/api-v.1-documentation/hotels-collection
    """
    from .service import review_window

    reviewed = db.session.scalars(
        select(ChannelBookingReview.details).where(
            ChannelBookingReview.tenant_id == tenant_id,
            ChannelBookingReview.booking_id == entity["attributes"]["booking_id"],
        )
    )
    channel = (row.pricing_snapshot or {}).get("channel") if row else None
    return [
        nights
        for details in (review_details(entity), channel, *reviewed)
        for nights in review_window(details)
    ]


def publish_reviews(tenant_id, reviews):
    """A review holds the rooms it sold; closing one changes OTA stock."""
    from .service import request_publication, review_window

    request_publication(
        tenant_id, [nights for review in reviews for nights in review_window(review.details)]
    )


def provider_rooms(revision):
    return [
        {
            "roomTypeId": room["typeId"],
            "ratePlanId": room["rateId"],
            "occupancy": room["occupancy"],
            "days": {day: str(amount) for day, amount in room["providerPrices"].items()},
        }
        for room in revision["rooms"]
    ]


def provider_extras(revision):
    return [{**line, "amount": str(line["amount"])} for line in revision["extras"]]


def same_stay(row, revision):
    """OTAs also send revisions for a new card or note, even after the guest has arrived.

    Only what the OTA sold counts; the front desk may have extended the stay since.
    """
    channel = (row.pricing_snapshot or {}).get("channel") or {}
    return (
        row.currency == revision["currency"]
        and channel.get("rooms") == provider_rooms(revision)
        and channel.get("extras") == provider_extras(revision)
    )


def provider_commission(pricing, revision):
    if revision["otaCommission"] is None:
        return pricing
    return {
        **pricing,
        "commission": {
            **(pricing.get("commission") or {}),
            "providerAmount": str(revision["otaCommission"]),
            "providerRevisionId": revision["id"],
            "basis": "provider_amount",
        },
    }


def apply_terms(revision, row):
    """A new commission or payment collector leaves the stay of an arrived guest alone."""
    pricing = row.pricing_snapshot
    commission = (pricing.get("commission") or {}).get("providerAmount")
    if pricing["channel"].get("paymentCollect") == revision["paymentCollect"] and (
        revision["otaCommission"] is None
        or commission is not None
        and Decimal(commission) == revision["otaCommission"]
    ):
        return
    if row.status != "IN_HOUSE":
        invalid("booking_requires_review")  # its commission may already be settled
    channel = {
        **pricing["channel"],
        "revisionId": revision["id"],
        "paymentCollect": revision["paymentCollect"],
    }
    row.pricing_snapshot = provider_commission({**pricing, "channel": channel}, revision)
    audit("reservation.updated", "reservation", row.id, {"stayChanged": False})


def save_note(tenant_id, revision, row):
    message = f"Ghi chú từ {revision['source']}: {revision['notes']}"
    if revision["notes"] and not db.session.scalar(
        select(BookingNote.id)
        .where(
            BookingNote.tenant_id == tenant_id,
            BookingNote.reservation_id == row.id,
            BookingNote.text == message,
        )
        .limit(1)
    ):
        db.session.add(
            BookingNote(tenant_id=tenant_id, reservation_id=row.id, text=message, user_id=g.user.id)
        )


def apply_stay(tenant_id, revision, row):
    from ..reconciliation.business_days import ensure_open_day

    ensure_open_day(tenant_id, min(row.check_in, revision["start"]) if row else revision["start"])
    mappings = {}
    for mapping in db.session.scalars(
        select(ChannelMapping).where(ChannelMapping.tenant_id == tenant_id)
    ):
        for rate_id in [mapping.remote_rate_plan_id, *(mapping.inbound_rate_plan_ids or [])]:
            key = (mapping.remote_room_type_id, rate_id)
            if key in mappings and mappings[key].id != mapping.id:
                invalid("booking_mapping_ambiguous")
            mappings[key] = mapping
    previous_commission = (row.pricing_snapshot or {}).get("commission") if row else None
    if (
        previous_commission
        and "providerAmount" in previous_commission
        and revision["otaCommission"] is None
        and revision["amount"]
        != Decimal((row.pricing_snapshot.get("channel") or {}).get("amount", "-1"))
    ):
        invalid("booking_commission_missing")
    for room in revision["rooms"]:
        mapping = mappings.get((room["typeId"], room["rateId"]))
        if not mapping or (not mapping.active and mapping.used_at is None):
            invalid("booking_unmapped")
        room["localTypeId"] = mapping.room_type_id
        mapping.used_at = mapping.used_at or utcnow()
        from .service import publication_ranges

        mapping.published_ranges = publication_ranges(
            [
                *mapping.published_ranges,
                {"start": revision["start"].isoformat(), "end": revision["end"].isoformat()},
            ]
        )
    kinds = sorted({r["localTypeId"] for r in revision["rooms"]})
    types = {
        r.id: r
        for r in db.session.scalars(
            select(RoomType).where(RoomType.tenant_id == tenant_id, RoomType.id.in_(kinds))
        )
    }
    if any(r["localTypeId"] not in types for r in revision["rooms"]):
        invalid("booking_unmapped")
    if any(not types[r["localTypeId"]].active for r in revision["rooms"]):
        invalid("channel_room_type_inactive")
    if any(
        r["occupancy"]["adults"] + r["occupancy"]["children"] > types[r["localTypeId"]].capacity
        for r in revision["rooms"]
    ):
        invalid("invalid_booking_occupancy")
    old_start, old_end = (
        (row.check_in, row.check_out) if row else (revision["start"], revision["end"])
    )
    old_rooms = (
        list(
            db.session.scalars(
                select(ReservationRoom).where(
                    ReservationRoom.tenant_id == tenant_id, ReservationRoom.reservation_id == row.id
                )
            )
        )
        if row
        else []
    )
    candidates = list(
        db.session.scalars(
            select(PhysicalRoom)
            .where(
                PhysicalRoom.tenant_id == tenant_id,
                PhysicalRoom.room_type_id.in_(set(kinds) | {r.room_type_id for r in old_rooms}),
            )
            .order_by(PhysicalRoom.id)
            .with_for_update()
        )
    )
    if any(not any(r.room_type_id == kind and r.active for r in candidates) for kind in kinds):
        invalid("channel_room_inactive")
    lock_inventory(
        tenant_id,
        sorted(set(kinds) | {r.room_type_id for r in old_rooms}),
        min(old_start, revision["start"]),
        max(old_end, revision["end"]),
    )
    blocked = set(
        db.session.scalars(
            select(RoomBlock.room_id).where(
                RoomBlock.tenant_id == tenant_id,
                RoomBlock.start_date < revision["end"],
                RoomBlock.end_date > revision["start"],
            )
        )
    )
    overlaps = select(ReservationRoom.room_id).where(
        ReservationRoom.tenant_id == tenant_id,
        ReservationRoom.active.is_(True),
        ReservationRoom.check_in < revision["end"],
        ReservationRoom.check_out > revision["start"],
    )
    if row:
        overlaps = overlaps.where(ReservationRoom.reservation_id != row.id)
    blocked.update(db.session.scalars(overlaps))
    # Keep the rooms the front desk already assigned whenever they are still free.
    current_rooms = {r.room_id for r in old_rooms}
    candidates.sort(key=lambda r: (r.id not in current_rooms, len(r.number), r.number))
    assigned = []
    for requested in revision["rooms"]:
        chosen = next(
            (
                r
                for r in candidates
                if r.room_type_id == requested["localTypeId"]
                and r.active
                and r.condition != "maintenance"
                and r.id not in blocked
            ),
            None,
        )
        if chosen is None:
            invalid("room_unavailable")
        assigned.append(chosen)
        blocked.add(chosen.id)
    snapshot = snapshot_money(tenant_id, revision["currency"], revision["amount"], source=row)
    previous = ((row.pricing_snapshot or {}).get("channel") or {}) if row else {}
    pricing = {
        "version": 1,
        "rules": [],
        "discount": None,
        "channel": {
            "provider": "channex",
            "bookingId": revision["bookingId"],
            "revisionId": revision["id"],
            "otaCode": revision["otaCode"],
            "uniqueId": revision["uniqueId"],
            "guestName": revision["name"] or previous.get("guestName", ""),
            "arrivalHour": revision["arrivalHour"],
            "currency": revision["currency"],
            "amount": str(revision["amount"]),
            "baseCurrency": snapshot["base_currency"],
            "exchangeRate": str(snapshot["exchange_rate"]),
            "baseAmount": str(snapshot["base_amount"]),
            "paymentCollect": revision["paymentCollect"],
            "otaCommission": str(revision["otaCommission"])
            if revision["otaCommission"] is not None
            else None,
            "extras": provider_extras(revision),
            "rooms": provider_rooms(revision),
        },
    }
    if row is None:
        sources = db.session.scalars(
            select(Master)
            .where(
                Master.tenant_id == tenant_id,
                Master.catalog == "bookingSources",
                Master.active.is_(True),
                Master.data["type"].astext == "OTA",
            )
            .order_by(Master.name)
            .with_for_update(read=True)
        )
        name = revision["source"].casefold()
        source = next((row for row in sources if channel_name(row.name).casefold() == name), None)
        if source:
            pricing["commission"] = commission_snapshot(source)
        row = Reservation(
            tenant_id=tenant_id,
            check_in=revision["start"],
            check_out=revision["end"],
            source_name=source.name if source else revision["source"],
            source_id=source.id if source else None,
            currency=revision["currency"],
            pricing_snapshot=pricing,
            guest_name=revision["name"] or "Khách OTA",
            **snapshot,
        )
        db.session.add(row)
        db.session.flush()
    else:
        if (row.pricing_snapshot or {}).get("commission"):
            pricing["commission"] = row.pricing_snapshot["commission"]
        inventory(tenant_id, old_rooms, old_start, old_end, -1)
        for model in (ReservationNight, ReservationRoom):
            db.session.execute(
                delete(model).where(model.tenant_id == tenant_id, model.reservation_id == row.id)
            )
        row.check_in, row.check_out, row.pricing_snapshot, row.base_amount = (
            revision["start"],
            revision["end"],
            pricing,
            snapshot["base_amount"],
        )
    row.pricing_snapshot = provider_commission(pricing, revision)
    nightly = []
    for physical, requested in zip(assigned, revision["rooms"]):
        for day, price in requested["prices"].items():
            nightly.append(
                {
                    "roomId": physical.id,
                    "room": physical.number,
                    "roomTypeId": physical.room_type_id,
                    "date": day,
                    "price": str(price),
                    "baseAmount": str(
                        snapshot_money(tenant_id, row.currency, price, source=row)["base_amount"]
                    ),
                }
            )
    add_stay(
        row,
        assigned,
        {
            "nightlyRates": nightly,
            "baseCurrency": row.base_currency,
            "exchangeRate": str(row.exchange_rate),
        },
    )
    charge_ids = post_extras(
        tenant_id,
        row,
        extra_changes(previous.get("extras") or [], revision["extras"]),
        "Điều chỉnh OTA",
    )
    row.base_amount = sum((Decimal(n["baseAmount"]) for n in nightly), Decimal(0)) + sum(
        (
            snapshot_money(tenant_id, row.currency, line["amount"], source=row)["base_amount"]
            for line in revision["extras"]
        ),
        Decimal(0),
    )
    row.pricing_snapshot = {
        **row.pricing_snapshot,
        "channel": {
            **row.pricing_snapshot["channel"],
            "baseAmount": str(row.base_amount),
            "chargeIds": [*(previous.get("chargeIds") or []), *charge_ids],
        },
    }
    inventory(tenant_id, assigned, row.check_in, row.check_out, 1)
    guest = db.session.scalar(
        select(Guest)
        .join(
            ReservationGuest,
            (ReservationGuest.tenant_id == Guest.tenant_id)
            & (ReservationGuest.guest_id == Guest.id),
        )
        .where(
            ReservationGuest.tenant_id == tenant_id,
            ReservationGuest.reservation_id == row.id,
            ReservationGuest.is_primary.is_(True),
        )
    )
    if guest and revision["name"] in {"", guest.name, previous.get("guestName")}:
        # Same person: keep what the front desk completed or corrected, only fill gaps.
        guest.phone = guest.phone or revision["phone"]
        guest.email = guest.email or revision["email"]
    else:
        guest = Guest(
            tenant_id=tenant_id,
            name=revision["name"] or "Khách OTA",
            phone=revision["phone"],
            email=revision["email"],
        )
        db.session.add(guest)
        db.session.flush()
        # OTA revisions identify the primary guest, not companions entered in the PMS.
        db.session.execute(
            delete(ReservationGuest).where(
                ReservationGuest.tenant_id == tenant_id,
                ReservationGuest.reservation_id == row.id,
                ReservationGuest.is_primary.is_(True),
            )
        )
        db.session.add(
            ReservationGuest(
                tenant_id=tenant_id, reservation_id=row.id, guest_id=guest.id, is_primary=True
            )
        )
    row.guest_name, row.guest_phone = guest.name, guest.phone
    audit(
        "reservation.updated" if old_rooms else "reservation.created",
        "reservation",
        row.id,
        {
            "checkIn": row.check_in.isoformat(),
            "checkOut": row.check_out.isoformat(),
            "oldCheckIn": old_start.isoformat(),
            "oldCheckOut": old_end.isoformat(),
        },
    )
    return row
