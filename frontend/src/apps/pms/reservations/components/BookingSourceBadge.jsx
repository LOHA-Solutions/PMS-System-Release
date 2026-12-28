import { bookingSource } from '../bookingSource.js'
import './BookingSourceBadge.css'

export default function BookingSourceBadge({ source, decorative = false }) {
  const { key, label, mark, Icon } = bookingSource(source)
  return (
    <span
      className={`booking-source-badge booking-source-badge--${key}`}
      data-source-channel={key}
      title={label}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
    >
      {Icon ? <Icon size={14} strokeWidth={2.2} aria-hidden="true" /> : mark}
      {key === 'agoda' && (
        <span className="booking-source-badge-dots" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((dot) => (
            <i key={dot} />
          ))}
        </span>
      )}
    </span>
  )
}
