"""Calendar limits are capabilities, never a mandatory publication length."""

from datetime import date, timedelta

from ..security import ApiError

MAX_DAYS = 730
DEFAULT_DAYS = 7


def property_days(prop):
    value = prop["attributes"].get("settings", {}).get("state_length", MAX_DAYS)
    return value if type(value) is int and 100 <= value <= MAX_DAYS else None


def selected_window(start, end, today, days=MAX_DAYS):
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        valid = first.isoformat() == start and last.isoformat() == end
    except (ValueError, TypeError):
        valid = False
    if not valid or not today <= first < last <= today + timedelta(days=days):
        raise ApiError(
            422,
            "channel_ari_range_invalid",
            "Chọn ngày bắt đầu và kết thúc hợp lệ trong cửa sổ Channex; ngày kết thúc không được tính vào khoảng gửi.",
        )
    return first, last


def publication_windows(connection, today, footprints=()):
    """Refresh only selected/published dates; never expand a short range to 730."""
    ranges = []
    selected = False
    for state in (connection.onboarding_state or {}).values():
        if not isinstance(state, dict) or (state.get("environment"), state.get("propertyId")) != (
            connection.environment,
            connection.property_id,
        ):
            continue
        if not state.get("seedStart") or not state.get("seedEnd"):
            continue
        selected = True
        ranges.append({"start": state["seedStart"], "end": state["seedEnd"]})
    if not selected:
        ranges = list(footprints)
    if not selected and not ranges:
        ranges = [
            {"start": today.isoformat(), "end": (today + timedelta(days=DEFAULT_DAYS)).isoformat()}
        ]
    result = []
    for row in ranges:
        try:
            first, last = date.fromisoformat(row["start"]), date.fromisoformat(row["end"])
        except (ValueError, TypeError, KeyError):
            continue
        first, last = max(today, first), min(today + timedelta(days=MAX_DAYS), last)
        if first < last:
            result.append((first, last))
    merged = []
    for first, last in sorted(result):
        if merged and first <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], last))
        else:
            merged.append((first, last))
    return merged
