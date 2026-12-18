"""Admin-owned automatic queue policy, stored beside the scoped connection state."""

from copy import deepcopy

from ..core_models import utcnow
from ..security import ApiError

KEY = "_queuePolicy"
KINDS = (
    "push_ari",
    "pull_bookings",
    "ack_revision",
    "setup_webhook",
    "pause_mapping",
    "load_bookings",
)
EVENTS = (
    "booking",
    "booking_new",
    "booking_modification",
    "booking_cancellation",
    "non_acked_booking",
    "ari",
    "sync_error",
    "sync_warning",
    "rate_error",
)


def configured(connection):
    return isinstance(connection.onboarding_state, dict) and KEY in connection.onboarding_state


def policy(connection):
    state = connection.onboarding_state or {}
    raw = state.get(KEY)
    result = {
        "version": 0,
        "enabled": True,
        "haltOnError": False,
        "kinds": dict.fromkeys(KINDS, True),
        "events": {event: event != "ari" for event in EVENTS},
        "haltedKinds": {},
    }
    if KEY not in state:
        return result
    try:
        if not isinstance(raw, dict) or type(raw.get("version")) is not int:
            raise ValueError
        result["version"] = raw["version"]
        for name in ("enabled", "haltOnError"):
            if type(raw.get(name)) is not bool:
                raise ValueError
            result[name] = raw[name]
        for name, keys in (("kinds", KINDS), ("events", EVENTS)):
            if (
                not isinstance(raw.get(name), dict)
                or set(raw[name]) != set(keys)
                or any(type(v) is not bool for v in raw[name].values())
            ):
                raise ValueError
            result[name] = dict(raw[name])
        halted = raw.get("haltedKinds", {})
        if not isinstance(halted, dict):
            raise ValueError
        result["haltedKinds"] = {
            kind: {
                "errorCode": str(value.get("errorCode", "queue_error"))[:80],
                "at": str(value.get("at", ""))[:40],
            }
            for kind, value in halted.items()
            if kind in KINDS and isinstance(value, dict)
        }
    except (ValueError, TypeError):
        result["enabled"] = False
        result["invalid"] = True
    return result


def allowed_kinds(connection):
    current = policy(connection)
    if not current["enabled"]:
        return set()
    allowed = {
        kind
        for kind, enabled in current["kinds"].items()
        if enabled and kind not in current["haltedKinds"]
    }
    if not current["events"]["booking"]:
        allowed -= {"pull_bookings", "ack_revision", "load_bookings"}
    return allowed


def blocked(connection, kind, payload=None):
    if kind not in allowed_kinds(connection):
        return "Tác vụ đang tạm dừng theo chính sách tự động của quản trị viên."
    event = (payload or {}).get("queueEvent")
    if event in EVENTS and not policy(connection)["events"][event]:
        return "Sự kiện Channex này đang tạm dừng theo cấu hình quản trị."
    return None


def put(connection, values):
    current = policy(connection)
    required = {"version", "enabled", "haltOnError", "kinds", "events"}
    if (
        set(values) != required
        or type(values.get("version")) is not int
        or any(type(values.get(k)) is not bool for k in ("enabled", "haltOnError"))
    ):
        raise ApiError(422, "invalid_queue_policy", "Chính sách tác vụ không hợp lệ.")
    for name, keys in (("kinds", KINDS), ("events", EVENTS)):
        if (
            not isinstance(values.get(name), dict)
            or set(values[name]) != set(keys)
            or any(type(v) is not bool for v in values[name].values())
        ):
            raise ApiError(
                422, "invalid_queue_policy", "Cần chọn đúng các sự kiện và nhóm tác vụ được hỗ trợ."
            )
    if values["version"] != current["version"]:
        raise ApiError(
            409, "queue_policy_changed", "Chính sách đã thay đổi. Tải lại trước khi lưu."
        )
    saved = {
        **deepcopy(values),
        "version": current["version"] + 1,
        "haltedKinds": current["haltedKinds"],
    }
    connection.onboarding_state = {**(connection.onboarding_state or {}), KEY: saved}
    return saved


def halt(connection, kind, code):
    current = policy(connection)
    if not current["haltOnError"] or code == "channel_queue_paused":
        return False
    current["haltedKinds"][kind] = {"errorCode": code, "at": utcnow().isoformat()}
    current["version"] += 1
    connection.onboarding_state = {**(connection.onboarding_state or {}), KEY: current}
    return True


def resume(connection, version):
    current = policy(connection)
    if type(version) is not int or version != current["version"]:
        raise ApiError(
            409, "queue_policy_changed", "Chính sách đã thay đổi. Tải lại trước khi tiếp tục."
        )
    current["haltedKinds"] = {}
    current["version"] += 1
    connection.onboarding_state = {**(connection.onboarding_state or {}), KEY: current}


def booking_event(entity):
    attributes = entity.get("attributes")
    status = attributes.get("status") if isinstance(attributes, dict) else None
    if not isinstance(status, str):
        return "booking"
    return {
        "new": "booking_new",
        "modified": "booking_modification",
        "cancelled": "booking_cancellation",
    }.get(status, "booking")
