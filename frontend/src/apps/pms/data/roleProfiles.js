const layouts = {
  HOTEL_OWNER: {
    titleKey: 'nav.overview',
    metrics: ['arrivals', 'departures', 'occupied', 'occupancy'],
    highlight: 'occupancy',
    tasks: ['dirty', 'inspection', 'overdue', 'arrivals'],
    queues: ['arrivals', 'departures'],
    overview: ['chart', 'tasks'],
    order: ['queues', 'overview'],
  },
  FRONT_DESK: {
    titleKey: 'roleDashboard.frontDeskTitle',
    metrics: ['arrivals', 'departures', 'occupied', 'overdue'],
    highlight: 'overdue',
    tasks: ['overdue', 'arrivals', 'dirty', 'inspection'],
    queues: ['arrivals', 'departures'],
    overview: ['tasks'],
    order: ['queues', 'overview'],
  },
  ACCOUNTANT: {
    titleKey: 'roleDashboard.accountantTitle',
    metrics: ['revenue', 'balanceDue', 'departures', 'overdue'],
    highlight: 'balanceDue',
    tasks: ['overdue'],
    queues: ['arrivals', 'departures'],
    overview: ['chart', 'shortcuts'],
    order: ['overview', 'queues'],
  },
}

export function homePath(role) {
  return role === 'HOUSEKEEPING' ? '/id/housekeeping/status' : '/id/dashboard'
}

export function dashboardLayout(role) {
  return layouts[role] || layouts.HOTEL_OWNER
}

// Keep subscription locks visible so AccessLink can explain the required plan.
export function hiddenByRole(result) {
  return result?.allowed === false && result.reason === 'role'
}

export function navForRole(items, _role, routeAccess) {
  return items.flatMap((item) => {
    const subItems = item.subItems && navForRole(item.subItems, undefined, routeAccess)
    if (subItems?.length === 0 || (!subItems && hiddenByRole(routeAccess(item.path)))) return []
    return [{ ...item, ...(subItems && { subItems }) }]
  })
}

const shortcuts = [
  { path: '/id/cashflow', labelKey: 'roleDashboard.cashflow' },
  { path: '/id/reports/reconciliation', labelKey: 'roleDashboard.reconciliation' },
  { path: '/id/reports/revenue', labelKey: 'roleDashboard.revenueReport' },
  { path: '/id/sales', labelKey: 'roleDashboard.sales' },
  { path: '/id/commissions', labelKey: 'roleDashboard.commissions' },
]

export function visibleShortcuts(routeAccess) {
  return shortcuts.filter((item) => !hiddenByRole(routeAccess(item.path)))
}

export function financeSummary(data) {
  if (!data?.financial) return null
  // Reservation balances use their original currency; never sum different currencies.
  const bookings = new Map(
    [...(data.arrivalBookings || []), ...(data.departureBookings || [])]
      .filter((booking) => booking.currency === data.currency)
      .map((booking) => [booking.id, booking]),
  )
  return {
    revenue: Number(data.financial.summary.realizedRevenue),
    balanceDue: [...bookings.values()].reduce(
      (total, booking) => total + Math.max(0, Number(booking.balance || 0)),
      0,
    ),
  }
}
