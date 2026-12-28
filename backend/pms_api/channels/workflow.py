"""Booking.com cutover gates; remote readiness alone is insufficient.

Provider contracts: channel-api, channel-api-examples/booking.com and ARI.
Checkpoints contain identifiers and receipts only, never provider settings/PII.
"""

import hashlib
import json
from datetime import date, timedelta

from flask import current_app, g
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ..core_models import Tenant, uid, utcnow
from ..extensions import db
from ..pricing.engine import business_date
from ..security import ApiError, audit, set_context
from ..subscriptions import lock_tenant
from .ari_window import DEFAULT_DAYS, MAX_DAYS, property_days, selected_window
from .client import ProviderError
from .models import ChannelConnection, ChannelJob, ChannelMapping

WORKFLOW_ACTIONS = {"confirm_property", "prepare_property", "seed_ari", "signoff"}


def is_booking(entity):
    return entity["attributes"]["channel"].lower() == "bookingcom"


def ari_digest(availability, restrictions):
    return hashlib.sha256(
        json.dumps([availability, restrictions], sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def accepted_ari(connection, snapshot):
    """What proves that Channex holds exactly these prices and this stock."""
    return {
        "digest": ari_digest(snapshot.availability, snapshot.restrictions),
        "environment": connection.environment,
        "propertyId": connection.property_id,
        "revision": connection.inventory_revision,
    }


def seed_window(first, last):
    """The queued details of one part of a chosen range; it is sent whole and never widened."""
    return {"start": first.isoformat(), "end": last.isoformat(), "full": True}


def linked_connection(environment, property_id):
    return db.session.scalar(
        select(ChannelConnection).where(
            ChannelConnection.environment == environment,
            ChannelConnection.property_id == property_id,
        )
    )


def checkpoint(connection, entity):
    value = (connection.onboarding_state or {}).get(entity["id"], {})
    if (value.get("environment"), value.get("propertyId")) != (
        connection.environment,
        connection.property_id,
    ):
        return {}
    return value


def save_checkpoint(connection, entity, changes):
    value = {
        **checkpoint(connection, entity),
        **changes,
        "environment": connection.environment,
        "propertyId": connection.property_id,
    }
    connection.onboarding_state = {**(connection.onboarding_state or {}), entity["id"]: value}
    return value


def mapping_coverage(client, prop, entity):
    from ..admin.channex_channels import probe_json, rate_options

    attrs = entity["attributes"]
    remote = probe_json(
        "mapping_details",
        client._request(
            "POST",
            "/channels/mapping_details",
            {"channel": attrs["channel"], "settings": attrs["settings"]},
        ),
    )
    options = {row["id"]: row for row in rate_options(client, prop)}
    pairs = {}
    for room in remote["rooms"]:
        for rate in room["rates"]:
            key = (room["id"], rate["id"])
            if key in pairs:
                raise ProviderError("provider_invalid_response")
            pairs[key] = rate
    seen, rooms, primary, mapped = set(), {}, {}, set()
    invalid = []
    for row in attrs["rate_plans"]:
        settings = row["settings"]
        pair = (str(settings.get("room_type_code", "")), str(settings.get("rate_plan_code", "")))
        rate, local = pairs.get(pair), options.get(row["rate_plan_id"])
        occupancy = settings.get("occupancy")
        key = (*pair, occupancy)
        if (
            rate is None
            or local is None
            or type(occupancy) is not int
            or key in seen
            or rate["readonly"]
            or (rate["occupancies"] and occupancy not in rate["occupancies"])
            or (rate["pricingType"] and settings.get("pricing_type") != rate["pricingType"])
            or local["occupancy"] != occupancy
            or settings.get("readonly", False) is not False
            or (pair[0] in rooms and rooms[pair[0]] != local["roomTypeId"])
        ):
            invalid.append({"roomId": pair[0], "rateId": pair[1]})
        else:
            rooms[pair[0]] = local["roomTypeId"]
            mapped.add(pair)
        seen.add(key)
        if settings.get("primary_occ") is True:
            primary[pair] = primary.get(pair, 0) + 1
    missing = [
        {"roomId": room, "rateId": rate} for room, rate in pairs if (room, rate) not in mapped
    ]
    for pair in mapped:
        if primary.get(pair, 0) != 1:
            invalid.append({"roomId": pair[0], "rateId": pair[1]})
    return {
        "complete": bool(pairs) and not missing and not invalid,
        "missing": missing,
        "invalid": invalid,
        "total": len(pairs),
    }


def catalogs(client, property_id):
    from .publication import CachedCatalog

    return CachedCatalog(
        {key: client.catalog(key, property_id) for key in ("room_types", "rate_plans")}
    )


def seed_status(connection, entity, client, tenant, prop=None):
    from .service import ari_snapshot

    state = checkpoint(connection, entity)
    today = business_date(tenant)
    days = property_days(prop or client.property(connection.property_id)) or MAX_DAYS
    first, end = today, today + timedelta(days=min(DEFAULT_DAYS, days))
    if state.get("seedStart") and state.get("seedEnd"):
        try:
            first, end = selected_window(state["seedStart"], state["seedEnd"], today, days)
        except ApiError:
            pass
    result = {
        "accepted": 0,
        "total": ((end - first).days + 30) // 31,
        "complete": False,
        "start": first.isoformat(),
        "end": end.isoformat(),
        "failed": 0,
    }
    jobs = state.get("seedJobs", [])
    if (
        state.get("seedStart") != result["start"]
        or state.get("seedEnd") != result["end"]
        or not jobs
    ):
        return result
    cache = catalogs(client, connection.property_id)
    rows = {
        row.id: row
        for row in db.session.scalars(
            select(ChannelJob).where(
                ChannelJob.tenant_id == connection.tenant_id, ChannelJob.id.in_(jobs)
            )
        )
    }
    cursor = first
    for identifier in jobs:
        row = rows.get(identifier)
        if row is None or row.kind != "push_ari" or row.payload.get("start") != cursor.isoformat():
            return result
        last = min(end, cursor + timedelta(days=31))
        if row.payload.get("end") != last.isoformat():
            return result
        receipt = row.payload.get("acceptedAri", {})
        if row.status == "failed":
            result["failed"] += 1
        if (
            row.status == "succeeded"
            and receipt.get("revision") == connection.inventory_revision
            and receipt
            == accepted_ari(
                connection, ari_snapshot(connection.tenant_id, connection, cache, row.payload)
            )
        ):
            result["accepted"] += 1
        cursor = last
    result["total"] = len(jobs)
    result["complete"] = cursor == end and result["accepted"] == len(jobs)
    return result


def workflow_readiness(environment, client, prop, entity, provider):
    from ..admin.channex_channels import probe_json, revision
    from .onboarding import onboarding_json
    from .service import bookings_pending

    connection = linked_connection(environment, prop["id"])
    if connection is None:
        return {
            "ready": False,
            "issues": ["Liên kết khách sạn PMS trước khi kích hoạt Booking.com."],
            "workflow": {"state": "DRAFT", "canSeed": False},
        }
    tenant = db.session.get(Tenant, connection.tenant_id)
    state = checkpoint(connection, entity)
    issues = list(provider["issues"])
    if (
        environment == "production"
        and current_app.config.get("CHANNEX_PRODUCTION_CERTIFIED") is not True
    ):
        issues.append("Chưa ghi nhận Channex phê duyệt certification cho môi trường production.")
    attrs = entity["attributes"]
    identity = probe_json(
        "test_connection",
        client._request(
            "POST",
            "/channels/test_connection",
            {"channel": attrs["channel"], "settings": attrs["settings"]},
        ),
    )
    currency = probe_json(
        "connection_details",
        client._request(
            "POST",
            "/channels/connection_details",
            {"channel": attrs["channel"], "settings": attrs["settings"]},
        ),
    )
    local_settings = tenant.settings or {}
    property_ready = (
        prop["attributes"].get("currency") == local_settings.get("currency", "VND")
        and prop["attributes"].get("timezone") == local_settings.get("timezone", "Asia/Ho_Chi_Minh")
        and property_days(prop) is not None
        and currency.get("currency") == prop["attributes"].get("currency")
    )
    if not property_ready:
        issues.append(
            "Kiểm tra tiền tệ, múi giờ và cửa sổ lưu tồn phòng hợp lệ (100–730 ngày) trên Channex."
        )
    if not identity["success"]:
        issues.append("Hotel ID chưa hợp lệ hoặc chưa được cấp quyền Channex trên Extranet.")
    confirmed = (
        connection.booking_hotel_id == str(attrs["settings"].get("hotel_id", "")).strip()
        if attrs["is_active"]
        else state.get("confirmedRevision") == revision(client, entity)
    )
    if not confirmed:
        issues.append("Xác nhận đúng Hotel ID và đã cấp quyền Channex trên Booking.com Extranet.")
    coverage = mapping_coverage(client, prop, entity)
    if not coverage["complete"]:
        issues.append(
            "Ghép đủ phòng/gói giá OTA; sản phẩm chưa ghép vẫn có thể mở bán trên Extranet."
        )
    outbound = set(
        db.session.scalars(
            select(ChannelMapping.remote_rate_plan_id).where(
                ChannelMapping.tenant_id == connection.tenant_id,
                ChannelMapping.active.is_(True),
                ChannelMapping.pause_requested.is_(False),
            )
        )
    )
    if not attrs["rate_plans"] or any(
        row["rate_plan_id"] not in outbound for row in attrs["rate_plans"]
    ):
        issues.append(
            "Mỗi gói giá đã ghép OTA phải có nguồn ARI từ PMS; gói chỉ nhận booking chưa đủ."
        )
    recent_poll = db.session.scalar(
        select(ChannelJob.id)
        .where(
            ChannelJob.tenant_id == connection.tenant_id,
            ChannelJob.kind == "pull_bookings",
            ChannelJob.status == "succeeded",
            ChannelJob.payload["revisionId"].astext.is_(None),
            ChannelJob.completed_at >= utcnow() - timedelta(minutes=5),
        )
        .limit(1)
    )
    intake_ready = bool(connection.active and recent_poll)
    if not intake_ready:
        issues.append(
            "Bật nhận booking và kiểm tra feed thành công trong 5 phút gần nhất. Webhook giúp nhận thông báo nhanh hơn và có thể thiết lập riêng."
        )
    booking_state = onboarding_json(connection)
    if (
        connection.inventory_reconciled_at is None
        or booking_state["pendingBookings"]
        or booking_state["reviewCount"]
        or bookings_pending(connection.tenant_id)
    ):
        issues.append(
            "Nhập booking có sẵn từ PMS cũ/Extranet và xác nhận đối chiếu tồn phòng trước khi gửi ARI."
        )
    seed_issues = list(issues)
    # Recompute against current PMS state; a successful old job is insufficient.
    previous_tenant = getattr(g, "tenant", None)
    g.tenant = tenant
    try:
        seed = seed_status(connection, entity, client, tenant, prop)
    except ProviderError, ApiError:
        seed = {"accepted": 0, "total": 0, "complete": False, "failed": 0}
        issues.append("Dữ liệu giá/tồn phòng hiện tại không hợp lệ; kiểm tra ARI preview.")
    finally:
        g.tenant = previous_tenant
    if not seed["complete"]:
        issues.append(
            "Cần Channex chấp nhận ARI cho khoảng ngày đã chọn, khớp dữ liệu PMS hiện tại."
        )
    active = attrs["is_active"]
    load = (
        db.session.get(ChannelJob, state.get("importJobId")) if state.get("importJobId") else None
    )
    if active:
        phase = (
            "LIVE"
            if state.get("signedOffAt") and connection.inventory_reconciled_at
            else ("RECONCILING" if load and load.status == "succeeded" else "ACTIVE_IMPORT_PENDING")
        )
    else:
        phase = (
            "READY_TO_ACTIVATE"
            if not issues
            else (
                "ACTION_REQUIRED"
                if seed.get("failed")
                else "INVENTORY_READY"
                if not seed_issues
                else "PROPERTY_READY"
            )
        )
        if state.get("phase") == "ACTIVATING":
            phase = "ACTION_REQUIRED"
            issues.append(
                "Kết quả kích hoạt chưa xác định. Kiểm tra Dashboard trước khi chuẩn bị lại ARI."
            )
    return {
        "ready": not issues and not active,
        "issues": list(dict.fromkeys(issues)),
        "workflow": {
            "state": phase,
            "channelActive": active,
            "coverage": coverage,
            "seed": seed,
            "canSeed": not seed_issues,
            "propertyConfirmed": confirmed,
            "canSignoff": active
            and phase == "RECONCILING"
            and not issues
            and bool(state.get("postActivationSeed")),
            "hotelId": str(attrs["settings"].get("hotel_id", "")),
            "environment": environment,
            "propertyId": prop["id"],
            "today": business_date(tenant).isoformat(),
            "stateLength": property_days(prop),
            "maxEnd": (
                business_date(tenant) + timedelta(days=property_days(prop) or MAX_DAYS)
            ).isoformat(),
            "deliveryStatus": "human_verified" if phase == "LIVE" else "not_verified",
            "signedOffAt": state.get("signedOffAt"),
            "signedOffBy": state.get("signedOffBy"),
            "importJobId": load.id if load else None,
            "importStatus": load.status if load else None,
        },
    }


def workflow_action(environment, client, prop, entity, action, provider, data=None):
    from ..admin.channex_channels import probe_json, revision
    from .service import ari_snapshot, queue_job

    connection = linked_connection(environment, prop["id"])
    if connection is None:
        raise ApiError(409, "channel_unconfigured", "Liên kết khách sạn PMS trước khi tiếp tục.")
    g.tenant = db.session.get(Tenant, connection.tenant_id)
    data = data or {}
    if action == "prepare_property":
        if entity["attributes"]["is_active"]:
            raise ApiError(409, "channel_active_edit", "Chỉ chuẩn bị khách sạn khi kênh đang tắt.")
        days = data.get("stateLength")
        if type(days) is not int or not 100 <= days <= MAX_DAYS:
            raise ApiError(
                422,
                "channel_state_length_invalid",
                "Cửa sổ lưu tồn phòng phải từ 100 đến 730 ngày; đây không phải số ngày bắt buộc gửi giá.",
            )
        client._request(
            "PUT",
            f"/properties/{prop['id']}",
            {"property": {"settings": {"state_length": days}}},
        )
        prop = client.property(prop["id"])
        audit("channel.horizon_prepared", "channel_connection", connection.id, {"days": days})
    elif action == "confirm_property":
        attrs = entity["attributes"]
        hotel_id = str(attrs["settings"].get("hotel_id", "")).strip()
        verified = probe_json(
            "test_connection",
            client._request(
                "POST",
                "/channels/test_connection",
                {"channel": attrs["channel"], "settings": attrs["settings"]},
            ),
        )
        if not hotel_id or len(hotel_id) > 120 or not verified["success"]:
            raise ApiError(
                422,
                "channel_hotel_unverified",
                "Hotel ID chưa hợp lệ hoặc chưa được cấp quyền trên Extranet.",
            )
        try:
            # A database constraint, including rows hidden by RLS, prevents a
            # second hotel from claiming the same Booking.com identity.
            with db.session.begin_nested():
                connection.booking_hotel_id = hotel_id
                db.session.flush()
        except IntegrityError:
            raise ApiError(
                409,
                "channel_hotel_already_linked",
                "Hotel ID đã được liên kết trong môi trường này.",
            ) from None
        save_checkpoint(
            connection,
            entity,
            {
                "confirmedRevision": revision(client, entity),
                "confirmedBy": g.user.id,
                "confirmedAt": utcnow().isoformat(),
            },
        )
        audit(
            "channel.property_confirmed",
            "channel_connection",
            connection.id,
            {"channelId": entity["id"], "environment": environment},
        )
    elif action == "seed_ari":
        status = workflow_readiness(environment, client, prop, entity, provider)
        if not status["workflow"]["canSeed"]:
            raise ApiError(409, "channel_seed_blocked", " ".join(status["issues"]))
        today = business_date(g.tenant)
        if ("start" in data) != ("end" in data):
            raise ApiError(
                422, "channel_ari_range_invalid", "Cần chọn cả ngày bắt đầu và ngày kết thúc."
            )
        start = data.get("start", today.isoformat())
        end = data.get("end", (today + timedelta(days=DEFAULT_DAYS)).isoformat())
        first, last = selected_window(start, end, today, property_days(prop) or MAX_DAYS)
        days = (last - first).days
        previous = checkpoint(connection, entity)
        if (previous.get("seedStart"), previous.get("seedEnd")) != (start, end):
            old_jobs = list(
                db.session.scalars(
                    select(ChannelJob)
                    .where(
                        ChannelJob.tenant_id == connection.tenant_id,
                        ChannelJob.id.in_(previous.get("seedJobs", [])),
                    )
                    .with_for_update()
                )
            )
            if any(job.status == "processing" for job in old_jobs):
                raise ApiError(
                    409,
                    "channel_ari_in_flight",
                    "Chờ tác vụ đang gửi hoàn tất trước khi đổi khoảng ngày.",
                )
            for job in old_jobs:
                if job.status in {"queued", "failed"}:
                    job.status, job.error_code = "needs_review", "channel_ari_range_superseded"
                    job.payload = {**job.payload, "supersededRange": True}
        cache, ranges = catalogs(client, connection.property_id), []
        while first < last:
            end = min(last, first + timedelta(days=31))
            details = seed_window(first, end)
            if ari_snapshot(connection.tenant_id, connection, cache, details).unpriced:
                raise ApiError(
                    422,
                    "channel_rate_invalid",
                    "Có đêm đang mở bán nhưng chưa có giá. Nhập giá lớn hơn 0 trước khi gửi.",
                )
            ranges.append(details)
            first = end
        jobs = [
            queue_job(connection.tenant_id, g.user.id, "push_ari", details).id for details in ranges
        ]
        save_checkpoint(
            connection,
            entity,
            {
                "seedJobs": jobs,
                "seedStart": ranges[0]["start"],
                "seedEnd": ranges[-1]["end"],
                "phase": "INVENTORY_READY",
                "signedOffAt": None,
                "signedOffBy": None,
                "postActivationSeed": bool(entity["attributes"]["is_active"]),
            },
        )
        audit(
            "channel.initial_ari_queued",
            "channel_connection",
            connection.id,
            {
                "channelId": entity["id"],
                "days": days,
                "start": ranges[0]["start"],
                "end": ranges[-1]["end"],
            },
        )
    elif action == "signoff":
        status = workflow_readiness(environment, client, prop, entity, provider)
        if not status["workflow"]["canSignoff"]:
            raise ApiError(
                409,
                "channel_reconciliation_required",
                "Chờ yêu cầu kéo booking hoàn tất, xử lý revision/ACK và xác nhận tồn phòng trước khi ký đối soát.",
            )
        from .onboarding import onboarding_json

        pending = onboarding_json(connection)
        if pending["pendingBookings"] or pending["reviewCount"]:
            raise ApiError(409, "channel_onboarding_busy", "Còn booking hoặc ACK cần xử lý.")
        save_checkpoint(
            connection, entity, {"signedOffAt": utcnow().isoformat(), "signedOffBy": g.user.id}
        )
        audit(
            "channel.cutover_signed_off",
            "channel_connection",
            connection.id,
            {"channelId": entity["id"]},
        )
    return workflow_readiness(environment, client, prop, entity, provider)


def activate_booking(environment, client, prop, entity, data):
    from ..admin.channex_channels import channel_detail, check_revision, readiness, verify_channel
    from .onboarding import invalidate_inventory
    from .publication import publisher_lock
    from .service import queue_job

    connection = linked_connection(environment, prop["id"])
    if connection is None:
        raise ApiError(409, "channel_unconfigured", "Liên kết khách sạn PMS trước khi kích hoạt.")
    tenant_id, actor_id = connection.tenant_id, g.user.id
    with publisher_lock(tenant_id) as acquired:
        if not acquired:
            raise ApiError(
                409, "channel_inventory_publishing", "Đang có tác vụ đồng bộ; thử lại sau."
            )
        if entity["attributes"]["is_active"]:
            # An interrupted activation is recovered by the durable import intent.
            return {"channel": channel_detail(client, entity, prop["id"])}
        status = workflow_readiness(
            environment, client, prop, entity, readiness(client, entity["id"])
        )
        current = verify_channel(client, entity["id"], prop["id"], mutable=True)
        check_revision(client, current, data["revision"])
        if not status["ready"]:
            raise ApiError(409, "channel_not_ready", " ".join(status["issues"]))
        reconciled_at, inventory_revision = (
            connection.inventory_reconciled_at,
            connection.inventory_revision,
        )
        invalidate_inventory(connection)
        today = business_date(db.session.get(Tenant, tenant_id))
        state = checkpoint(connection, entity)
        connection.pending_ari_start, connection.pending_ari_end = selected_window(
            state.get("seedStart"), state.get("seedEnd"), today, property_days(prop) or MAX_DAYS
        )
        connection.pending_ari_since = utcnow()
        # Persist import BEFORE activation: a crash after remote success cannot
        # lose the pull. The same publisher lock excludes workers until we return.
        job = queue_job(
            tenant_id,
            actor_id,
            "load_bookings",
            {"channelId": entity["id"]},
            "activation-import:" + uid(),
        )
        save_checkpoint(
            connection,
            entity,
            {
                "phase": "ACTIVATING",
                "importJobId": job.id,
                "activationRequestedAt": utcnow().isoformat(),
                "activationBy": actor_id,
                "signedOffAt": None,
                "signedOffBy": None,
                "postActivationSeed": False,
            },
        )
        audit(
            "channel.activation_authorized",
            "channel_connection",
            connection.id,
            {"channelId": entity["id"], "environment": environment},
        )
        db.session.commit()
        # Reacquire the hotel mutation lock after persisting intent. Compare
        # again because a direct booking could commit between the two locks.
        # Keep this short cutover serialized, as for the final inventory open.
        if g.user.global_role in {"SUPER_ADMIN", "SYSTEM_MANAGER"}:
            from .access import authorize_channel_support

            authorize_channel_support(tenant_id, "channels.write")
        else:
            set_context(actor_id, tenant_id)
            g.tenant = lock_tenant(tenant_id)
        connection = linked_connection(environment, prop["id"])
        new_revision = connection.inventory_revision
        with db.session.no_autoflush:
            try:
                connection.inventory_reconciled_at = reconciled_at
                connection.inventory_revision = inventory_revision
                unchanged = seed_status(connection, entity, client, g.tenant, prop)["complete"]
            finally:
                connection.inventory_reconciled_at = None
                connection.inventory_revision = new_revision
        if not unchanged:
            raise ApiError(
                409,
                "channel_snapshot_changed",
                "Tồn phòng vừa thay đổi; đối chiếu và gửi lại ARI trước khi kích hoạt.",
            )
        current = verify_channel(client, entity["id"], prop["id"], mutable=True)
        check_revision(client, current, data["revision"])
        try:
            client._request("POST", f"/channels/{entity['id']}/activate", allow_async=True)
        except ProviderError:
            # Never resend activation on an unknown outcome. Read state once;
            # the durable checkpoint and pull remain if this also fails.
            saved = verify_channel(client, entity["id"], prop["id"])
            if not saved["attributes"]["is_active"]:
                raise
        saved = verify_channel(client, entity["id"], prop["id"], mutable=True)
        if not saved["attributes"]["is_active"]:
            return {
                "pending": True,
                "message": "Đang xác minh kích hoạt; tải lại trước khi gửi thêm thao tác.",
            }
        save_checkpoint(
            connection,
            saved,
            {"phase": "ACTIVE_IMPORT_PENDING", "activatedAt": utcnow().isoformat()},
        )
        audit(
            "channex.channel.activate",
            "channex_channel",
            entity["id"],
            {"propertyId": prop["id"], "environment": environment},
        )
        return {"channel": channel_detail(client, saved, prop["id"]), "importJobId": job.id}


def queue_reconciliation_ari(connection):
    """After human inventory reconciliation, publish current ARI before sign-off."""
    from .service import queue_job

    states = dict(connection.onboarding_state or {})
    for channel_id, state in states.items():
        if (
            not state.get("importJobId")
            or state.get("signedOffAt")
            or (state.get("environment"), state.get("propertyId"))
            != (connection.environment, connection.property_id)
        ):
            continue
        today = business_date(g.tenant)
        try:
            start = first = max(today, date.fromisoformat(state["seedStart"]))
            last = date.fromisoformat(state["seedEnd"])
            first, last = selected_window(first.isoformat(), last.isoformat(), today)
        except ApiError, ValueError, TypeError, KeyError:
            states[channel_id] = {**state, "postActivationSeed": False, "seedJobs": []}
            continue
        jobs = []
        while first < last:
            end = min(last, first + timedelta(days=31))
            job = queue_job(connection.tenant_id, g.user.id, "push_ari", seed_window(first, end))
            jobs.append(job.id)
            first = end
        states[channel_id] = {
            **state,
            "seedJobs": jobs,
            "seedStart": start.isoformat(),
            "seedEnd": last.isoformat(),
            "postActivationSeed": True,
        }
    connection.onboarding_state = states
