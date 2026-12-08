export const reservationTaskMatches = {
  arrivals: (booking, day) => booking.status === 'CONFIRMED' && booking.checkIn === day,
  departures: (booking, day) => booking.status === 'IN_HOUSE' && booking.checkOut === day,
  inhouse: (booking) => booking.status === 'IN_HOUSE',
  overdue: (booking, day) => booking.status === 'IN_HOUSE' && booking.checkOut < day,
}
