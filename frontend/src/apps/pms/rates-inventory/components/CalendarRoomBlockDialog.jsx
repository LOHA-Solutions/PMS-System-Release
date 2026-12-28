import { useRef, useState } from 'react'
import FormDialog from '../../components/FormDialog.jsx'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { formatDate } from '../../../../shared/lib/date.js'
import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { usePms } from '../../data/usePms.js'
import { addDays } from '../../data/model.js'
import { rateRangeError } from '../rateRange.js'
import { roomBlocksInRange, roomBookingsInRange } from '../calendarCell.js'

export default function CalendarRoomBlockDialog({ roomId, date, onClose, onSaved }) {
  useI18n()
  const { rooms, bookings, roomBlocks, access, addBlock } = usePms()
  const room = rooms.find((row) => String(row.id) === String(roomId) && row.active !== false)
  const [range, setRange] = useState({ start: date, end: addDays(date, 1) })
  const [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [startValid, setStartValid] = useState(true),
    [endValid, setEndValid] = useState(true)
  const inFlight = useRef(false)
  const writable = access('settings.write', 'ARI_MANAGEMENT', true).allowed
  async function save(event) {
    event.preventDefault()
    if (inFlight.current || !writable || !room) return
    const issue = !startValid || !endValid ? 'Ngày không hợp lệ.' : rateRangeError(range)
    if (issue || !reason.trim()) {
      setError(issue || 'Vui lòng nhập lý do khóa phòng.')
      return
    }
    if (roomBookingsInRange(room, bookings, range.start, range.end).length) {
      setError('Phòng đã có đặt chỗ trong khoảng cần khóa.')
      return
    }
    if (
      room.condition === 'maintenance' ||
      roomBlocksInRange(room, roomBlocks, range.start, range.end).length
    ) {
      setError('Phòng đã bị khóa hoặc đang bảo trì trong khoảng này.')
      return
    }
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await addBlock({ room: String(room.number || room.id), ...range, reason: reason.trim() })
      onSaved({ roomName: room.name || `Phòng ${room.number || room.id}`, ...range })
    } catch (err) {
      setError(err.message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return (
    <FormDialog
      title={labelUi('Khóa phòng từ lịch đặt phòng')}
      busy={busy}
      error={error}
      onClose={onClose}
    >
      <form className="ari-room-block-form" onSubmit={save}>
        <p>
          <strong>{room?.name || `Phòng ${roomId}`}</strong> · {formatDate(date)}
        </p>
        {(!writable || !room) && (
          <p role="alert">
            {!room ? 'Phòng không còn hoạt động.' : 'Bạn không có quyền khóa phòng.'}
          </p>
        )}
        <fieldset disabled={busy || !writable || !room}>
          <label>
            {labelUi('Từ ngày')}
            <DateInput
              required
              aria-label="Khóa phòng từ ngày"
              value={range.start}
              onChange={(start) => setRange((previous) => ({ ...previous, start }))}
              onValidityChange={setStartValid}
            />
          </label>
          <label>
            {labelUi('Đến ngày (không gồm)')}
            <DateInput
              required
              aria-label="Khóa phòng đến ngày (không gồm)"
              min={range.start}
              value={range.end}
              onChange={(end) => setRange((previous) => ({ ...previous, end }))}
              onValidityChange={setEndValid}
            />
          </label>
          <label>
            {labelUi('Lý do khóa phòng')}
            <textarea
              aria-label="Lý do khóa phòng"
              required
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={labelUi('Ví dụ: bảo trì hoặc sửa chữa')}
            />
          </label>
          <p>
            {labelUi(
              'Ngày kết thúc không nằm trong khoảng khóa. Phòng có đặt chỗ sẽ không thể khóa.',
            )}
          </p>
          <div className="ari-block-form-actions">
            <button type="button" onClick={onClose}>
              {labelUi('Hủy')}
            </button>
            <button type="submit" className="ari-cell-lock">
              {busy ? labelUi('Đang lưu...') : labelUi('Xác nhận khóa phòng')}
            </button>
          </div>
        </fieldset>
      </form>
    </FormDialog>
  )
}
