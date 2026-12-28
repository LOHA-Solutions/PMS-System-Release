"""Durable bounded work; imports and ACK jobs commit before any remote ACK.

Workers serialize per hotel and release the tenant mutation lock during network
calls after persisting a claim, so a slow provider never blocks the front desk.
New hotel writes widen the one waiting publication, or queue a fresh one while
the previous snapshot is in flight.
"""

from collections import Counter, defaultdict, namedtuple
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from urllib.parse import quote

from flask import current_app, g
from sqlalchemy import Text, case, cast, exists, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.exc import OperationalError, SQLAlchemyError

from ..bookings.models import ReservationRoom
from ..catalog.models import (
    DailyPlanRate,
    DailyRate,
    PhysicalRoom,
    RoomBlock,
    RoomRatePlan,
    RoomType,
    RoomTypeAvailability,
)
from ..catalog.routes import date_range, money_value
from ..core_models import TenantUser, User, utcnow
from ..extensions import db
from ..pricing.engine import business_date
from ..security import GLOBAL_ROLES, ApiError, audit, set_context, whole_hotel
from ..subscriptions import enforce_entitlements, entitlement, feature_enabled, lock_tenant
from .ari_window import publication_windows
from .client import (
    DATE_FIELDS,
    NO_LIMITS,
    SINGLE_TIMEOUT_SECONDS,
    ChannexClient,
    ProviderError,
    remote_id,
)
from .credentials import load_credentials
from .models import (
    ChannelBooking,
    ChannelBookingReview,
    ChannelConnection,
    ChannelJob,
    ChannelMapping,
    ChannelRevision,
    ChannelSyncIncident,
)
from .queue_policy import allowed_kinds, booking_event, halt
from .queue_policy import blocked as queue_blocked
from .queue_policy import policy as queue_policy

ARI_KINDS = ("push_ari", "pause_mapping")
ACK_OUTCOMES = ("imported", "stale", "cancelled")
DEFERRED = object()
# Channex certification expects 500 nights on sale; the daily baseline keeps them rolling.
HORIZON_DAYS = 500
# Stock someone asked to resend is retried for about half a day. The minute poll, the waiting
# publication and OTA bookings never give up, so they recover by themselves; owners hear early.
JOB_ATTEMPTS, ARI_ATTEMPTS, ALERT_ATTEMPT = 5, 150, 5
MAX_BACKOFF, OUTAGE_BACKOFF = 300, 60
# Channex changes its own stock about two seconds after it announces an OTA booking;
# publications compare again until this time has passed.
SETTLE_SECONDS, SETTLE_PAUSE = 30, 15
# Long enough to finish what made the hotel reconcile again, such as a new room type.
RECONCILE_REMINDER = timedelta(minutes=15)
# A publication that waits for one of these has not failed.
WAITING_ERRORS = {"channel_bookings_pending", "channel_queue_paused", "channel_stock_settling"}
# Channex did not answer; the same request may simply work later.
TRANSPORT_ERRORS = {"provider_rate_limited", "provider_unavailable"}
# The hotel may not publish now; its nights are remembered until it may.
BLOCKED_ERRORS = {
    "channel_inactive",
    "feature_disabled",
    "subscription_inactive",
    "tenant_suspended",
}
# Channex took everything else; only the refused nights stay as they were.
PARTIAL_ERRORS = {
    "channel_rate_invalid",
    "channel_rate_rejected",
    "channel_room_count_rejected",
    "channel_stock_rejected",
}
# What a job went through, as opposed to what it has to do.
JOB_MARKS = ["priority", "providerTasks", "requestFailure"]
# The stock and prices that are safe to publish, plus why some nights are not. `rooms` names
# the Channex room type of every Channex rate plan.
Snapshot = namedtuple("Snapshot", "availability restrictions held unpriced rooms")


def window(start, end):
    days = date_range(start, end)
    if len(days) > 31:
        raise ApiError(
            422, "channel_window_too_large", "Đồng bộ giá/phòng tối đa 31 ngày mỗi tác vụ."
        )
    return days


def sync_windows(connection, today):
    """Nights that are kept up to date without anyone asking.

    The whole horizon rolls on, unless someone chose the nights to sell: then only those
    and the nights already on sale, whose stock has to follow the hotel.
    """
    published = [
        window
        for ranges in db.session.scalars(
            select(ChannelMapping.published_ranges).where(
                ChannelMapping.tenant_id == connection.tenant_id, ChannelMapping.active.is_(True)
            )
        )
        for window in ranges or []
    ]
    return publication_windows(connection, today, HORIZON_DAYS, published)


def queue_job(tenant_id, actor_id, kind, details, dedupe=None, *, retry_failed=False):
    existing = None
    if dedupe:
        existing = db.session.scalar(
            select(ChannelJob).where(
                ChannelJob.tenant_id == tenant_id, ChannelJob.dedupe_key == dedupe
            )
        )
        if existing and not (retry_failed and existing.status == "failed"):
            return existing
    if kind in {"push_ari", "setup_webhook"} or (
        kind == "pull_bookings" and not details.get("revisionId")
    ):
        existing = db.session.scalar(
            select(ChannelJob).where(
                ChannelJob.tenant_id == tenant_id,
                ChannelJob.kind == kind,
                ChannelJob.status == "queued",
                ChannelJob.payload.op("-")(cast(JOB_MARKS, ARRAY(Text)))
                == {key: value for key, value in details.items() if key not in JOB_MARKS},
            )
        )
        if existing:
            if dedupe and existing.dedupe_key is None:
                existing.dedupe_key = dedupe
            return existing
    pending = db.session.scalar(
        select(func.count())
        .select_from(ChannelJob)
        .where(ChannelJob.tenant_id == tenant_id, ChannelJob.status.in_(["queued", "processing"]))
    )
    if pending >= 500:
        raise ApiError(
            409, "channel_queue_full", "Hàng đợi đồng bộ đã đầy; cần xử lý các tác vụ đang chờ."
        )
    if existing is not None:
        existing.status = "queued"
        existing.error_code = existing.completed_at = None
        existing.available_at, existing.attempts, existing.actor_id = utcnow(), 0, actor_id
        audit("channel.retried", "channel_job", existing.id)
        return existing
    row = ChannelJob(
        tenant_id=tenant_id, actor_id=actor_id, kind=kind, payload=details, dedupe_key=dedupe
    )
    db.session.add(row)
    db.session.flush()
    return row


def queue_publication(tenant_id, actor_id, ranges, dedupe=None):
    """Keep one automatic publication waiting per hotel; a later change only widens it.

    Publishing compares each night with Channex first, so extra nights cost a read
    and never an extra update. Callers hold the tenant lock.
    """
    if dedupe and (
        scheduled := db.session.scalar(
            select(ChannelJob).where(
                ChannelJob.tenant_id == tenant_id, ChannelJob.dedupe_key == dedupe
            )
        )
    ):
        return scheduled
    waiting = db.session.scalar(
        select(ChannelJob)
        .where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.kind == "push_ari",
            ChannelJob.status == "queued",
            ChannelJob.payload["full"].astext.is_(None),
        )
        .order_by(ChannelJob.created_at, ChannelJob.id)
        .limit(1)
    )
    ranges = [{"start": start.isoformat(), "end": end.isoformat()} for start, end in ranges]
    # The daily comparison is nobody's change; the hotel hears when its own ones arrived.
    marks = {} if dedupe else {"priority": "change"}
    if waiting is None:
        details = {**publication_payload(ranges), **marks}
        return queue_job(tenant_id, actor_id, "push_ari", details, dedupe)
    marks = {key: waiting.payload[key] for key in JOB_MARKS if key in waiting.payload} | marks
    waiting.payload = {
        **publication_payload([*job_ranges(waiting.payload), *ranges]),
        **marks,
    }
    waiting.dedupe_key = dedupe or waiting.dedupe_key
    if dedupe is None:  # a fresh sale must not wait for the backoff of an earlier failure
        waiting.available_at = min(waiting.available_at, utcnow())
    return waiting


def standing(job):
    """The minute poll and the waiting publication: scheduled work nobody has to restart."""
    return (job.dedupe_key or "").startswith("poll:") or (
        job.kind == "push_ari" and not job.payload.get("full")
    )


def attempts_left(job):
    return (
        standing(job)
        or "revisionId" in job.payload
        or job.attempts < (ARI_ATTEMPTS if job.kind in ARI_KINDS else JOB_ATTEMPTS)
    )


def backoff(attempts, longest=MAX_BACKOFF):
    return timedelta(seconds=min(30 * 2 ** min(attempts - 1, 10), longest))


def publication_payload(ranges):
    merged = publication_ranges(ranges)
    details = {"start": merged[0]["start"], "end": merged[-1]["end"]}
    return {**details, "ranges": merged} if len(merged) > 1 else details


def job_ranges(details):
    return details.get("ranges") or [{"start": details["start"], "end": details["end"]}]


def changes_arrived(tenant_id, job, connection):
    """Tell the hotel once, when nothing it changed or asked to send is still on its way."""

    def asked(payload):
        return payload["priority"].astext.is_not(None) | payload["full"].astext.is_not(None)

    if (
        job.kind != "push_ari"
        or not (job.payload.get("priority") or job.payload.get("full"))
        or connection.inventory_reconciled_at is None
        or connection.pending_ari_start is not None
    ):
        return False
    return not db.session.scalar(
        select(
            exists().where(
                ChannelJob.tenant_id == tenant_id,
                ChannelJob.kind == "push_ari",
                ChannelJob.id != job.id,
                ChannelJob.status.in_(["queued", "processing"]),
                asked(ChannelJob.payload),
            )
        )
    )


def current_owner(tenant_id):
    """Scheduled work continues under the hotel's owner after its configurer leaves."""
    return db.session.scalar(
        select(User.id)
        .join(TenantUser, TenantUser.user_id == User.id)
        .where(
            TenantUser.tenant_id == tenant_id,
            TenantUser.active.is_(True),
            TenantUser.role == "HOTEL_OWNER",
            User.active.is_(True),
        )
        .order_by(TenantUser.id)
        .limit(1)
    )


def authorize_actor(tenant_id, actor_id, *, operation=None):
    user = db.session.get(User, actor_id)
    membership = db.session.scalar(
        select(TenantUser).where(
            TenantUser.tenant_id == tenant_id,
            TenantUser.user_id == actor_id,
            TenantUser.active.is_(True),
            TenantUser.role == "HOTEL_OWNER",
        )
    )
    if not user or not user.active or (not membership and user.global_role not in GLOBAL_ROLES):
        raise ApiError(403, "channel_actor_revoked", "Người cấu hình kênh không còn quyền đồng bộ.")
    g.user, g.role = user, "HOTEL_OWNER"
    # System support jobs use the existing background scope for this hotel only.
    # HTTP requests always keep their actor and use the narrower OTA policies.
    set_context("" if user.global_role in GLOBAL_ROLES else user.id, tenant_id)
    if g.tenant.status != "active":
        raise ApiError(403, "tenant_suspended", "Khách sạn đang bị tạm ngưng.")
    enforce_entitlements("channels.write", operation=operation)


def authorize_job(tenant_id, job, connection):
    """Queued work continues under the hotel's current owner after its author leaves."""
    try:
        authorize_actor(tenant_id, job.actor_id, operation=job.kind)
    except ApiError as error:
        if (
            error.code != "channel_actor_revoked"
            or job.kind == "load_bookings"
            or connection is None
            or connection.actor_id == job.actor_id
        ):
            raise
        authorize_actor(tenant_id, connection.actor_id, operation=job.kind)
        job.actor_id = connection.actor_id


def changed_nights(entry):
    """Windows whose stock or price an audited hotel change may have altered; None is all."""
    details, everything = entry.details or {}, None
    if entry.event == "reservation.updated" and details.get("stayChanged") is False:
        return []
    # Until the hotel confirms its bookings, the OTAs only hear of rooms it sold or closed.
    if entry.event in {
        "channel.mapped",
        "channel.configured",
        "channel.inventory_reconciled",
        "channel.rate_plan_linked",
        "channex.room_type.created",
        "channex.room_type.updated",
        "channex.rate_plan.created",
        "channex.rate_plan.updated",
    } or (
        entry.event in {"master.saved", "master.toggled"}
        and entry.entity_type in {"rooms", "roomTypes"}
    ):
        return everything
    if entry.event in {"room.maintenance", "room.clean", "room.dirty", "room.inspection"}:
        # Cleaning keeps a room sellable; only entering or leaving maintenance changes stock.
        condition, previous = entry.event.removeprefix("room."), details.get("from")
        return (
            everything if condition != previous and "maintenance" in {condition, previous} else []
        )
    if entry.event not in {
        "reservation.created",
        "reservation.updated",
        "reservation.status",
        "rates.saved",
        "channel.rates_saved",
        "room_to_sell.saved",
        "room.blocked",
        "room.unblocked",
    }:
        return []
    ranges = [
        (date.fromisoformat(details[start_key]), date.fromisoformat(details[end_key]))
        for start_key, end_key in (
            ("start", "end"),
            ("checkIn", "checkOut"),
            ("oldCheckIn", "oldCheckOut"),
            ("effectiveDate", "previousCheckOut"),
            ("effectiveDate", "checkOut"),
        )
        if details.get(start_key) and details.get(end_key)
    ]
    return ranges or everything


def enqueue_audit(entry):
    """An outbox job is part of the same transaction as the initiating mutation."""
    if entry.tenant_id:
        request_publication(entry.tenant_id, changed_nights(entry))


def request_publication(tenant_id, ranges):
    """Publish these nights soon, or remember them until the hotel may publish again."""
    if ranges is not None and not ranges:
        return
    connection = db.session.scalar(
        select(ChannelConnection).where(
            ChannelConnection.tenant_id == tenant_id, ChannelConnection.active.is_(True)
        )
    )
    if not connection or not db.session.scalar(
        select(ChannelMapping.id)
        .where(ChannelMapping.tenant_id == tenant_id, ChannelMapping.active.is_(True))
        .limit(1)
    ):
        return
    today = business_date(g.tenant)
    ranges = [
        (max(today, start), end)
        for start, end in (sync_windows(connection, today) if ranges is None else ranges)
        if end > max(today, start)
    ]
    if not ranges:
        return
    if may_publish(connection) and feature_enabled("OTA_SYNC", for_write=True):
        try:
            queue_publication(tenant_id, connection.actor_id, ranges)
            return
        except ApiError as error:
            if error.code != "channel_queue_full":
                raise
    # Keep the change in this transaction under backpressure, before the first reconciliation
    # and while the plan is expired: OTA bookings are still imported then.
    remember_nights(connection, ranges)


def published_before(tenant_id):
    """Whether Channex already sells stock this hotel published."""
    return db.session.scalar(
        select(
            exists().where(
                ChannelJob.tenant_id == tenant_id,
                ChannelJob.kind == "push_ari",
                or_(ChannelJob.status == "succeeded", ChannelJob.error_code.in_(PARTIAL_ERRORS)),
            )
        )
    )


def may_publish(connection):
    """A hotel on sale still takes rooms off the OTAs while it has to reconcile again."""
    return connection.inventory_reconciled_at is not None or published_before(connection.tenant_id)


def waits_for_reconciliation(job, connection):
    """Until the hotel confirmed its bookings, only its sales may lower the stock on sale."""
    return (
        job.kind == "push_ari"
        and connection.inventory_reconciled_at is None
        and (bool(job.payload.get("full")) or not published_before(connection.tenant_id))
    )


def remember_nights(connection, ranges):
    first, last = min(start for start, _ in ranges), max(end for _, end in ranges)
    connection.pending_ari_start = min(connection.pending_ari_start or first, first)
    connection.pending_ari_end = max(connection.pending_ari_end or last, last)
    connection.pending_ari_since = connection.pending_ari_since or utcnow()


def drain_pending_ari(connection):
    first, last = connection.pending_ari_start, connection.pending_ari_end
    if first is None or not may_publish(connection):
        return
    first = max(first, business_date(g.tenant))
    if first < last:
        try:
            queue_publication(connection.tenant_id, connection.actor_id, [(first, last)])
        except ApiError as error:
            if error.code != "channel_queue_full":
                raise
            return
    connection.pending_ari_start = connection.pending_ari_end = None
    connection.pending_ari_since = None


def _relationship(entity, key):
    try:
        return entity["relationships"][key]["data"]["id"]
    except KeyError, TypeError:
        raise ProviderError("channel_mapping_invalid") from None


def _catalog_index(entities):
    if not isinstance(entities, list) or any(
        not isinstance(e, dict) or not isinstance(e.get("attributes"), dict) for e in entities
    ):
        raise ProviderError("provider_invalid_response")
    result = {remote_id(e.get("id")): e for e in entities}
    if len(result) != len(entities):
        raise ProviderError("provider_invalid_response")
    return result


def supported_rate_plan(attributes, currency):
    return (
        attributes.get("sell_mode") == "per_room"
        and attributes.get("rate_mode") == "manual"
        and attributes.get("currency") == currency
        and attributes.get("inherit_rate", False) is False
    )


def catalog_options(connection, client, currency, *, remote_view=False):
    return catalog_values(
        client.catalog("room_types", connection.property_id),
        client.catalog("rate_plans", connection.property_id),
        connection.property_id,
        currency,
        remote_view=remote_view,
    )


def rate_defaults(attributes):
    options = attributes.get("options")
    if options is None:
        return None, False
    if not isinstance(options, list) or len(options) > 50:
        raise ProviderError("provider_invalid_response")
    primary, seen = [], set()
    for option in options:
        if (
            not isinstance(option, dict)
            or type(option.get("occupancy")) is not int
            or not 1 <= option["occupancy"] <= 50
            or not isinstance(option.get("is_primary"), bool)
            or option["occupancy"] in seen
        ):
            raise ProviderError("provider_invalid_response")
        seen.add(option["occupancy"])
        if option["is_primary"]:
            primary.append(option)
    if options and len(primary) != 1:
        raise ProviderError("provider_invalid_response")
    value = primary[0].get("rate") if primary else None
    if value is not None:
        if (
            not isinstance(value, (str, int, float))
            or isinstance(value, bool)
            or len(str(value)) > 50
        ):
            raise ProviderError("provider_invalid_response")
        try:
            value = format(money_value(value), ".4f")
        except ApiError:
            raise ProviderError("provider_invalid_response") from None
    editable = (
        len(options) == 1
        and supported_rate_plan(attributes, attributes.get("currency"))
        and attributes.get("ui_read_only", False) is False
        and options[0].get("derived_option") in (None, {})
    )
    return value, editable


def catalog_values(room_entities, rate_entities, property_id, currency, *, remote_view=False):
    rooms = _catalog_index(room_entities)
    rates = _catalog_index(rate_entities)
    room_types, rate_plans = [], []
    for index, output in ((rooms, room_types), (rates, rate_plans)):
        for identifier, entity in index.items():
            attributes = entity["attributes"]
            title = attributes.get("title")
            if (
                not isinstance(title, str)
                or not title.strip()
                or len(title) > 500
                or _relationship(entity, "property") != property_id
            ):
                raise ProviderError("provider_invalid_response")
            value = {"id": identifier, "name": title}
            if remote_view:
                expected_type = "room_type" if index is rooms else "rate_plan"
                if entity.get("type") != expected_type:
                    raise ProviderError("provider_invalid_response")
                if index is rooms:
                    for source, target in (
                        ("count_of_rooms", "countOfRooms"),
                        ("occ_adults", "adults"),
                        ("occ_children", "children"),
                        ("occ_infants", "infants"),
                    ):
                        count = attributes.get(source)
                        if count is not None and (
                            type(count) is not int or not 0 <= count <= 2**31 - 1
                        ):
                            raise ProviderError("provider_invalid_response")
                        value[target] = count
            if index is rates:
                room_type_id = remote_id(_relationship(entity, "room_type"))
                rate_currency = attributes.get("currency")
                if (
                    room_type_id not in rooms
                    or not isinstance(rate_currency, str)
                    or len(rate_currency) != 3
                    or not rate_currency.isascii()
                    or not rate_currency.isalpha()
                    or not rate_currency.isupper()
                    or not isinstance(attributes.get("sell_mode"), str)
                    or not isinstance(attributes.get("rate_mode"), str)
                    or not isinstance(attributes.get("inherit_rate", False), bool)
                ):
                    raise ProviderError("provider_invalid_response")
                value.update(
                    roomTypeId=room_type_id,
                    currency=rate_currency,
                    supported=supported_rate_plan(attributes, currency),
                )
                if remote_view:
                    for source, target in (("sell_mode", "sellMode"), ("rate_mode", "rateMode")):
                        mode = attributes[source]
                        if not mode.strip() or len(mode) > 100:
                            raise ProviderError("provider_invalid_response")
                        value[target] = mode
                    value["rate"], value["editable"] = rate_defaults(attributes)
            output.append(value)
    return {"roomTypes": room_types, "ratePlans": rate_plans}


def publication_ranges(ranges):
    """Merge exclusive date windows; keep future windows outside the rolling baseline."""
    merged = []
    for start, end in sorted(
        (date.fromisoformat(r["start"]), date.fromisoformat(r["end"])) for r in ranges
    ):
        if end <= start:
            raise ProviderError("channel_mapping_invalid")
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return [{"start": start.isoformat(), "end": end.isoformat()} for start, end in merged]


def record_publication(tenant_id, details):
    """Remember every night that was ever published, so a pause can close all of them."""
    for mapping in db.session.scalars(
        select(ChannelMapping).where(
            ChannelMapping.tenant_id == tenant_id, ChannelMapping.active.is_(True)
        )
    ):
        mapping.used_at = mapping.used_at or utcnow()
        mapping.published_ranges = publication_ranges(
            [*mapping.published_ranges, *job_ranges(details)]
        )


def paused_mapping(tenant_id, details):
    mapping = db.session.scalar(
        select(ChannelMapping).where(
            ChannelMapping.tenant_id == tenant_id, ChannelMapping.id == details.get("mappingId")
        )
    )
    if not mapping or not mapping.pause_requested:
        raise ProviderError("channel_mapping_pause_pending")
    return mapping


def close_sales(client, property_id, room_type_id, rate_plan_ids, nights, tonight):
    """Take every night off sale before the hotel stops publishing a room type.

    The first rate plan is the mapped one; a later one may be gone from Channex already.
    """
    from .publication import date_ranges, on_calendar, read_nights

    room = _catalog_index(client.catalog("room_types", property_id)).get(room_type_id)
    rates = _catalog_index(client.catalog("rate_plans", property_id))
    sold = [
        identifier
        for identifier in rate_plan_ids
        if identifier in rates
        and _relationship(rates[identifier], "property") == property_id
        and _relationship(rates[identifier], "room_type") == room_type_id
    ]
    if not room or _relationship(room, "property") != property_id or rate_plan_ids[0] not in sold:
        raise ProviderError("channel_mapping_invalid")

    def close(key, identifiers, values, read, push):
        rows = [
            {"property_id": property_id, key: identifier, "date": night.isoformat(), **values}
            for identifier in identifiers
            for night in nights
        ]
        stored = read_nights(read, property_id, rows)
        refused, _ = push(date_ranges(on_calendar(stored, key, rows, tonight), key))
        return refused

    refused = close(
        "room_type_id",
        [room_type_id],
        {"availability": 0},
        client.availability,
        client.push_availability,
    ) | close(
        "rate_plan_id",
        sold,
        {"stop_sell": True},
        client.restrictions,
        client.push_restrictions,
    )
    if refused - DATE_FIELDS:
        raise ProviderError("provider_rejected")


def validate_mapping_target(connection, client, room_id, rate_id, inbound_ids, currency):
    rooms = _catalog_index(client.catalog("room_types", connection.property_id))
    rates = _catalog_index(client.catalog("rate_plans", connection.property_id))
    if room_id not in rooms or _relationship(rooms[room_id], "property") != connection.property_id:
        raise ProviderError("channel_mapping_invalid")
    for identifier in [rate_id, *inbound_ids]:
        rate = rates.get(identifier)
        if (
            not rate
            or _relationship(rate, "property") != connection.property_id
            or _relationship(rate, "room_type") != room_id
            or rate["attributes"].get("currency") != currency
        ):
            raise ProviderError("channel_mapping_invalid")
        if identifier == rate_id and not supported_rate_plan(rate["attributes"], currency):
            raise ProviderError("channel_rate_plan_unsupported")


def pending_reviews(tenant_id):
    """Newest unresolved revision per booking; a revision always describes the whole stay."""
    rows = db.session.scalars(
        select(ChannelBookingReview)
        .where(
            ChannelBookingReview.tenant_id == tenant_id,
            ChannelBookingReview.resolved_at.is_(None),
        )
        .order_by(ChannelBookingReview.revision_at, ChannelBookingReview.created_at)
    )
    return [
        row
        for row in {row.booking_id: row for row in rows}.values()
        if row.provider_status != "cancelled"
    ]


def review_stays(details):
    """(Channex room type, sold nights) per room; nights is None when dates are unreadable."""

    def parsed(values):
        try:
            return [date.fromisoformat(value) for value in values]
        except TypeError, ValueError:
            return None

    stay = parsed([details.get("arrivalDate"), details.get("departureDate")])
    length = (stay[1] - stay[0]).days if stay else 0
    nights = [stay[0] + timedelta(days=i) for i in range(length)] if 0 < length <= 366 else None
    # Without a readable room list at least one room has been sold.
    return [
        (room.get("roomTypeId"), parsed(room.get("days") or ()) or nights)
        for room in details.get("rooms") or [{}]
    ]


def review_window(details):
    nights = [night for _, stay in review_stays(details or {}) for night in stay or []]
    return [(min(nights), max(nights) + timedelta(days=1))] if nights else []


def rooms_held_by_reviews(tenant_id, days):
    """Rooms an OTA already sold in bookings that still wait for manual reconciliation.

    Only the additional rooms are taken: a stay linked to the booking keeps its own
    rooms in the normal count. A room on an unknown Channex type is taken from every
    published type, because any of them may have to host it.
    """
    mappings = db.session.scalars(
        select(ChannelMapping).where(ChannelMapping.tenant_id == tenant_id)
    ).all()
    known = {mapping.remote_room_type_id: mapping.room_type_id for mapping in mappings}
    published = [mapping.room_type_id for mapping in mappings if mapping.active]
    wanted, held = set(days), Counter()
    for review in pending_reviews(tenant_id):
        sold = Counter()
        for remote_type, stay in review_stays(review.details or {}):
            for night in wanted.intersection(stay or []):
                for type_id in [known[remote_type]] if remote_type in known else published:
                    sold[type_id, night] += 1
        if not sold:
            continue
        for type_id, start, end in db.session.execute(
            select(
                ReservationRoom.room_type_id, ReservationRoom.check_in, ReservationRoom.check_out
            )
            .join(
                ChannelBooking,
                (ChannelBooking.tenant_id == ReservationRoom.tenant_id)
                & (ChannelBooking.reservation_id == ReservationRoom.reservation_id),
            )
            .where(
                ReservationRoom.tenant_id == tenant_id,
                ReservationRoom.active.is_(True),
                ChannelBooking.booking_id == review.booking_id,
            )
        ):
            for key in [key for key in sold if key[0] == type_id and start <= key[1] < end]:
                sold[key] -= 1
        held.update(
            {key: count for key, count in sold.items() if count > 0 and key[0] in published}
        )
    return held


def saved_revisions(tenant_id, revision_ids, model=ChannelRevision):
    return set(
        db.session.scalars(
            select(model.revision_id).where(
                model.tenant_id == tenant_id, model.revision_id.in_(revision_ids)
            )
        )
    )


def queue_offered(tenant_id, actor_id, offered, *, retry_failed=False):
    """Import the revisions Channex still offers; acknowledge those already imported."""
    imported = saved_revisions(tenant_id, offered)
    reviewed = saved_revisions(tenant_id, offered, ChannelBookingReview)
    for revision_id in offered:
        if revision_id in imported:
            kind, key = "ack_revision", "ack:" + revision_id
        elif revision_id in reviewed:
            continue
        else:
            kind, key = "pull_bookings", "revision:" + revision_id
        queue_job(
            tenant_id, actor_id, kind, {"revisionId": revision_id}, key, retry_failed=retry_failed
        )


def bookings_pending(tenant_id, offered=None):
    """An OTA revision whose nights are still unknown may have sold any room.

    Until it is saved, stock may go down but never up. A download that failed counts
    while Channex offers the revision, or always when the feed was not read.
    """
    if any(
        stay is None
        for review in pending_reviews(tenant_id)
        for _, stay in review_stays(review.details or {})
    ):
        return True
    states = ["queued", "processing"] if offered is not None else ["queued", "processing", "failed"]
    unknown = {
        *(offered or []),
        *db.session.scalars(
            select(ChannelJob.payload["revisionId"].astext).where(
                ChannelJob.tenant_id == tenant_id,
                ChannelJob.kind == "pull_bookings",
                ChannelJob.status.in_(states),
                ChannelJob.payload["revisionId"].astext.is_not(None),
            )
        ),
    }
    return bool(
        unknown
        - saved_revisions(tenant_id, unknown)
        - saved_revisions(tenant_id, unknown, ChannelBookingReview)
    )


def stock_settling(tenant_id, since):
    """Whether Channex may still have been changing its own stock at this moment.

    Measured from when LOHA saved the update: its own time was set by another clock.
    """
    recent = since - timedelta(seconds=SETTLE_SECONDS)
    return any(
        db.session.scalar(
            select(exists().where(model.tenant_id == tenant_id, model.created_at > recent))
        )
        for model in (ChannelRevision, ChannelBookingReview)
    )


def publication_days(details):
    """Nights of a queued window that can still be sold; Channex rejects past dates."""
    today, days = business_date(g.tenant), []
    for item in publication_ranges(job_ranges(details)):
        first, end = max(today, date.fromisoformat(item["start"])), date.fromisoformat(item["end"])
        days.extend(first + timedelta(days=offset) for offset in range((end - first).days))
    return days


def wire_price(amount, currency):
    """Round to what the currency can hold, so the value read back can match."""
    unit = Decimal(1) if currency in {"VND", "JPY", "KRW"} else Decimal("0.01")
    return str(amount.quantize(unit, ROUND_HALF_UP))


def linked_plans(connection, room_type_ids):
    """Rate plans of the PMS that the OTAs sell under a Channex rate plan of their own."""
    return db.session.scalars(
        select(RoomRatePlan)
        .where(
            RoomRatePlan.tenant_id == connection.tenant_id,
            RoomRatePlan.room_type_id.in_(room_type_ids),
            RoomRatePlan.active.is_(True),
            RoomRatePlan.remote_rate_plan_id.is_not(None),
            RoomRatePlan.environment == connection.environment,
            RoomRatePlan.property_id == connection.property_id,
        )
        .order_by(RoomRatePlan.id)
    ).all()


def ari_snapshot(tenant_id, connection, client, details):
    from .mapping_workspace import adjusted_price, allocated_stock

    days = publication_days(details)
    mappings = list(
        db.session.scalars(
            select(ChannelMapping)
            .where(ChannelMapping.tenant_id == tenant_id, ChannelMapping.active.is_(True))
            .order_by(ChannelMapping.id)
        )
    )
    if not mappings or len(mappings) > 50:
        raise ProviderError("channel_mapping_required")
    # Validate property ownership and per-room manual rate currency before sending
    # amounts. A UUID by itself is not sufficient evidence of a correct mapping.
    remote_rooms = _catalog_index(client.catalog("room_types", connection.property_id))
    remote_rates = _catalog_index(client.catalog("rate_plans", connection.property_id))
    availability, restrictions, unpriced, rooms = [], [], set(), {}
    if not days:
        return Snapshot(availability, restrictions, 0, unpriced, rooms)
    wanted, first, last = set(days), days[0], days[-1]

    def sold_nights(start, end):
        start, end = max(start, first), min(end, last + timedelta(days=1))
        nights = (start + timedelta(days=offset) for offset in range((end - start).days))
        return [night for night in nights if night in wanted]

    currency = (g.tenant.settings or {}).get("currency", "VND")
    type_ids = {mapping.room_type_id for mapping in mappings}
    room_types = {
        r.id: r
        for r in db.session.scalars(
            select(RoomType).where(
                RoomType.tenant_id == tenant_id,
                RoomType.id.in_(type_ids),
            )
        )
    }
    overrides = {
        (r.room_type_id, r.date): r
        for r in db.session.scalars(
            select(DailyRate).where(
                DailyRate.tenant_id == tenant_id,
                DailyRate.room_type_id.in_(type_ids),
                DailyRate.date.between(first, last),
            )
        )
    }
    plans_by_type = defaultdict(list)
    for plan in linked_plans(connection, type_ids):
        plans_by_type[plan.room_type_id].append(plan)
    plan_overrides = {
        (r.rate_plan_id, r.date): r
        for r in db.session.scalars(
            select(DailyPlanRate).where(
                DailyPlanRate.tenant_id == tenant_id,
                DailyPlanRate.rate_plan_id.in_(
                    [plan.id for plans in plans_by_type.values() for plan in plans]
                ),
                DailyPlanRate.date.between(first, last),
            )
        )
    }
    withheld = {
        (r.room_type_id, r.date): r.withheld_rooms
        for r in db.session.scalars(
            select(RoomTypeAvailability).where(
                RoomTypeAvailability.tenant_id == tenant_id,
                RoomTypeAvailability.room_type_id.in_(type_ids),
                RoomTypeAvailability.date.between(first, last),
            )
        )
    }
    rooms_by_type = defaultdict(set)
    for room_id, type_id in db.session.execute(
        select(PhysicalRoom.id, PhysicalRoom.room_type_id).where(
            PhysicalRoom.tenant_id == tenant_id,
            PhysicalRoom.room_type_id.in_(type_ids),
            PhysicalRoom.active.is_(True),
            PhysicalRoom.condition != "maintenance",
        )
    ):
        rooms_by_type[type_id].add(room_id)
    blocked, booked = defaultdict(set), Counter()
    # OTA support previews and activates channels without access to the bookings.
    with whole_hotel(tenant_id):
        for block in db.session.scalars(
            select(RoomBlock).where(
                RoomBlock.tenant_id == tenant_id,
                RoomBlock.start_date <= last,
                RoomBlock.end_date > first,
            )
        ):
            for day in sold_nights(block.start_date, block.end_date):
                blocked[day].add(block.room_id)
        for type_id, start, end in db.session.execute(
            select(
                ReservationRoom.room_type_id,
                ReservationRoom.check_in,
                ReservationRoom.check_out,
            ).where(
                ReservationRoom.tenant_id == tenant_id,
                ReservationRoom.room_type_id.in_(type_ids),
                ReservationRoom.active.is_(True),
                ReservationRoom.check_in <= last,
                ReservationRoom.check_out > first,
            )
        ):
            booked.update((type_id, day) for day in sold_nights(start, end))
        held = rooms_held_by_reviews(tenant_id, days)
    for mapping in mappings:
        remote_room = remote_rooms.get(mapping.remote_room_type_id)
        if not remote_room or _relationship(remote_room, "property") != connection.property_id:
            raise ProviderError("channel_mapping_invalid")
        room_type = room_types[mapping.room_type_id]
        # The mapped rate plan sells at the room type's prices, unless a PMS plan is linked to it.
        sources = {mapping.remote_rate_plan_id: (room_type, overrides)}
        for plan in plans_by_type[room_type.id]:
            sources[plan.remote_rate_plan_id] = (plan, plan_overrides)
        for rate_plan_id in sources:
            remote_rate = remote_rates.get(rate_plan_id)
            if (
                not remote_rate
                or _relationship(remote_rate, "property") != connection.property_id
                or _relationship(remote_rate, "room_type") != mapping.remote_room_type_id
            ):
                raise ProviderError("channel_mapping_invalid")
            if not supported_rate_plan(remote_rate.get("attributes", {}), currency):
                raise ProviderError("channel_rate_plan_unsupported")
            rooms[rate_plan_id] = mapping.remote_room_type_id
        closed = mapping.pause_requested or not room_type.active
        for day in days:
            on_sale = False
            for rate_plan_id, (source, prices) in sources.items():
                own = prices.get((source.id, day))
                stop_sell = closed or bool(own and own.stop_sell)
                price = adjusted_price(
                    connection, rate_plan_id, own.price if own else source.base_price
                )
                rate = wire_price(price, currency)
                priced = Decimal(rate) > 0
                if not priced and not stop_sell:
                    # Without a price only this night stays closed; the others still sync.
                    stop_sell = True
                    unpriced.add(room_type.id)
                on_sale = on_sale or not stop_sell
                restrictions.append(
                    {
                        "property_id": connection.property_id,
                        "rate_plan_id": rate_plan_id,
                        "date": day.isoformat(),
                        "stop_sell": stop_sell,
                        **NO_LIMITS,
                        **({"rate": rate} if priced else {}),
                    }
                )
            capacity = len(rooms_by_type[room_type.id] - blocked[day]) if room_type.active else 0
            free = capacity - booked[room_type.id, day] - held[room_type.id, day]
            free = max(0, free - withheld.get((room_type.id, day), 0))
            availability.append(
                {
                    "property_id": connection.property_id,
                    "room_type_id": mapping.remote_room_type_id,
                    "date": day.isoformat(),
                    "availability": allocated_stock(connection, mapping.remote_room_type_id, free)
                    if on_sale
                    else 0,
                }
            )
    return Snapshot(availability, restrictions, sum(held.values()), unpriced, rooms)


def verify_cancellation(client, entity, property_id):
    """An all-properties key is not evidence that a booking belongs to this hotel."""
    from .importer import invalid, revision_identity

    try:
        requested = revision_identity(entity, property_id)
        booking = client.booking(requested["bookingId"])
        if (
            not isinstance(booking, dict)
            or booking.get("id") != requested["bookingId"]
            or booking.get("type") != "booking"
            or not isinstance(booking.get("attributes"), dict)
            or booking["attributes"].get("status") != "cancelled"
            or booking["attributes"].get("property_id", property_id) != property_id
        ):
            invalid("channel_cancellation_unverified")
        latest_id = remote_id(booking["attributes"].get("revision_id"))
        latest = revision_identity(
            entity if latest_id == requested["id"] else client.revision(latest_id), property_id
        )
        if (
            latest["id"] != latest_id
            or latest["bookingId"] != requested["bookingId"]
            or latest["status"] != "cancelled"
            or latest["insertedAt"] < requested["insertedAt"]
        ):
            invalid("channel_cancellation_unverified")
        return latest
    except ProviderError as error:
        if error.retryable:
            raise
        invalid("channel_cancellation_unverified")
    except ApiError:
        invalid("channel_cancellation_unverified")


def read_revision(client, revision_id, property_id):
    """A revision and, if it cancels, what proves this in case the hotel has no stay for it."""
    entity, proof = client.revision(revision_id), None
    raw = entity.get("attributes")
    if isinstance(raw, dict) and raw.get("status") == "cancelled":
        try:
            proof = verify_cancellation(client, entity, property_id)
        except (ApiError, ProviderError) as error:
            proof = error
    return entity, proof


def job_request(tenant_id, job, connection, client):
    """The network calls of a job, as a function that needs neither lock nor database."""
    details, property_id = dict(job.payload), connection.property_id
    if job.kind == "load_bookings":
        # Its own lock order keeps the calls under the hotel lock; only the claim is saved
        # first, so a crash after the request cannot repeat it.
        return lambda: None
    if job.kind == "setup_webhook":
        base_url = current_app.config.get("CHANNEX_WEBHOOK_BASE_URL")
        if not base_url:
            raise ProviderError("webhook_registration_unavailable")
        callback_url = base_url + "/api/channex/webhooks/" + quote(tenant_id, safe="")
        secret = load_credentials(connection)["webhookSecret"]
        return lambda: client.setup_webhook(property_id, callback_url, secret)
    if job.kind == "pause_mapping":
        mapping, tonight = paused_mapping(tenant_id, details), business_date(g.tenant)
        horizon = {
            "start": tonight.isoformat(),
            "end": (tonight + timedelta(days=HORIZON_DAYS)).isoformat(),
        }
        nights = publication_days({"ranges": [*mapping.published_ranges, horizon]})
        room_type_id, rate_plan_ids = mapping.remote_room_type_id, [mapping.remote_rate_plan_id]
        for plan in linked_plans(connection, [mapping.room_type_id]):
            if plan.remote_rate_plan_id not in rate_plan_ids:
                rate_plan_ids.append(plan.remote_rate_plan_id)
        return lambda: close_sales(
            client, property_id, room_type_id, rate_plan_ids, nights, tonight
        )
    revision_id = details.get("revisionId")
    if job.kind == "ack_revision":
        if not saved_revisions(tenant_id, [revision_id]):
            raise ProviderError("channel_commit_required")
        return lambda: client.ack(revision_id)
    if job.kind == "pull_bookings" and revision_id is None:
        return lambda: client.feed(property_id)
    if job.kind == "pull_bookings" and revision_to_import(tenant_id, details)[0]:
        return lambda: read_revision(client, revision_id, property_id)
    return None  # Nothing to ask, such as a publication queued before the last mapping paused.


def finish_job(tenant_id, job, connection, client, answer):
    """Save what the network calls brought, in one transaction with the job's result."""
    if job.kind == "load_bookings":
        from .onboarding import validate_load

        validate_load(client, connection, job.payload.get("channelId"), job.payload.get("target"))
        client.load_future_reservations(job.payload["channelId"])
        # Acceptance is not import completion; keep polling after the request.
        job.status = "succeeded"  # Reuse this slot even under queue backpressure.
        queue_job(tenant_id, job.actor_id, "pull_bookings", {})
    elif job.kind == "setup_webhook":
        connection.webhook_id = answer
    elif job.kind == "pause_mapping":
        mapping = paused_mapping(tenant_id, job.payload)
        mapping.active, mapping.pause_requested = False, False
        audit("channel.paused", "room_type", mapping.room_type_id)
    elif job.kind == "pull_bookings" and job.payload.get("revisionId"):
        return save_revision(tenant_id, job, connection, client, *(answer or (None, None)))
    elif job.kind == "pull_bookings":
        queue_offered(
            tenant_id, job.actor_id, answer, retry_failed=job.payload.get("retryFailed", False)
        )


def revision_to_import(tenant_id, details):
    """Whether the revision still has to be imported, and what is already saved of it."""
    receipt, review = (
        db.session.scalar(
            select(model).where(
                model.tenant_id == tenant_id, model.revision_id == details["revisionId"], *scope
            )
        )
        for model, scope in (
            (ChannelRevision, ()),
            (ChannelBookingReview, (ChannelBookingReview.resolved_at.is_(None),)),
        )
    )
    return receipt is None and (review is None or bool(details.get("retryReview"))), receipt, review


def save_revision(tenant_id, job, connection, client, entity, proof):
    """Import one revision; its receipt and the job that acknowledges it commit together."""
    from .importer import import_revision

    def cancellation():
        if isinstance(proof, Exception):
            raise proof
        return proof or verify_cancellation(client, entity, connection.property_id)

    revision_id = job.payload["revisionId"]
    wanted, receipt, review = revision_to_import(tenant_id, job.payload)
    if wanted:
        if not isinstance(entity, dict) or entity.get("id") != revision_id:
            raise ProviderError("provider_invalid_response")
        event = booking_event(entity)
        if queue_blocked(connection, job.kind, {"queueEvent": event}):
            job.payload = {**job.payload, "queueEvent": event}
            return DEFERRED
        receipt = import_revision(
            tenant_id,
            entity,
            connection.property_id,
            retry_review=review is not None,
            verify_cancellation=cancellation,
        )
    receipt = receipt or review
    if receipt.outcome in ACK_OUTCOMES:
        previous_jobs = db.session.scalars(
            select(ChannelJob)
            .join(
                ChannelRevision,
                (ChannelRevision.tenant_id == ChannelJob.tenant_id)
                & (ChannelRevision.revision_id == ChannelJob.payload["revisionId"].astext),
            )
            .where(
                ChannelJob.tenant_id == tenant_id,
                ChannelJob.kind == "pull_bookings",
                ChannelJob.status == "needs_review",
                ChannelRevision.booking_id == receipt.booking_id,
                ChannelRevision.outcome.in_(ACK_OUTCOMES),
            )
        ).all()
        for previous in previous_jobs:
            previous.status, previous.error_code, previous.completed_at = (
                "succeeded",
                None,
                utcnow(),
            )
        # The receipt and replacement ACK atomically reuse this import's queue slot.
        job.status = "succeeded"
        queue_job(
            tenant_id,
            job.actor_id,
            "ack_revision",
            {"revisionId": receipt.revision_id},
            "ack:" + receipt.revision_id,
        )
        for previous in previous_jobs:
            previous_revision = previous.payload["revisionId"]
            try:
                queue_job(
                    tenant_id,
                    job.actor_id,
                    "ack_revision",
                    {"revisionId": previous_revision},
                    "ack:" + previous_revision,
                )
            except ApiError as error:
                if error.code != "channel_queue_full":
                    raise
                break  # The feed recovers older ACKs from their committed receipts.
    return receipt, review is None


def schedule_poll(tenant_id, actor_id):
    """Poll once a minute on one reusable row, so empty polls do not bury real history."""
    key = f"poll:{int(utcnow().timestamp()) // 60}"
    last = db.session.scalar(
        select(ChannelJob)
        .where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.kind == "pull_bookings",
            ChannelJob.dedupe_key.startswith("poll:"),
        )
        .order_by(ChannelJob.created_at.desc(), ChannelJob.id.desc())
        .limit(1)
    )
    if last is None:
        queue_job(tenant_id, actor_id, "pull_bookings", {}, key)
    elif last.status in {"succeeded", "failed"} and last.dedupe_key != key:
        last.dedupe_key, last.actor_id, last.status, last.attempts = key, actor_id, "queued", 0
        last.created_at = last.available_at = utcnow()
        last.error_code = last.completed_at = None


def retry_failed_revisions(tenant_id, actor_id):
    """Never abandon an OTA booking: what Channex refused is tried again after a growing pause."""
    now = utcnow()
    pause = func.least(
        func.greatest(ChannelJob.completed_at - ChannelJob.created_at, timedelta(minutes=15)),
        timedelta(days=1),
    )
    for job in db.session.scalars(
        select(ChannelJob)
        .where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.status == "failed",
            ChannelJob.kind.in_(["pull_bookings", "ack_revision"]),
            ChannelJob.payload["revisionId"].astext.is_not(None),
            ChannelJob.completed_at + pause <= now,
        )
        .order_by(ChannelJob.created_at, ChannelJob.id)
        .limit(100)
    ):
        job.status, job.attempts, job.actor_id = "queued", 0, actor_id
        job.available_at, job.completed_at = now, None


def schedule_jobs(tenant_id):
    """Poll the feed every minute and reconcile the whole horizon once a day.

    Bucket keys are durable across worker restarts; tenant locking prevents two
    workers scheduling duplicate work. No provider call happens in this method.
    """
    with current_app.test_request_context("/api/_channel_schedule", method="POST"):
        try:
            set_context(tenant_id=tenant_id)
            g.tenant = lock_tenant(tenant_id)
            connection = db.session.scalar(
                select(ChannelConnection).where(
                    ChannelConnection.tenant_id == tenant_id, ChannelConnection.active.is_(True)
                )
            )
            if not connection:
                db.session.rollback()
                return
            try:
                authorize_actor(tenant_id, connection.actor_id, operation="pull_bookings")
            except ApiError as error:
                owner_id = current_owner(tenant_id)
                if error.code != "channel_actor_revoked" or owner_id is None:
                    raise
                connection.actor_id = owner_id
                authorize_actor(tenant_id, owner_id, operation="pull_bookings")
            allowed = allowed_kinds(connection)
            if "pull_bookings" in allowed:
                retry_failed_revisions(tenant_id, connection.actor_id)
                db.session.flush()
            try:
                if "pull_bookings" in allowed:
                    schedule_poll(tenant_id, connection.actor_id)
                if not entitlement(tenant_id)["blockedReason"]:
                    if "push_ari" in allowed:
                        drain_pending_ari(connection)
                        schedule_baseline(tenant_id, connection)
                    remind_to_reconcile(tenant_id, connection)
            except ApiError as error:
                if error.code != "channel_queue_full":
                    raise
            db.session.commit()
        except ApiError as error:
            # A paused subscription or hotel is already visible to its owner.
            db.session.rollback()
            if error.code not in {"subscription_inactive", "feature_disabled", "tenant_suspended"}:
                current_app.logger.warning(
                    "Channex schedule skipped tenant=%s error=%s", tenant_id, error.code
                )


def schedule_baseline(tenant_id, connection):
    if not may_publish(connection) or not db.session.scalar(
        select(ChannelMapping.id)
        .where(ChannelMapping.tenant_id == tenant_id, ChannelMapping.active.is_(True))
        .limit(1)
    ):
        return
    today = business_date(g.tenant)
    if windows := sync_windows(connection, today):
        queue_publication(tenant_id, connection.actor_id, windows, f"daily:{today}")


def remind_to_reconcile(tenant_id, connection):
    """New prices and rooms wait for the hotel, which may not have seen what changed."""
    from .exceptions import RECONCILE_TASK, open_tasks, raise_task

    since = connection.inventory_reconciled_at is None and db.session.scalar(
        select(func.min(ChannelJob.completed_at)).where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.kind == "push_ari",
            ChannelJob.payload["stockOnly"].astext == connection.inventory_revision,
        )
    )
    if (
        since
        and since < utcnow() - RECONCILE_REMINDER
        and not open_tasks(tenant_id, ChannelSyncIncident.error_type == RECONCILE_TASK)
    ):
        raise_task(tenant_id, None, connection.inventory_revision, "Channex", RECONCILE_TASK)


def known_refusal(tenant_id, job):
    """Nights that stay refused are reported once and then daily, not for every sale."""
    if job.error_code not in PARTIAL_ERRORS or (job.dedupe_key or "").startswith("daily:"):
        return False
    return job.error_code == db.session.scalar(
        select(ChannelJob.error_code)
        .where(
            ChannelJob.tenant_id == tenant_id,
            ChannelJob.kind == "push_ari",
            ChannelJob.id != job.id,
            ChannelJob.completed_at.is_not(None),
        )
        .order_by(ChannelJob.created_at.desc())
        .limit(1)
    )


def process_jobs(tenant_id, limit=10, *, schedule=False, target_job_id=None):
    from .publication import publisher_lock, recover_jobs

    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("limit must be 1..100")
    with publisher_lock(tenant_id) as acquired:
        if not acquired:
            return 0
        with current_app.test_request_context("/api/_channel_recover", method="POST"):
            recover_jobs(tenant_id)
        return _process_jobs(tenant_id, limit, schedule=schedule, target_job_id=target_job_id)


def _process_jobs(tenant_id, limit=10, *, schedule=False, target_job_id=None, retry_errors=True):
    """Return processed count; caller supplies app context only, never an actor.

    Each iteration has its own request. A job is claimed before its network calls,
    which run without the hotel lock; claims survive a crash and the next owner of
    the publisher lock recovers them. Retriable failures back off 30/60/120/240
    seconds (5 attempts); scheduled work and OTA bookings never give up. Someone who
    waits for the result (retry_errors=False) hears at once what Channex refused.
    """
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("limit must be 1..100")
    if schedule:
        schedule_jobs(tenant_id)
    count = 0
    for _ in range(limit):
        job_id, actor_id, attempts_before = None, None, None
        job_savepoint = None
        with current_app.test_request_context("/api/_channel_worker", method="POST"):
            try:
                set_context(tenant_id=tenant_id)
                g.tenant = lock_tenant(tenant_id)
                connection = db.session.scalar(
                    select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
                )
                ari_cooling = (
                    connection
                    and connection.ari_available_at
                    and connection.ari_available_at > utcnow()
                )
                ready = select(ChannelJob).where(
                    ChannelJob.tenant_id == tenant_id,
                    ChannelJob.status == "queued",
                    ChannelJob.available_at <= utcnow(),
                )
                if target_job_id is not None:
                    ready = ready.where(ChannelJob.id == target_job_id)
                if connection:
                    paused = [
                        event
                        for event, enabled in queue_policy(connection)["events"].items()
                        if not enabled
                    ]
                    ready = ready.where(
                        ChannelJob.kind.in_(allowed_kinds(connection)),
                        func.coalesce(ChannelJob.payload["queueEvent"].astext, "").not_in(paused),
                    )
                if ari_cooling:
                    ready = ready.where(ChannelJob.kind.not_in(ARI_KINDS))
                if connection and connection.inventory_reconciled_at is None:
                    held = ChannelJob.kind == "push_ari"
                    if published_before(tenant_id):
                        # Sales still lower stock; what someone asked to resend has to wait.
                        held &= ChannelJob.payload["full"].astext.is_not(None)
                    ready = ready.where(~held)
                job = db.session.scalar(
                    ready.order_by(
                        # Import what the OTAs already sold before publishing stock, and
                        # publish what changed before what someone asked to resend.
                        case(
                            (ChannelJob.kind == "ack_revision", 0),
                            (ChannelJob.kind != "push_ari", 1),
                            (ChannelJob.payload["full"].astext.is_(None), 2),
                            else_=3,
                        ),
                        # A publication that has to look again must not hold up a newer sale.
                        case(
                            (ChannelJob.kind == "push_ari", ChannelJob.available_at),
                            else_=ChannelJob.created_at,
                        ),
                        ChannelJob.id,
                    )
                    .with_for_update(skip_locked=True)
                    .limit(1)
                )
                if job is None:
                    db.session.rollback()
                    break
                job_id, actor_id, attempts_before = job.id, job.actor_id, job.attempts
                job_savepoint = db.session.begin_nested()
                authorize_job(tenant_id, job, connection)
                if not connection or not connection.active:
                    raise ProviderError("channel_inactive")
                client = ChannexClient(
                    connection.environment, load_credentials(connection)["apiKey"]
                )
                client.retry_requests = False
                posts = 1
                if job.kind == "push_ari" and db.session.scalar(
                    select(ChannelMapping.id)
                    .where(
                        ChannelMapping.tenant_id == tenant_id,
                        ChannelMapping.active.is_(True),
                    )
                    .limit(1)
                ):
                    from .publication import publish_ari

                    job_savepoint = None
                    job, connection, posts = publish_ari(tenant_id, job, connection, client)
                    result = None
                else:
                    request = job_request(tenant_id, job, connection, client)
                    job.status, job.attempts = "processing", job.attempts + 1
                    answer = None
                    if request:
                        from .publication import release, remote_identity

                        job_savepoint = None
                        if job.kind in ARI_KINDS:
                            connection.ari_available_at = utcnow() + timedelta(seconds=60)
                        lock_again = release(tenant_id, job, connection, remote_identity)
                        answer = request()
                        job, connection = lock_again()
                    try:
                        result = finish_job(tenant_id, job, connection, client, answer)
                    except ApiError as error:
                        if error.code != "channel_queue_full":
                            raise
                        # Commit imported receipts/queued revisions; resume this page after capacity frees.
                        result = DEFERRED
                deferred = result is DEFERRED
                needs_review = (
                    result is not None and not deferred and result[0].outcome == "needs_review"
                )
                job.status = (
                    "queued" if deferred else "needs_review" if needs_review else "succeeded"
                )
                job.error_code = (
                    "channel_queue_paused"
                    if deferred and queue_blocked(connection, job.kind, job.payload)
                    else "channel_queue_full"
                    if deferred
                    else result[0].error_code
                    if needs_review
                    else None
                )
                job.completed_at = None if deferred else utcnow()
                if deferred:
                    job.attempts -= 1
                    job.available_at = utcnow() + timedelta(seconds=15)
                if job.kind in ARI_KINDS:
                    # Channex accepts ten updates a minute per property on each endpoint;
                    # the configured interval is the pace of two of them.
                    connection.ari_available_at = utcnow() + timedelta(
                        seconds=current_app.config["CHANNEX_ARI_BATCH_INTERVAL_SECONDS"] / 2 * posts
                    )
                if needs_review:
                    if result[1]:
                        audit(
                            "channel.sync_error",
                            "channel_job",
                            job.id,
                            {
                                "kind": job.kind,
                                "errorCode": job.error_code,
                                "status": job.status,
                            },
                        )
                elif not deferred and not (job.dedupe_key or "").startswith("poll:"):
                    audit(
                        "channel.synced",
                        "channel_job",
                        job.id,
                        {
                            "kind": job.kind,
                            "changesCompleted": changes_arrived(tenant_id, job, connection),
                        },
                    )
                log_details = (
                    tenant_id,
                    job.id,
                    job.kind,
                    job.payload.get("revisionId", "-"),
                    job.status,
                    job.error_code or "-",
                )
                db.session.commit()
                current_app.logger.info(
                    "Channex job tenant=%s job=%s kind=%s revision=%s status=%s error=%s",
                    *log_details,
                )
                count += 1
            except Exception as error:
                expected = isinstance(error, (ApiError, ProviderError))
                if expected and job_savepoint is not None and job_savepoint.is_active:
                    # Keep the tenant lock until terminal status or retry is durable.
                    job_savepoint.rollback()
                else:
                    db.session.rollback()
                if not job_id:
                    raise
                if not expected and not isinstance(error, SQLAlchemyError):
                    # One unreadable answer must not stop this hotel's other jobs.
                    current_app.logger.exception(
                        "Channex job crashed tenant=%s job=%s", tenant_id, job_id
                    )
                set_context(tenant_id=tenant_id)
                g.tenant = lock_tenant(tenant_id)
                g.user = db.session.get(User, actor_id)
                failed = db.session.scalar(
                    select(ChannelJob)
                    .where(ChannelJob.tenant_id == tenant_id, ChannelJob.id == job_id)
                    .with_for_update()
                )
                claimed = failed is not None and failed.status == "processing"
                expected_attempts = attempts_before + 1 if claimed else attempts_before
                if (
                    not failed
                    or failed.status not in {"queued", "processing"}
                    or failed.attempts != expected_attempts
                ):
                    db.session.rollback()
                    count += 1
                    continue
                if not claimed:
                    failed.attempts += 1
                previous_error = failed.error_code
                failed.error_code = (
                    error.code
                    if expected
                    else "channel_database_conflict"
                    if isinstance(error, SQLAlchemyError)
                    else "channel_internal_error"
                )
                if isinstance(error, ProviderError):
                    failed.payload = {
                        **failed.payload,
                        "requestFailure": {
                            "type": error.failure_type,
                            "httpStatus": error.http_status,
                            "attempt": failed.attempts,
                            "timeoutSeconds": SINGLE_TIMEOUT_SECONDS,
                            "retryAfterSeconds": error.retry_after,
                        },
                    }
                settling = failed.error_code == "channel_stock_settling"
                if settling:  # nothing went wrong: look once more after Channex is done
                    failed.attempts = attempts_before
                elif failed.error_code not in WAITING_ERRORS and previous_error in WAITING_ERRORS:
                    failed.attempts = 1
                publishing, scheduled = failed.kind in ARI_KINDS, standing(failed)
                transient = (
                    error.retryable
                    if isinstance(error, ProviderError)
                    else isinstance(error, OperationalError)  # deadlock or lost connection
                )
                # Loading old bookings has no upstream idempotency contract; retries are explicit.
                retry = (
                    transient or failed.error_code not in BLOCKED_ERRORS | PARTIAL_ERRORS
                    if scheduled
                    else transient
                    and failed.kind != "load_bookings"
                    and attempts_left(failed)
                    and (retry_errors or failed.error_code in TRANSPORT_ERRORS | WAITING_ERRORS)
                )
                # An outage is cheap to probe: be back within a minute once it ends.
                probing = scheduled and (
                    not publishing or failed.error_code == "provider_unavailable"
                )
                pause = (
                    timedelta(seconds=SETTLE_PAUSE)
                    if settling
                    else backoff(failed.attempts, OUTAGE_BACKOFF if probing else MAX_BACKOFF)
                )
                limited = isinstance(error, ProviderError) and error.http_status == 429
                asked = timedelta(seconds=getattr(error, "retry_after", None) or 0)
                failed.status = "queued" if retry else "failed"
                failed.available_at = utcnow() + (max(pause, asked) if retry else timedelta(0))
                failed.completed_at = None if retry else utcnow()
                connection = db.session.scalar(
                    select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
                )
                if publishing:
                    if connection:
                        # The pace of a finished publication; a rate limit needs its full minute.
                        interval = current_app.config["CHANNEX_ARI_BATCH_INTERVAL_SECONDS"]
                        delay = max(interval, 60 if limited else 15)
                        connection.ari_available_at = max(
                            utcnow() if claimed else connection.ari_available_at or utcnow(),
                            utcnow() + max(timedelta(seconds=delay), asked),
                        )
                        if failed.kind == "push_ari" and failed.error_code in BLOCKED_ERRORS:
                            remember_nights(
                                connection,
                                [
                                    (date.fromisoformat(r["start"]), date.fromisoformat(r["end"]))
                                    for r in job_ranges(failed.payload)
                                ],
                            )
                # The owner must hear about stale stock early: at once when someone has to act.
                delayed = (
                    retry
                    and not settling
                    and (
                        failed.attempts == ALERT_ATTEMPT
                        if transient
                        else failed.error_code != previous_error
                    )
                )
                if delayed or not (retry or known_refusal(tenant_id, failed)):
                    audit(
                        "channel.sync_error",
                        "channel_job",
                        failed.id,
                        {
                            "kind": failed.kind,
                            "errorCode": failed.error_code,
                            "status": "delayed" if delayed else failed.status,
                        },
                    )
                if (
                    connection
                    and failed.error_code not in WAITING_ERRORS
                    and halt(connection, failed.kind, failed.error_code)
                ):
                    audit(
                        "channel.queue_halted",
                        "channel_connection",
                        connection.id,
                        {"kind": failed.kind, "errorCode": failed.error_code},
                    )
                log_details = (
                    tenant_id,
                    failed.id,
                    failed.kind,
                    failed.payload.get("revisionId", "-"),
                    failed.status,
                    failed.error_code,
                    error.http_status or "-" if isinstance(error, ProviderError) else "-",
                    error.failure_type or "-" if isinstance(error, ProviderError) else "-",
                )
                db.session.commit()
                current_app.logger.warning(
                    "Channex job tenant=%s job=%s kind=%s revision=%s status=%s error=%s "
                    "http_status=%s cause=%s",
                    *log_details,
                )
                count += 1
                if limited:
                    break  # Every other request would only extend the limit.
    return count
