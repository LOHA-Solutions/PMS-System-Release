import assert from 'node:assert/strict'
import test from 'node:test'
import {
  dashboardLayout,
  financeSummary,
  hiddenByRole,
  homePath,
  navForRole,
  visibleShortcuts,
} from '../src/apps/pms/data/roleProfiles.js'
import { reservationTaskMatches } from '../src/apps/pms/reservations/reservationTasks.js'
import {
  createRoomDiagram,
  filterRoomDiagram,
  roomCardStatus,
} from '../src/apps/pms/rooms/roomDiagramState.js'

test('role homes and dashboards match the available role routes', () => {
  assert.equal(homePath('HOUSEKEEPING'), '/id/housekeeping/status')
  assert.equal(homePath('ACCOUNTANT'), '/id/dashboard')
  assert.ok(dashboardLayout('FRONT_DESK').metrics.includes('overdue'))
  assert.ok(dashboardLayout('ACCOUNTANT').metrics.includes('balanceDue'))
  assert.ok(dashboardLayout('HOTEL_OWNER').metrics.includes('occupancy'))
})

test('navigation hides role denials, prunes empty groups and retains plan locks', () => {
  const items = [
    { path: '/denied' },
    { path: '/locked' },
    { path: '/empty', subItems: [{ path: '/denied' }] },
    { path: '/group', subItems: [{ path: '/denied' }, { path: '/locked' }] },
  ]
  const access = (path) => ({ allowed: false, reason: path === '/denied' ? 'role' : 'feature' })
  assert.equal(hiddenByRole({ allowed: true }), false)
  assert.equal(hiddenByRole(access('/denied')), true)
  assert.deepEqual(navForRole(items, 'ACCOUNTANT', access), [
    { path: '/locked' },
    { path: '/group', subItems: [{ path: '/locked' }] },
  ])
  assert.equal(items[3].subItems.length, 2)
  assert.equal(visibleShortcuts(() => access('/denied')).length, 0)
  assert.ok(visibleShortcuts(() => access('/locked')).length > 0)
})

test('financial cards use realized revenue and deduplicate positive same-currency balances', () => {
  assert.equal(financeSummary(null), null)
  assert.equal(financeSummary({ financial: null }), null)
  const booking = { id: 'a', balance: '125.50', currency: 'VND' }
  assert.deepEqual(
    financeSummary({
      currency: 'VND',
      financial: { summary: { realizedRevenue: '900.25' } },
      arrivalBookings: [booking, { id: 'b', balance: '-20', currency: 'VND' }],
      departureBookings: [booking, { id: 'c', balance: '100', currency: 'USD' }],
    }),
    { revenue: 900.25, balanceDue: 125.5 },
  )
})

const day = '2026-12-08'
const nextDay = '2026-12-09'
test('reservation tasks distinguish active status and hotel calendar day', () => {
  const arrival = { status: 'CONFIRMED', checkIn: day, checkOut: nextDay }
  assert.equal(reservationTaskMatches.arrivals(arrival, day), true)
  assert.equal(reservationTaskMatches.arrivals({ ...arrival, status: 'CANCELLED' }, day), false)
  assert.equal(reservationTaskMatches.arrivals(arrival, nextDay), false)
  const departure = { status: 'IN_HOUSE', checkOut: day }
  assert.equal(reservationTaskMatches.departures(departure, day), true)
  assert.equal(reservationTaskMatches.overdue(departure, day), false)
  assert.equal(reservationTaskMatches.overdue(departure, nextDay), true)
  assert.equal(reservationTaskMatches.inhouse(departure), true)
  assert.equal(
    reservationTaskMatches.departures({ ...departure, status: 'CHECKED_OUT' }, day),
    false,
  )
})

test('room diagram preserves departures and arrivals sharing a room and unassigned bookings', () => {
  const rooms = [
    { id: '101', typeId: 'double', condition: 'clean', area: 'A' },
    { id: '102', condition: 'inspection' },
    { id: '103', condition: 'clean' },
    { id: '104', condition: 'clean' },
    { id: '105', active: false },
  ]
  const departure = {
    id: 'out',
    guest: 'Nguyễn An',
    status: 'IN_HOUSE',
    rooms: ['101'],
    checkIn: '2026-12-07',
    checkOut: day,
  }
  const arrival = {
    id: 'in',
    guest: 'Bình',
    status: 'CONFIRMED',
    rooms: ['101'],
    checkIn: day,
    checkOut: nextDay,
  }
  const unassigned = { ...arrival, id: 'unassigned', rooms: [] }
  const diagram = createRoomDiagram({
    rooms,
    bookings: [arrival, departure, unassigned],
    day,
    nextDay,
    roomTypes: [{ id: 'double', name: 'Double' }],
    sellable: [rooms[2]],
    roomBlocks: [{ room: '104', start: day, end: nextDay }],
  })
  assert.equal(diagram.cards.length, 4)
  assert.equal(diagram.cards[0].current.booking.id, 'out')
  assert.equal(
    filterRoomDiagram(diagram, { status: 'departures' }).rooms[0].entry.booking.id,
    'out',
  )
  const arrivals = filterRoomDiagram(diagram, { status: 'arrivals' })
  assert.equal(arrivals.rooms[0].entry.booking.id, 'in')
  assert.equal(arrivals.unassigned[0].booking.id, 'unassigned')
  assert.equal(filterRoomDiagram(diagram, { search: 'nguyen' }).rooms.length, 1)
  assert.equal(filterRoomDiagram(diagram, { area: JSON.stringify('A') }).unassigned.length, 0)
  assert.equal(filterRoomDiagram(diagram, { status: 'dirty' }).rooms[0].number, '102')
  assert.equal(filterRoomDiagram(diagram, { status: 'ready' }).rooms[0].number, '103')
  assert.equal(filterRoomDiagram(diagram, { status: 'blocked' }).rooms[0].number, '104')
  assert.deepEqual(roomCardStatus(diagram.cards[0]), ['occupied', 'rooms.occupied'])
  assert.deepEqual(roomCardStatus(diagram.cards[1]), ['dirty', 'rooms.cleanInspect'])
})

test('room transfers use the current stay rather than previous room assignments', () => {
  const booking = {
    id: 'move',
    status: 'IN_HOUSE',
    checkIn: '2026-12-07',
    checkOut: '2026-12-10',
    roomStays: [
      { room: '101', start: '2026-12-07', end: day },
      { room: '102', start: day, end: '2026-12-10' },
    ],
  }
  const diagram = createRoomDiagram({
    rooms: [{ id: '101' }, { id: '102' }],
    bookings: [booking],
    day,
    nextDay,
  })
  assert.equal(diagram.cards[0].current, null)
  assert.equal(diagram.cards[1].current.booking.id, 'move')
})
