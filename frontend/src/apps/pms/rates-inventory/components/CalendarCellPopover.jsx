import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, CalendarPlus, LockKeyhole } from 'lucide-react'
import { formatDate } from '../../../../shared/lib/date.js'
import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { statusLabels } from '../../data/model.js'

export default function CalendarCellPopover({
  anchor,
  room,
  typeName,
  date,
  bookings,
  blocks,
  canBook,
  canBlock,
  onBook,
  onBlock,
  onViewBooking,
  onClose,
}) {
  useI18n()
  const ref = useRef(null),
    titleId = useId()
  const close = useRef(onClose)
  const [position, setPosition] = useState(null)
  const blocked = room.condition === 'maintenance' || blocks.length > 0
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useLayoutEffect(() => {
    const bounds = anchor.getBoundingClientRect()
    const popup = ref.current.getBoundingClientRect()
    const top = bounds.top >= popup.height + 20 ? bounds.top - popup.height - 8 : bounds.bottom + 8
    setPosition({
      left: Math.max(
        12,
        Math.min(
          bounds.left + bounds.width / 2 - popup.width / 2,
          window.innerWidth - popup.width - 12,
        ),
      ),
      top: Math.max(12, Math.min(top, window.innerHeight - popup.height - 12)),
    })
  }, [anchor, bookings, blocks, typeName, room.name, room.condition, date, canBook, canBlock])
  useEffect(() => {
    const popup = ref.current
    ;(popup.querySelector('[data-cell-action]:not(:disabled)') || popup).focus({
      preventScroll: true,
    })
    function outside(event) {
      if (
        !popup.contains(event.target) &&
        !anchor.contains(event.target) &&
        !event.target.closest?.('.ari-day')
      )
        close.current()
    }
    function keydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close.current()
      }
    }
    function scroll(event) {
      if (event.target === window || !popup.contains(event.target)) close.current()
    }
    const resize = () => close.current()
    document.addEventListener('click', outside)
    document.addEventListener('keydown', keydown)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', resize)
    window.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('click', outside)
      document.removeEventListener('keydown', keydown)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', resize)
      window.removeEventListener('scroll', scroll, true)
      if (
        anchor.isConnected &&
        (popup.contains(document.activeElement) || document.activeElement === document.body)
      )
        anchor.focus({ preventScroll: true })
    }
  }, [anchor])
  return createPortal(
    <section
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="ari-cell-popover"
      style={{ ...position, visibility: position ? 'visible' : 'hidden' }}
    >
      <header>
        <div>
          <h2 id={titleId}>{room.name || `Phòng ${room.number || room.id}`}</h2>
          <p>
            {typeName} · {formatDate(date)}
          </p>
        </div>
        <button
          type="button"
          className="ari-cell-close"
          aria-label="Đóng thông tin ô lịch"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {bookings.map((booking) => (
        <button
          type="button"
          className="ari-cell-booking-info"
          data-cell-action=""
          key={booking.id}
          onClick={() => onViewBooking(booking.id)}
        >
          <strong>{booking.guest}</strong>
          <span>
            {booking.id} · {statusLabels[booking.status]}
          </span>
          <span>
            {formatDate(booking.checkIn)} – {formatDate(booking.checkOut)}
          </span>
          <span>Xem chi tiết đặt phòng</span>
        </button>
      ))}
      {room.condition === 'maintenance' && (
        <p className="ari-cell-status">{labelUi('Phòng đang bảo trì.')}</p>
      )}
      {blocks.map((block) => (
        <div className="ari-cell-block-info" key={block.id}>
          <strong>{labelUi('Đã khóa phòng')}</strong>
          <p>{block.reason}</p>
          <p>
            {formatDate(block.start)} – {formatDate(block.end)} {labelUi('(không gồm ngày cuối)')}
          </p>
        </div>
      ))}
      {!bookings.length && !blocked && (
        <>
          <p className="ari-cell-status">{labelUi('Phòng trống trong ngày đã chọn.')}</p>
          <div className="ari-cell-actions">
            <button
              type="button"
              className="ari-cell-book"
              data-cell-action=""
              disabled={!canBook}
              onClick={onBook}
            >
              <CalendarPlus size={16} aria-hidden="true" />
              {labelUi('Đặt phòng')}
            </button>
            <button
              type="button"
              className="ari-cell-lock"
              data-cell-action=""
              disabled={!canBlock}
              onClick={onBlock}
            >
              <LockKeyhole size={16} aria-hidden="true" />
              {labelUi('Khóa phòng')}
            </button>
          </div>
          {!canBook && !canBlock && (
            <p className="ari-cell-status">{labelUi('Bạn chỉ có quyền xem lịch.')}</p>
          )}
        </>
      )}
    </section>,
    document.body,
  )
}
