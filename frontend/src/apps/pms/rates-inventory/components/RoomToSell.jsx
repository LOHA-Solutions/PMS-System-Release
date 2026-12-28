import { useRef, useState } from 'react'
import { useI18n } from '../../../../shared/i18n/useI18n.js'
import { formatDate } from '../../../../shared/lib/date.js'
import './RoomToSell.css'

const weekdays = [
  [1, 'T2'],
  [2, 'T3'],
  [3, 'T4'],
  [4, 'T5'],
  [5, 'T6'],
  [6, 'T7'],
  [0, 'CN'],
]
const keyFor = (typeId, date) => `${typeId}:${date}`
const weekdayFor = (date) => new Date(`${date}T00:00:00Z`).getUTCDay()

export default function RoomToSell(props) {
  const { types, days, tenantId, userId, authGeneration } = props
  // Draft selection and pending feedback belong to one hotel, user and visible range.
  return (
    <RoomToSellEditor
      key={JSON.stringify([tenantId, userId, authGeneration, types.map((type) => type.id), days])}
      {...props}
    />
  )
}

function RoomToSellEditor({
  types,
  days,
  availability,
  writable,
  loading,
  loadError,
  onSave,
  onReload,
  onBusyChange,
}) {
  useI18n()
  const [selected, setSelected] = useState(new Set())
  const [weekdaysOn, setWeekdaysOn] = useState(new Set(weekdays.map(([day]) => day)))
  const [operation, setOperation] = useState('set')
  const [amount, setAmount] = useState('0')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const inFlight = useRef(false)
  const stock = new Map(availability.map((row) => [keyFor(row.roomTypeId, row.date), row]))
  const eligible = (typeId, date) =>
    weekdaysOn.has(weekdayFor(date)) && stock.has(keyFor(typeId, date))
  const cells = types.flatMap((type) =>
    days
      .filter((date) => selected.has(keyFor(type.id, date)) && eligible(type.id, date))
      .map((date) => {
        const row = stock.get(keyFor(type.id, date))
        return {
          roomTypeId: type.id,
          date,
          expectedAvailable: row.roomsToSell ?? row.physicalAvailable,
        }
      }),
  )
  const blocked = busy || loading || Boolean(loadError) || !writable
  function toggleKeys(keys) {
    setError('')
    setNotice('')
    setSelected((previous) => {
      const next = new Set(previous)
      const remove = keys.every((key) => next.has(key))
      keys.forEach((key) => (remove ? next.delete(key) : next.add(key)))
      return next
    })
  }
  async function save(clear) {
    if (inFlight.current || blocked || !cells.length) return
    const value = operation === 'reset' ? 0 : Number(amount)
    if (
      operation !== 'reset' &&
      (!/^\d+$/.test(amount) || !Number.isSafeInteger(value) || value > 1_000_000)
    ) {
      setError('Số phòng phải là số nguyên không âm.')
      return
    }
    inFlight.current = true
    setBusy(true)
    onBusyChange(true)
    setError('')
    setNotice('')
    try {
      const result = await onSave({ cells, operation, amount: value })
      if (clear) setSelected(new Set())
      setNotice(
        `Đã lưu ${result.savedCells} ô Room to Sell tại PMS. ${result.channelSync?.message || 'Chưa xác minh giao nhận tại OTA.'}`,
      )
    } catch (err) {
      setError(err.message)
    } finally {
      inFlight.current = false
      setBusy(false)
      onBusyChange(false)
      onReload()
    }
  }
  return (
    <section className="domain-panel room-to-sell" aria-label="Room to Sell">
      <div className="rates-section-heading">
        <div>
          <h2>Room to Sell · Số phòng mở bán OTA</h2>
          <p>
            Chọn ô, hàng loại phòng hoặc cột ngày để điều chỉnh tồn bán dùng chung cho các rate
            plan.
          </p>
        </div>
        <button
          type="button"
          disabled={blocked || !types.length || !days.length}
          onClick={() =>
            toggleKeys(
              types.flatMap((type) =>
                days.filter((date) => eligible(type.id, date)).map((date) => keyFor(type.id, date)),
              ),
            )
          }
        >
          Chọn / bỏ chọn tất cả
        </button>
      </div>
      <div className="room-to-sell-controls">
        <fieldset disabled={busy} className="room-to-sell-weekdays">
          <legend>Ngày trong tuần</legend>
          {weekdays.map(([day, label]) => (
            <label key={day}>
              <input
                type="checkbox"
                checked={weekdaysOn.has(day)}
                onChange={() => {
                  setWeekdaysOn((previous) => {
                    const next = new Set(previous)
                    if (next.has(day)) next.delete(day)
                    else next.add(day)
                    return next
                  })
                  setError('')
                  setNotice('')
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <div className="room-to-sell-adjust">
          <label>
            Cách điều chỉnh
            <select
              aria-label="Cách điều chỉnh Room to Sell"
              disabled={blocked}
              value={operation}
              onChange={(event) => {
                setOperation(event.target.value)
                setError('')
                setNotice('')
              }}
            >
              <option value="set">Đặt thành</option>
              <option value="increase">Tăng thêm</option>
              <option value="decrease">Giảm bớt</option>
              <option value="reset">Khôi phục theo tồn thực tế</option>
            </select>
          </label>
          <label>
            Số phòng
            <input
              type="number"
              aria-label="Số phòng mở bán"
              min="0"
              max="1000000"
              step="1"
              value={amount}
              disabled={blocked || operation === 'reset'}
              onChange={(event) => {
                setAmount(event.target.value)
                setError('')
                setNotice('')
              }}
            />
          </label>
          <button
            type="button"
            disabled={busy || !selected.size}
            onClick={() => {
              setSelected(new Set())
              setError('')
              setNotice('')
            }}
          >
            Bỏ chọn ngày
          </button>
          <button type="button" disabled={blocked || !cells.length} onClick={() => save(false)}>
            {busy ? 'Đang lưu...' : 'Lưu'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={blocked || !cells.length}
            onClick={() => save(true)}
          >
            Lưu và bỏ chọn
          </button>
        </div>
      </div>
      <p className="room-to-sell-hint" role="status">
        Đã chọn {cells.length} ô theo bộ lọc thứ trong tuần. Đơn vị: phòng.
      </p>
      <p className="room-to-sell-hint">
        Đặt 0 để ngừng cấp tồn OTA. Booking mới sẽ trừ tồn bán; đặt phòng trực tiếp vẫn dùng phòng
        trống thực tế. Trạng thái dừng bán được quản lý riêng trong bảng giá.
      </p>
      {error && (
        <p className="domain-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rates-notice is-success" role="status">
          {notice}
        </p>
      )}
      {loading ? (
        <p className="rates-empty" role="status">
          Đang tải tồn phòng...
        </p>
      ) : (
        !loadError && (
          <div
            className="rates-scroll room-to-sell-scroll"
            tabIndex={0}
            role="region"
            aria-label="Lịch Room to Sell"
          >
            <table
              className="room-to-sell-table"
              style={{ '--room-to-sell-day-count': days.length }}
            >
              <colgroup>
                <col className="room-to-sell-label-column" />
                {days.map((date) => (
                  <col key={date} className="room-to-sell-day-column" />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Loại phòng</th>
                  {days.map((date) => (
                    <th
                      scope="col"
                      key={date}
                      className={
                        weekdayFor(date) === 0 || weekdayFor(date) === 6 ? 'is-weekend' : ''
                      }
                    >
                      <button
                        type="button"
                        disabled={blocked || !weekdaysOn.has(weekdayFor(date))}
                        aria-label={`Chọn ngày ${formatDate(date)}`}
                        onClick={() =>
                          toggleKeys(
                            types
                              .filter((type) => eligible(type.id, date))
                              .map((type) => keyFor(type.id, date)),
                          )
                        }
                      >
                        {formatDate(date).slice(0, 5)}
                        <small>{weekdays.find(([day]) => day === weekdayFor(date))[1]}</small>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {types.map((type) => (
                  <tr key={type.id}>
                    <th scope="row">
                      <button
                        type="button"
                        disabled={blocked}
                        aria-label={`Chọn loại phòng ${type.name}`}
                        onClick={() =>
                          toggleKeys(
                            days
                              .filter((date) => eligible(type.id, date))
                              .map((date) => keyFor(type.id, date)),
                          )
                        }
                      >
                        {type.name}
                      </button>
                    </th>
                    {days.map((date) => {
                      const key = keyFor(type.id, date),
                        row = stock.get(key)
                      const count = row?.roomsToSell ?? row?.physicalAvailable
                      const isSelected = selected.has(key) && eligible(type.id, date)
                      return (
                        <td
                          key={date}
                          className={`${count === 0 ? 'is-empty' : 'is-available'}${isSelected ? ' is-selected' : ''}`}
                        >
                          <button
                            type="button"
                            disabled={blocked || !eligible(type.id, date)}
                            aria-pressed={isSelected}
                            aria-label={`${type.name}, ${formatDate(date)}, ${count ?? 'chưa rõ'} phòng bán`}
                            title={`Phòng trống thực tế: ${row?.physicalAvailable ?? '—'} · Giữ lại: ${row?.withheld ?? 0}${row?.stopSell ? ' · Giá trực tiếp đang dừng bán' : ''}`}
                            onClick={() => toggleKeys([key])}
                          >
                            {count ?? '—'}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!types.length && <p className="rates-empty">Chưa có loại phòng đang hoạt động.</p>}
          </div>
        )
      )}
    </section>
  )
}
