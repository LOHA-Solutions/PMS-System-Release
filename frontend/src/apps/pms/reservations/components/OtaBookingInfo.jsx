import { t, useI18n } from '../../../../shared/i18n/useI18n.js'
import { money } from '../../data/model'

const channelOf = (booking) => booking.pricingSnapshot?.channel

export const isOtaBooking = (booking) => Boolean(channelOf(booking))

function guestCount(rooms) {
  const total = { adults: 0, children: 0, infants: 0 }
  for (const room of rooms || [])
    for (const key of Object.keys(total)) total[key] += Number(room.occupancy?.[key]) || 0
  return total.adults + total.children + total.infants > 0 ? total : null
}

// What the OTA sent with the booking. Bookings reconciled by hand only keep part of it.
export default function OtaBookingInfo({ booking }) {
  useI18n()
  const channel = channelOf(booking)
  if (!channel) return null
  const guests = guestCount(channel.rooms)
  const amount = (value) => money(value, channel.currency || booking.currency)
  const rows = [
    ['bookingOta.code', channel.otaCode],
    ['bookingOta.uniqueId', channel.uniqueId],
    [
      'bookingOta.payment',
      t(
        `bookingOta.payment.${['ota', 'property'].includes(channel.paymentCollect) ? channel.paymentCollect : 'unknown'}`,
      ),
    ],
    ['bookingOta.amount', channel.amount != null && amount(channel.amount)],
    ['bookingOta.commission', channel.otaCommission != null && amount(channel.otaCommission)],
    ['bookingOta.guests', guests && t('bookingOta.guestCount', guests)],
    ['bookingOta.arrival', channel.arrivalHour],
  ].filter(([, value]) => value)
  return (
    <>
      <dl className="booking-detail-ota">
        {rows.map(([key, value]) => (
          <div key={key}>
            <dt>{t(key)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="booking-detail-ota-hint">{t('bookingOta.stayHint')}</p>
    </>
  )
}

// The balance still counts money the OTA holds, so the front desk could charge the guest twice.
export function OtaPrepaidNotice({ booking }) {
  useI18n()
  const channel = channelOf(booking)
  if (
    channel?.paymentCollect !== 'ota' ||
    booking.status === 'CANCELLED' ||
    !(Number(booking.balance) > 0)
  )
    return null
  return (
    <p className="booking-detail-ota-prepaid" role="note">
      {t('bookingOta.prepaid', {
        amount: money(channel.amount, channel.currency || booking.currency),
      })}
    </p>
  )
}
