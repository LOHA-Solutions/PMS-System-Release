import { parseIsoDate } from '../../../shared/lib/date.js'

export function bookingCreatedDay(value, timezone) {
  const date = new Date(value || '')
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-CA', { timeZone: timezone })
    : ''
}

export function overviewGroups(bookings, report, from, to, timezone, reportDay) {
  if (!Number.isFinite(parseIsoDate(from)) || !Number.isFinite(parseIsoDate(to)) || from > to)
    return null
  const full = Array.isArray(bookings)
  const arrivals = report.arrivalBookings || [],
    departures = report.departureBookings || []
  const rows = full
    ? bookings
    : [...new Map([...arrivals, ...departures].map((b) => [b.id, b])).values()]
  const inside = (value) => Boolean(value) && value >= from && value <= to
  const legacyMatch = (list, row) => !full && inside(reportDay) && list.some((b) => b.id === row.id)
  const enrich = (list) => list.map((row) => ({ ...rows.find((b) => b.id === row.id), ...row }))
  const todayOnly = from === reportDay && to === reportDay
  return {
    arrivals:
      todayOnly && Array.isArray(report.arrivalBookings)
        ? enrich(arrivals)
        : rows.filter((b) =>
            b.checkIn ? b.status === 'CONFIRMED' && inside(b.checkIn) : legacyMatch(arrivals, b),
          ),
    departures:
      todayOnly && Array.isArray(report.departureBookings)
        ? enrich(departures)
        : rows.filter((b) =>
            b.checkOut ? b.status === 'IN_HOUSE' && inside(b.checkOut) : legacyMatch(departures, b),
          ),
    new: full ? rows.filter((b) => inside(bookingCreatedDay(b.createdAt, timezone))) : null,
    inhouse: full
      ? rows.filter(
          (b) =>
            ['IN_HOUSE', 'CHECKED_OUT'].includes(b.status) && b.checkIn <= to && b.checkOut > from,
        )
      : null,
  }
}
