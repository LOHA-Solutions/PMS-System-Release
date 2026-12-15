"""Only provider task identifiers are retained; never raw provider responses."""

from uuid import UUID

STAGES = {"close_inventory", "rates", "open_inventory"}


def task_ids(response):
    if not isinstance(response, dict):
        return []
    rows = response.get("data", [])
    if not isinstance(rows, list) or len(rows) > 1000:
        raise ValueError("Invalid task response")
    result = []
    for row in rows:
        if not isinstance(row, dict) or row.get("type") != "task":
            raise ValueError("Invalid task response")
        value = row.get("id")
        if not isinstance(value, str) or len(value) != 36:
            raise ValueError("Invalid task response")
        value = str(UUID(value))
        if value not in result:
            result.append(value)
    return result


def public_tasks(payload):
    result = []
    rows = payload.get("providerTasks", [])
    if not isinstance(rows, list):
        return result
    for row in rows[:1000]:
        try:
            if (
                not isinstance(row, dict)
                or row.get("stage") not in STAGES
                or type(row.get("attempt")) is not int
                or not 1 <= row["attempt"] <= 100
            ):
                continue
            identifier = row.get("taskId")
            if not isinstance(identifier, str) or len(identifier) != 36:
                continue
            result.append(
                {"taskId": str(UUID(identifier)), "stage": row["stage"], "attempt": row["attempt"]}
            )
        except (ValueError, TypeError):
            continue
    return result
