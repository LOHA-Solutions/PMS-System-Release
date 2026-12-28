import { bookingRoomStays, overlaps } from '../data/model.js'

export function roomBlocksInRange(room, blocks, start, end) {
  return blocks.filter(
    (block) =>
      ((block.room != null &&
        [room.id, room.number].some(
          (number) => number != null && String(block.room) === String(number),
        )) ||
        (room.uuid != null && block.roomId === room.uuid)) &&
      block.start < end &&
      block.end > start,
  )
}

export function roomBookingsInRange(room, bookings, start, end) {
  return bookings.filter(
    (booking) =>
      overlaps(booking, start, end) &&
      bookingRoomStays(booking).some(
        (stay) => String(stay.room) === String(room.id) && stay.start < end && stay.end > start,
      ),
  )
}
