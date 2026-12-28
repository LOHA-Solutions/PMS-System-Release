import { Footprints, Globe, Phone, DoorOpen } from 'lucide-react'
import { tr as labelUi } from '../../../shared/i18n/useI18n.js'

// Local monograms: no remote logo requests or guest data sent to another site.
const channels = [
  ['booking', 'Booking.com', 'B', ['booking', 'bookingcom']],
  ['agoda', 'Agoda', 'a', ['agoda', 'agodacom']],
  ['airbnb', 'Airbnb', 'A', ['airbnb', 'airbnbcom']],
  ['expedia', 'Expedia', 'E', ['expedia', 'expediacom']],
  ['traveloka', 'Traveloka', 't', ['traveloka', 'travelokacom']],
  ['trip', 'Trip.com', 'T', ['trip', 'tripcom', 'ctrip', 'ctripcom']],
  ['hotels', 'Hotels.com', 'H', ['hotelscom']],
  ['vrbo', 'Vrbo', 'V', ['vrbo', 'vrbocom', 'homeaway']],
]
const aliases = new Map(
  channels.flatMap(([key, label, mark, names]) =>
    names.map((name) => [name, { key, label, mark }]),
  ),
)
const normalize = (value) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]/g, '')

export function bookingSource(source) {
  const name = typeof source === 'string' ? source.trim() : ''
  const key = normalize(name)
  if (aliases.has(key)) return aliases.get(key)
  if (['direct', 'tructiep'].includes(key))
    return { key: 'direct', label: labelUi('Trực tiếp'), Icon: DoorOpen }
  if (['walkin', 'khachvanglai', 'vanglai'].includes(key))
    return { key: 'walk-in', label: labelUi('Khách vãng lai'), Icon: Footprints }
  if (['phone', 'telephone', 'hotline', 'dienthoai', 'dienthoaihotline'].includes(key))
    return { key: 'phone', label: labelUi('Điện thoại / Hotline'), Icon: Phone }
  if (['website', 'web', 'bookingengine'].includes(key))
    return { key: 'website', label: name, Icon: Globe }
  if (['ota', 'channex'].includes(key)) return { key: 'ota', label: name, Icon: Globe }
  return {
    key: 'other',
    label: name || labelUi('Chưa rõ nguồn'),
    mark: name
      ? [...name]
          .filter((char) => /[\p{L}\p{N}]/u.test(char))
          .slice(0, 2)
          .join('')
          .toUpperCase() || '·'
      : '?',
  }
}
