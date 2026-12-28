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
    except ValueError, TypeError:
        valid = False
    if not valid or not today <= first < last <= today + timedelta(days=days):
        raise ApiError(
            422,
            "channel_ari_range_invalid",
            "Chọn ngày bắt đầu và kết thúc hợp lệ trong cửa sổ Channex; ngày kết thúc không được tính vào khoảng gửi.",
        )
    return first, last


def publication_windows(connection, today, horizon, published=()):
    """All nights up to the horizon, or only those that someone chose to sell.

    A chosen range is never widened to the horizon. The nights already on sale stay with it,
    because Channex would go on selling them with their last stock.
    """
    chosen = [
        {"start": state["seedStart"], "end": state["seedEnd"]}
        for state in (connection.onboarding_state or {}).values()
        if isinstance(state, dict)
        and (state.get("environment"), state.get("propertyId"))
        == (connection.environment, connection.property_id)
        and state.get("seedStart")
        and state.get("seedEnd")
    ]
    if not chosen:
        return [(today, today + timedelta(days=horizon))]
    windows = []
    for row in [*chosen, *published]:
        try:
            first, last = date.fromisoformat(row["start"]), date.fromisoformat(row["end"])
        except ValueError, TypeError, KeyError:
            continue
        first, last = max(today, first), min(today + timedelta(days=MAX_DAYS), last)
        if first < last:
            windows.append((first, last))
    merged = []
    for first, last in sorted(windows):
        if merged and first <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], last))
        else:
            merged.append((first, last))
    return merged
