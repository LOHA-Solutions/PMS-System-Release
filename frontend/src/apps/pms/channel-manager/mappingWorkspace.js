export function mappingDrafts(state, catalog) {
  return Object.fromEntries(
    (catalog.roomTypes || []).map((room) => {
      const mapping = state.mappings.find((item) => item.channexRoomTypeId === room.id)
      const rates = catalog.ratePlans.filter((rate) => rate.roomTypeId === room.id)
      return [
        room.id,
        {
          remoteRoomId: room.id,
          roomTypeId: mapping?.roomTypeId || '',
          active: mapping?.active ?? true,
          primaryRatePlanId:
            mapping?.channexRatePlanId || rates.find((rate) => rate.supported)?.id || '',
          allocationPercent: String(state.policy?.rooms?.[room.id] ?? 100),
          ratePlans: rates.map((rate) => ({
            remoteRatePlanId: rate.id,
            localRatePlanId:
              state.ratePlans.find(
                (plan) =>
                  plan.remoteRatePlanId === rate.id &&
                  plan.environment === state.environment &&
                  plan.propertyId === state.propertyId,
              )?.id || '',
            adjustmentPercent: String(state.policy?.rates?.[rate.id] ?? 0),
          })),
        },
      ]
    }),
  )
}

export function mappingPayload(draft) {
  return {
    ...draft,
    ratePlans: draft.ratePlans.filter(
      (rate) =>
        rate.localRatePlanId ||
        rate.useCatalogRate ||
        rate.remoteRatePlanId === draft.primaryRatePlanId,
    ),
  }
}

export function rateMappingState(state, room, rate) {
  const mapping = state.mappings.find((item) => item.channexRoomTypeId === room.id)
  const linked = state.ratePlans.some(
    (plan) =>
      plan.remoteRatePlanId === rate.id &&
      plan.roomTypeId === mapping?.roomTypeId &&
      plan.environment === state.environment &&
      plan.propertyId === state.propertyId,
  )
  if (
    mapping?.active &&
    !mapping.pauseRequested &&
    (mapping.channexRatePlanId === rate.id || linked)
  )
    return 'outbound'
  if (mapping?.inboundRatePlanIds?.includes(rate.id)) return 'inbound'
  return 'missing'
}

export function mappingSummary(state, catalog) {
  const rooms = catalog.roomTypes || [],
    rates = catalog.ratePlans || []
  const mappedRooms = rooms.filter((room) =>
    state.mappings.some(
      (item) => item.channexRoomTypeId === room.id && item.active && !item.pauseRequested,
    ),
  ).length
  const outbound = rates.filter(
    (rate) => rateMappingState(state, { id: rate.roomTypeId }, rate) === 'outbound',
  ).length
  return {
    rooms: rooms.length,
    mappedRooms,
    rates: rates.length,
    outbound,
    missingRates: rates.length - outbound,
  }
}

export function previewPrice(price, percent) {
  if (price === undefined || price === null || percent === '' || !Number.isFinite(Number(percent)))
    return null
  return Math.round(Number(price) * (1 + Number(percent) / 100) * 10000) / 10000
}
