"""Serialize publishers while releasing the hotel mutation lock during ARI I/O.

Only differences are sent. Channex already holds the previous state, so stock is
lowered first, prices are stored and read back, and stock rises last; a night that
did not change is never closed or resent.
"""

from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from time import sleep

from flask import current_app, g
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError

from ..extensions import db
from ..pricing.engine import business_date
from ..security import ApiError, set_context
from ..subscriptions import lock_tenant
from .ari_receipts import public_tasks
from .client import DATE_FIELDS, NO_LIMITS, ProviderError
from .models import ChannelConnection, ChannelJob, ChannelMapping
from .queue_policy import blocked

READ_DAYS = 90  # keeps every read below the client's response limit
CONFIRM_PAUSES = (0.5, 1, 2, 4)  # Channex queues accepted updates before storing them
CALENDAR_NIGHTS = 100  # the shortest calendar a Channex property can have


@contextmanager
def publisher_lock(tenant_id):
    # A dedicated connection owns this session lock across business commits.
    key = int.from_bytes(sha256(("loha-channel:" + tenant_id).encode()).digest()[:8], signed=True)
    with db.engine.connect() as owner:
        acquired = owner.scalar(text("SELECT pg_try_advisory_lock(:key)"), {"key": key})
        try:
            yield acquired
        finally:
            if acquired:
                try:
                    released = owner.scalar(text("SELECT pg_advisory_unlock(:key)"), {"key": key})
                    if not released:
                        owner.invalidate()
                        current_app.logger.warning("channel_publisher_lock_lost")
                except SQLAlchemyError:
                    owner.invalidate()
                    current_app.logger.warning("channel_publisher_unlock_unavailable")


def recover_jobs(tenant_id):
    """Owning the publisher lock proves any committed processing claim is abandoned."""
    from .service import ARI_KINDS, WAITING_ERRORS, attempts_left, backoff, utcnow

    set_context(tenant_id=tenant_id)
    lock_tenant(tenant_id)
    stranded = list(
        db.session.scalars(
            select(ChannelJob).where(
                ChannelJob.tenant_id == tenant_id, ChannelJob.status == "processing"
            )
        )
    )
    for job in stranded:
        if job.error_code in WAITING_ERRORS:
            job.attempts = 1
        # The request to resend old bookings may have reached the OTA; only a person repeats it.
        again = job.kind != "load_bookings" and attempts_left(job)
        job.error_code = (
            "channel_load_interrupted"
            if job.kind == "load_bookings"
            else "channel_publish_interrupted"
            if job.kind in ARI_KINDS
            else "channel_job_interrupted"
        )
        job.status = "queued" if again else "failed"
        job.completed_at = None if again else utcnow()
        if job.attempts > 1:  # one restart is normal; a job that stops every worker must wait
            job.available_at = utcnow() + backoff(job.attempts - 1)
    if stranded:
        db.session.commit()
    else:
        db.session.rollback()


def remote_identity(connection):
    return (
        connection.environment,
        connection.property_id,
        connection.credential_ref,
        connection.secrets_ciphertext,
    )


def target_identity(connection):
    return (
        *remote_identity(connection),
        connection.actor_id,
        connection.verified_at,
        connection.inventory_revision,
        connection.inventory_reconciled_at,
    )


def release(tenant_id, job, connection, identity=target_identity):
    """Commit a claimed job so the hotel can keep working during network calls.

    Returns the way back: it locks the hotel again and gives the job and connection,
    which must still be the ones the network calls were made for.
    """
    from .service import authorize_actor

    job_id, actor_id, kind, attempt = job.id, job.actor_id, job.kind, job.attempts
    expected = identity(connection)
    db.session.commit()

    def lock_again():
        set_context(tenant_id=tenant_id)
        g.tenant = lock_tenant(tenant_id)
        authorize_actor(tenant_id, actor_id, operation=kind)
        current = db.session.scalar(
            select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
        )
        if not current or not current.active or identity(current) != expected:
            raise ProviderError("channel_configuration_changed", retryable=True)
        claimed = db.session.get(ChannelJob, job_id)
        if claimed.status != "processing" or claimed.attempts != attempt:
            raise ProviderError("channel_job_changed")
        if kind == "push_ari":
            require_running(current)
        return claimed, current

    return lock_again


def require_running(connection):
    """An administrator who pauses the queue also stops the publication that is under way."""
    if blocked(connection, "push_ari"):
        raise ProviderError("channel_queue_paused", retryable=True)


def with_tasks(job, stage, tasks):
    """The job's details with the receipts of what Channex accepted in this attempt."""
    saved = public_tasks(job.payload)
    rows = [{"taskId": task, "stage": stage, "attempt": job.attempts} for task in tasks]
    return {
        **job.payload,
        "providerTasks": [*saved, *(row for row in rows if row not in saved)][-1000:],
    }


def between_posts(tenant_id, job_id, stage=None, tasks=()):
    """Without the hotel lock: save the receipts so far, and stop if the queue was paused."""
    set_context(tenant_id=tenant_id)
    if tasks:
        job = db.session.get(ChannelJob, job_id)
        job.payload = with_tasks(job, stage, tasks)
        db.session.commit()
        set_context(tenant_id=tenant_id)
    connection = db.session.scalar(
        select(ChannelConnection).where(ChannelConnection.tenant_id == tenant_id)
    )
    try:
        if connection:
            require_running(connection)
    finally:
        db.session.rollback()


class CachedCatalog:
    def __init__(self, values):
        self.values = values

    def catalog(self, resource, property_id):
        return self.values[resource]


def date_ranges(rows, key):
    """Join equal consecutive nights; both ends of a Channex range are included."""
    ranges = []
    for row in sorted(rows, key=lambda row: (row[key], row["date"])):
        values = {name: value for name, value in row.items() if name != "date"}
        day = date.fromisoformat(row["date"])
        if ranges and ranges[-1][0] == values and ranges[-1][2] + timedelta(days=1) == day:
            ranges[-1][2] = day
        else:
            ranges.append([values, day, day])
    return [
        {**values, "date_from": first.isoformat(), "date_to": last.isoformat()}
        for values, first, last in ranges
    ]


def read_nights(read, property_id, rows):
    """{Channex id: {night: value}} for the nights in rows, read in bounded windows."""
    stored, days = defaultdict(dict), sorted({row["date"] for row in rows})
    while days:
        limit = (date.fromisoformat(days[0]) + timedelta(days=READ_DAYS)).isoformat()
        window = [day for day in days if day < limit]
        for identifier, nights in read(property_id, window[0], window[-1]).items():
            if isinstance(nights, dict):
                stored[identifier].update(nights)
        days = days[len(window) :]
    return stored


def on_calendar(stored, key, rows, tonight):
    """Drop the nights Channex does not keep; it lists all others, even without data.

    A property keeps 100 to 730 nights and starts a new date at 02:00 local time, so the
    last night of our horizon is missing after midnight and nothing can be sold for it.
    https://docs.channex.io/api-v.1-documentation/hotels-collection
    """
    far = (tonight + timedelta(days=CALENDAR_NIGHTS)).isoformat()
    return [
        row
        for row in rows
        if row["date"] in stored[row[key]] or tonight.isoformat() < row["date"] < far
    ]


def stored_stock(stored, row):
    count = stored[row["room_type_id"]].get(row["date"])
    return count if type(count) is int else None


def same_stock(stored, row):
    return stored_stock(stored, row) == row["availability"]


def excess_stock(stored, rows):
    """The nights on which Channex sells more rooms than the hotel has."""
    return [
        row
        for row in rows
        if (count := stored_stock(stored, row)) is not None and count > row["availability"]
    ]


def lowered_stock(stored, row):
    """Channex may count the same sale itself; the next publication corrects the difference."""
    count = stored_stock(stored, row)
    return count is not None and count <= row["availability"]


def same_rate(stored, row):
    night = stored[row["rate_plan_id"]].get(row["date"])
    if not isinstance(night, dict):
        return False
    # A night without stock always reports stop_sell=true, whatever was sent.
    if night.get("stop_sell_manual", night.get("stop_sell")) is not row["stop_sell"]:
        return False
    # A limit that was never set may be reported as empty or zero.
    if any((night.get(limit) or none) != row[limit] for limit, none in NO_LIMITS.items()):
        return False
    if "rate" not in row:
        return True
    try:
        rate = night.get("rate")
        return not isinstance(rate, bool) and Decimal(str(rate)) == Decimal(row["rate"])
    except InvalidOperation:
        return False


def confirm(read, property_id, rows, same, error_code, refused):
    """Wait until Channex stored the rows; return the nights it refused to change."""
    for pause in (*CONFIRM_PAUSES, None):
        stored = read_nights(read, property_id, rows)
        missing = [row for row in rows if not same(stored, row)]
        if not missing:
            return []
        if pause is not None:
            sleep(pause)
    if not refused - DATE_FIELDS:  # a date is only refused while the calendar moves on
        raise ProviderError(error_code, retryable=True)
    return missing


def read_catalogs(client, property_id):
    return CachedCatalog(
        {
            resource: client.catalog(resource, property_id)
            for resource in ("room_types", "rate_plans")
        }
    )


def published_nights(tenant_id):
    """(Channex room type, night) of everything the hotel put on sale before."""
    from .service import publication_days

    return {
        (mapping.remote_room_type_id, night.isoformat())
        for mapping in db.session.scalars(
            select(ChannelMapping).where(
                ChannelMapping.tenant_id == tenant_id, ChannelMapping.active.is_(True)
            )
        )
        if mapping.published_ranges
        for night in publication_days({"ranges": mapping.published_ranges})
    }


def lower_stock(tenant_id, job, connection, client):
    """Take sold or closed rooms off the OTAs while the hotel has to reconcile its bookings.

    New prices and additional rooms wait: the confirmation publishes the whole horizon. A
    room type that was never published keeps what Channex holds for it.
    """
    from .service import ari_snapshot, publication_days, stock_settling, utcnow

    job_id, property_id, details = job.id, connection.property_id, dict(job.payload)
    if not publication_days(details):
        return job, connection, 0
    if job.error_code != "channel_stock_settling" and stock_settling(tenant_id, utcnow()):
        # Channex may still count this OTA sale itself; a night that was lowered twice could
        # not be raised again before the confirmation.
        raise ProviderError("channel_stock_settling", retryable=True)
    job.status, job.attempts = "processing", job.attempts + 1
    connection.ari_available_at = utcnow() + timedelta(seconds=60)
    lock_again = release(tenant_id, job, connection)
    catalogs = read_catalogs(client, property_id)
    job, connection = lock_again()
    on_sale = published_nights(tenant_id)
    rows = [
        row
        for row in ari_snapshot(tenant_id, connection, catalogs, details).availability
        if (row["room_type_id"], row["date"]) in on_sale
    ]
    db.session.commit()
    lower, unsent = excess_stock(read_nights(client.availability, property_id, rows), rows), []
    if lower:
        between_posts(tenant_id, job_id)
        refused, tasks = client.push_availability(date_ranges(lower, "room_type_id"))
        between_posts(tenant_id, job_id, "close_inventory", tasks)
        unsent = confirm(
            client.availability,
            property_id,
            lower,
            lowered_stock,
            "channel_inventory_unverified",
            refused,
        )
    job, connection = lock_again()
    if unsent:
        raise ProviderError(
            "channel_stock_rejected", retryable=job.error_code != "channel_stock_rejected"
        )
    job.payload = {**job.payload, "stockOnly": connection.inventory_revision}
    return job, connection, int(bool(lower))


def publish_ari(tenant_id, job, connection, client):
    """Return the locked job and connection plus the posts used on the busiest endpoint."""
    from .room_counts import mapped_counts, sync_counts
    from .service import (
        WAITING_ERRORS,
        ari_snapshot,
        bookings_pending,
        publication_days,
        queue_offered,
        record_publication,
        stock_settling,
        utcnow,
    )

    if connection.inventory_reconciled_at is None:
        return lower_stock(tenant_id, job, connection, client)
    job_id, actor_id = job.id, job.actor_id
    property_id, details = connection.property_id, dict(job.payload)
    if not publication_days(details):
        return job, connection, 0  # Queued before midnight for a night that has passed.
    # A manual request, or a retry after an uncertain result, sends every night again.
    uncertain = job.attempts > 0 and job.error_code not in WAITING_ERRORS
    resend = bool(details.get("full")) or uncertain
    job.status, job.attempts = "processing", job.attempts + 1
    # Reserve pacing before releasing the lock, including process/DB failures.
    connection.ari_available_at = utcnow() + timedelta(seconds=60)
    lock_again = release(tenant_id, job, connection)
    catalogs = read_catalogs(client, property_id)
    job, connection = lock_again()
    planned = ari_snapshot(tenant_id, connection, catalogs, details)
    counts = mapped_counts(tenant_id)
    tonight = business_date(g.tenant)
    record_publication(tenant_id, details)
    connection.ari_available_at = utcnow() + timedelta(seconds=60)
    db.session.commit()

    posts, sent, refused_stock, old_prices = Counter(), {}, set(), set()

    def push_stock(rows):
        refused, tasks = client.push_availability(date_ranges(rows, "room_type_id"))
        refused_stock.update(refused)
        posts["availability"] += 1
        sent.update({(row["room_type_id"], row["date"]): row for row in rows})
        return tasks

    began = utcnow()
    stock = read_nights(client.availability, property_id, planned.availability)
    rates = read_nights(client.restrictions, property_id, planned.restrictions)
    between_posts(tenant_id, job_id)
    if lower := excess_stock(stock, planned.availability):
        between_posts(tenant_id, job_id, "close_inventory", push_stock(lower))
    changed = [
        row
        for row in on_calendar(rates, "rate_plan_id", planned.restrictions, tonight)
        if resend or not same_rate(rates, row)
    ]
    if changed:
        refused, tasks = client.push_restrictions(date_ranges(changed, "rate_plan_id"))
        posts["restrictions"] += 1
        between_posts(tenant_id, job_id, "rates", tasks)
        # Never raise stock on a night whose price or stop-sell is not stored yet.
        old_prices = {
            (row["rate_plan_id"], row["date"])
            for row in confirm(
                client.restrictions,
                property_id,
                changed,
                same_rate,
                "channel_rate_unverified",
                refused,
            )
        }
    try:
        # Before stock rises, Channex has to know how many rooms of this type there are.
        sync_counts(client, catalogs.values["room_types"], counts)
        miscounted = False
    except ProviderError as error:
        if error.retryable:
            raise
        miscounted = True  # The room count is only information; it must not stop the sale.
    # Channex lowers its own stock for an OTA sale; without knowing every sale, raising it
    # again would sell the same room twice.
    try:
        offered = client.feed(property_id)
    except ProviderError:
        offered = None

    job, connection = lock_again()
    current = ari_snapshot(tenant_id, connection, catalogs, details)
    if current.restrictions != planned.restrictions:
        raise ProviderError("channel_snapshot_changed", retryable=True)
    for (room_type_id, day), row in sent.items():
        stock[room_type_id][day] = row["availability"]
    remaining = [
        row
        for row in on_calendar(stock, "room_type_id", current.availability, tonight)
        if resend or not same_stock(stock, row)
    ]
    if offered:
        try:
            queue_offered(tenant_id, actor_id, offered)
        except ApiError as error:
            if error.code != "channel_queue_full":
                raise
    # Right after an OTA booking, Channex would add its own change to what is sent now.
    settling = stock_settling(tenant_id, began)
    pending = settling or offered is None or bookings_pending(tenant_id, offered)
    frozen = {(current.rooms[rate_plan_id], day) for rate_plan_id, day in old_prices}

    def withhold(row):
        count = stored_stock(stock, row)
        if count is None or count < row["availability"]:
            return pending or (row["room_type_id"], row["date"]) in frozen
        # An unknown sale may have lowered this night since it was read.
        return pending and count == row["availability"]

    withheld = {(row["room_type_id"], row["date"]) for row in remaining if withhold(row)}
    remaining = [row for row in remaining if (row["room_type_id"], row["date"]) not in withheld]
    if remaining:
        # Keep the mutation lock for the final update so a booking cannot overtake it.
        job.payload = with_tasks(job, "open_inventory", push_stock(remaining))
    db.session.commit()
    # The next publication compares with what it reads; leave nothing in flight.
    unsent = sent and confirm(
        client.availability,
        property_id,
        list(sent.values()),
        lowered_stock if settling else same_stock,
        "channel_inventory_unverified",
        refused_stock,
    )
    if settling:
        raise ProviderError("channel_stock_settling", retryable=True)
    job, connection = lock_again()
    if pending and withheld:
        raise ProviderError("channel_bookings_pending", retryable=True)
    if unsent or old_prices:
        # Nights that were only stored too slowly get through the second time.
        refusal = "channel_stock_rejected" if unsent else "channel_rate_rejected"
        raise ProviderError(refusal, retryable=job.error_code != refusal)
    if current.unpriced:
        raise ProviderError("channel_rate_invalid")
    if miscounted:
        raise ProviderError("channel_room_count_rejected")
    from .workflow import accepted_ari

    # Only a complete publication gets a receipt. The published nights are recorded before
    # the first request and cannot prove that Channex accepted anything.
    job.payload = {**job.payload, "acceptedAri": accepted_ari(connection, current)}
    return job, connection, max(posts.values(), default=0)
