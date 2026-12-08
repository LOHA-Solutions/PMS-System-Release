import { bookingRoomStays, roomIsBlocked } from '../data/model.js'
import { reservationTaskMatches } from '../reservations/reservationTasks.js'
import { matchesRoomLocationFilters } from './roomLocations.js'

export const diagramFilters = [
  ['all', 'rooms.all'],
  ['ready', 'rooms.ready'],
  ['arrivals', 'rooms.todayArrivals'],
  ['departures', 'rooms.todayDepartures'],
  ['inhouse', 'rooms.occupied'],
  ['overdue', 'rooms.overdueDeparture'],
  ['dirty', 'rooms.needsCleaning'],
]
export const otherDiagramFilters = [
  ['occupied', 'rooms.occupied'],
  ['blocked', 'rooms.blocked'],
]

const fold = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/đ/g, 'd')

export function roomCardStatus(room, booking = room.current?.booking) {
  if (booking?.status === 'IN_HOUSE') return ['occupied', 'rooms.occupied']
  if (booking?.status === 'CONFIRMED') return ['confirmed', 'rooms.confirmed']
  if (room.blocked || room.condition === 'maintenance') return ['blocked', 'rooms.blocked']
  if (room.dirty || ['dirty', 'inspection'].includes(room.condition))
    return ['dirty', 'rooms.cleanInspect']
  return ['ready', 'rooms.vacant']
}

export function createRoomDiagram({
  rooms = [],
  bookings = [],
  roomTypes = [],
  roomBlocks = [],
  sellable = [],
  day,
  nextDay,
}) {
  const cards = rooms
    .filter((room) => room.active !== false)
    .map((room) => ({
      ...room,
      number: String(room.number ?? room.id),
      type: roomTypes.find((type) => type.id === room.typeId)?.name || '',
      dirty: ['dirty', 'inspection'].includes(room.condition),
      blocked: roomIsBlocked(room, roomBlocks, day, nextDay),
      tasks: [],
      current: null,
    }))
  const byNumber = new Map(cards.map((room) => [room.number, room]))
  const unassigned = []
  for (const booking of bookings) {
    const task = ['overdue', 'departures', 'arrivals', 'inhouse'].find((key) =>
      reservationTaskMatches[key](booking, day),
    )
    if (!task) continue
    const entry = { booking, task }
    const stays = bookingRoomStays(booking).filter((stay) =>
      ['departures', 'overdue'].includes(task)
        ? stay.end === booking.checkOut
        : stay.start <= day && stay.end > day,
    )
    const linked = [...new Set(stays.map((stay) => String(stay.room)))]
      .map((number) => byNumber.get(number))
      .filter(Boolean)
    if (!linked.length) unassigned.push(entry)
    for (const room of linked) room.tasks.push(entry)
  }
  const sellableNumbers = new Set(sellable.map((room) => String(room.number ?? room.id)))
  for (const room of cards) {
    room.tasks.sort(
      (a, b) => Number(b.booking.status === 'IN_HOUSE') - Number(a.booking.status === 'IN_HOUSE'),
    )
    room.current = room.tasks[0] || null
    room.ready = !room.current && !room.dirty && !room.blocked && sellableNumbers.has(room.number)
  }
  return { cards, unassigned }
}

export function filterRoomDiagram(diagram, filters = {}) {
  const { status = 'all', search = '', typeId = '' } = filters
  const needle = fold(search.trim())
  const matchesSearch = (room, entries) =>
    !needle ||
    fold(
      [
        room?.number,
        room?.type,
        ...entries.flatMap(({ booking }) => [booking.id, booking.guest, booking.phone]),
      ].join(' '),
    ).includes(needle)
  const taskFilter = Object.hasOwn(reservationTaskMatches, status)
  return {
    rooms: diagram.cards.flatMap((room) => {
      if ((typeId && room.typeId !== typeId) || !matchesRoomLocationFilters(room, filters))
        return []
      const entries = taskFilter ? room.tasks.filter((entry) => entry.task === status) : room.tasks
      const matchesStatus =
        status === 'all' ||
        (taskFilter
          ? entries.length > 0
          : status === 'occupied'
            ? room.current?.booking.status === 'IN_HOUSE'
            : room[status] === true)
      if (!matchesStatus || !matchesSearch(room, entries)) return []
      return [{ ...room, entry: entries[0] || room.current }]
    }),
    unassigned: diagram.unassigned.filter(
      (entry) =>
        !filters.area &&
        !filters.floor &&
        (!typeId || entry.booking.roomTypeId === typeId) &&
        (status === 'all' ||
          entry.task === status ||
          (status === 'occupied' && entry.booking.status === 'IN_HOUSE')) &&
        matchesSearch(null, [entry]),
    ),
  }
}
