import { useEffect, useRef, useState } from 'react'
import { ChevronsRight, Info, Plus, Save, X } from 'lucide-react'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { formatDate, parseIsoDate } from '../../../../shared/lib/date.js'
import { decimalInput } from '../../../../shared/lib/number.js'
import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import LegacyOverlay from '../../components/LegacyOverlay.jsx'
import { addDays, money } from '../../data/model.js'
import { matrixWeekday, matrixWeekdays } from '../matrixPricing.js'
import { rateRangeError } from '../rateRange.js'
import './MatrixRatePricing.css'

const overlayStyle = {
  position: 'fixed',
  inset: 0,
  zIndex: 120,
  padding: 12,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'rgba(9,24,40,.55)',
}
const allWeekdays = matrixWeekdays.map(([day]) => day)

export default function MatrixRatePricing({
  types,
  days,
  selected,
  settings,
  blocked,
  requestPricing,
  planNames = {},
  onClose,
  onSaved,
}) {
  useI18n()
  const selectedTypes = types.filter((type) =>
    days.some((date) => selected.has(`${type.id}:${date}`)),
  )
  const initialTypes = selectedTypes.length ? selectedTypes : types
  const [advanced, setAdvanced] = useState(false)
  const [roomIds, setRoomIds] = useState(initialTypes.map((type) => type.id))
  const [roomScope, setRoomScope] = useState([
    ...new Set(initialTypes.map((type) => type.inventoryRoomTypeId || type.id)),
  ])
  const [ranges, setRanges] = useState([
    { id: 1, start: days[0], end: days.at(-1), weekdays: allWeekdays },
  ])
  const [adjustment, setAdjustment] = useState({ operation: 'set', unit: 'amount', value: '' })
  const [maskSelected, setMaskSelected] = useState(selected.size > 0)
  const [invalidDates, setInvalidDates] = useState({})
  const [working, setWorking] = useState(''),
    [error, setError] = useState('')
  const [preview, setPreview] = useState(null)
  const inFlight = useRef(false),
    active = useRef(true),
    nextRange = useRef(2),
    errorRef = useRef(null)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  const busy = Boolean(working)
  const groups = [...new Set(types.map((type) => type.inventoryRoomTypeId || type.id))].map(
    (id) => ({
      id,
      name:
        types.find((type) => (type.inventoryRoomTypeId || type.id) === id).roomName ||
        types.find((type) => type.id === id)?.name,
      plans: types.filter((type) => (type.inventoryRoomTypeId || type.id) === id),
    }),
  )
  const chosenGroups = groups.filter((group) => roomScope.includes(group.id))
  const roomValue = !chosenGroups.length
    ? ''
    : chosenGroups.length === 1
      ? chosenGroups[0].id
      : chosenGroups.length === groups.length
        ? 'all'
        : 'selected'
  function change() {
    setPreview(null)
    setError('')
  }
  function updateRange(id, patch) {
    setRanges((previous) =>
      previous.map((range) => (range.id === id ? { ...range, ...patch } : range)),
    )
    if (Object.hasOwn(patch, 'start') || Object.hasOwn(patch, 'end')) setMaskSelected(false)
    change()
  }
  function updateRooms(ids, updateScope = true) {
    setRoomIds(ids)
    if (updateScope)
      setRoomScope([
        ...new Set(
          types
            .filter((type) => ids.includes(type.id))
            .map((type) => type.inventoryRoomTypeId || type.id),
        ),
      ])
    setMaskSelected(false)
    change()
  }
  function toggleRoom(id) {
    updateRooms(roomIds.includes(id) ? roomIds.filter((key) => key !== id) : [...roomIds, id])
  }
  function updateAdjustment(patch) {
    setAdjustment((previous) => ({
      ...previous,
      ...patch,
      ...(patch.operation === 'set' ? { unit: 'amount' } : {}),
    }))
    change()
  }
  function input() {
    if (
      !roomIds.length ||
      roomIds.some((id) => !types.some((type) => type.id === id && type.active !== false))
    )
      throw new Error('Chọn ít nhất một loại phòng và gói giá hợp lệ.')
    if (Object.values(invalidDates).some(Boolean)) throw new Error('Ngày không hợp lệ.')
    const normalized = ranges.map((range) => {
      if (![range.start, range.end].every((value) => Number.isFinite(parseIsoDate(value))))
        throw new Error('Chọn đủ ngày bắt đầu và ngày kết thúc hợp lệ.')
      const end = addDays(range.end, 1)
      const issue = rateRangeError({ start: range.start, end })
      if (issue) throw new Error(issue)
      if (!range.weekdays.length)
        throw new Error('Chọn ít nhất một thứ trong tuần cho mỗi khoảng ngày.')
      return { start: range.start, end, weekdays: range.weekdays }
    })
    const dates = new Set()
    for (const range of normalized)
      for (let date = range.start; date < range.end; date = addDays(date, 1))
        if (range.weekdays.includes(matrixWeekday(date))) dates.add(date)
    if (!dates.size || dates.size > 366 || dates.size * roomIds.length > 10000)
      throw new Error('Chọn từ 1 đến 366 ngày áp dụng, tối đa 10.000 ô giá.')
    const cells = maskSelected
      ? types.flatMap((type) =>
          roomIds.includes(type.id)
            ? days
                .filter((date) => dates.has(date) && selected.has(`${type.id}:${date}`))
                .map((date) => ({ roomTypeId: type.id, date }))
            : [],
        )
      : null
    if (cells && !cells.length) throw new Error('Không có ô đã chọn khớp các thứ và khoảng ngày.')
    return {
      targetIds: [...roomIds].sort(),
      ranges: normalized,
      cells,
      adjustment: { ...adjustment, value: decimalInput(adjustment.value, { min: '0.0001' }) },
    }
  }
  async function prepare(event) {
    event.preventDefault()
    if (inFlight.current || blocked) return
    let body
    try {
      body = input()
    } catch (failure) {
      setError(failure.message)
      return
    }
    inFlight.current = true
    setWorking('preview')
    setError('')
    try {
      const result = await requestPricing('/rates/bulk/preview', { method: 'POST', body })
      if (!result.revision || !result.changes?.length)
        throw new Error('Bản xem trước chưa hợp lệ. Tải lại và thử lại.')
      if (active.current) setPreview({ input: body, ...result })
    } catch (failure) {
      if (active.current) {
        setPreview(null)
        setError(failure.message)
      }
    } finally {
      inFlight.current = false
      if (active.current) setWorking('')
    }
  }
  async function save() {
    if (inFlight.current || blocked || !preview) return
    inFlight.current = true
    setWorking('save')
    setError('')
    try {
      const result = await requestPricing('/rates/bulk', {
        method: 'PUT',
        body: { input: preview.input, revision: preview.revision, confirm: true },
      })
      if (active.current) onSaved(result, preview.changes)
    } catch (failure) {
      if (active.current) {
        setPreview(null)
        setError(
          failure.message + ' Hãy xem trước lại để kiểm tra giá hiện tại trước khi lưu tiếp.',
        )
      }
    } finally {
      inFlight.current = false
      if (active.current) setWorking('')
    }
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }
  const field = (name, children, className = '') => (
    <div className={`matrix-quick-field ${className}`}>
      <span className="matrix-quick-label">{labelUi(name)}</span>
      <div>{children}</div>
    </div>
  )
  const adjustmentFields = (
    <div className="matrix-quick-adjustment">
      <select
        aria-label="Cách điều chỉnh"
        value={adjustment.operation}
        onChange={(event) => updateAdjustment({ operation: event.target.value })}
      >
        <option value="set">{labelUi('Giá trị')}</option>
        <option value="increase">{labelUi('Tăng')}</option>
        <option value="decrease">{labelUi('Giảm')}</option>
      </select>
      {adjustment.operation !== 'set' && (
        <select
          aria-label="Đơn vị điều chỉnh"
          value={adjustment.unit}
          onChange={(event) => updateAdjustment({ unit: event.target.value })}
        >
          <option value="amount">{settings.currency}</option>
          <option value="percent">%</option>
        </select>
      )}
      <input
        aria-label="Giá trị điều chỉnh"
        type="text"
        inputMode="decimal"
        required
        maxLength={20}
        pattern="[0-9]{1,15}([.][0-9]{1,4})?"
        placeholder="0"
        value={adjustment.value}
        onChange={(event) => updateAdjustment({ value: event.target.value })}
      />
    </div>
  )
  function dateFields(range, index) {
    return (
      <div className="matrix-quick-range" key={range.id}>
        {field(
          'Thời gian',
          <div className="matrix-quick-dates">
            <DateInput
              required
              aria-label={`Từ ngày ${index + 1}`}
              value={range.start}
              onChange={(start) => updateRange(range.id, { start })}
              onValidityChange={(valid) =>
                setInvalidDates((old) => ({ ...old, [`${range.id}-start`]: !valid }))
              }
            />
            <DateInput
              required
              aria-label={`Đến ngày ${index + 1} (bao gồm)`}
              min={range.start}
              value={range.end}
              onChange={(end) => updateRange(range.id, { end })}
              onValidityChange={(valid) =>
                setInvalidDates((old) => ({ ...old, [`${range.id}-end`]: !valid }))
              }
            />
            {advanced && ranges.length > 1 && (
              <button
                type="button"
                className="matrix-quick-remove"
                aria-label={`Xóa khoảng ngày ${index + 1}`}
                onClick={() => {
                  setRanges((previous) => previous.filter((row) => row.id !== range.id))
                  setInvalidDates((previous) =>
                    Object.fromEntries(
                      Object.entries(previous).filter(([key]) => !key.startsWith(`${range.id}-`)),
                    ),
                  )
                  change()
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>,
        )}
        {field(
          advanced ? '' : 'Ngày trong tuần',
          <div className="matrix-quick-weekdays">
            {matrixWeekdays.map(([day, name]) => (
              <label key={day}>
                <input
                  type="checkbox"
                  aria-label={`${name} · khoảng ${index + 1}`}
                  checked={range.weekdays.includes(day)}
                  onChange={(event) =>
                    updateRange(range.id, {
                      weekdays: event.target.checked
                        ? [...range.weekdays, day]
                        : range.weekdays.filter((value) => value !== day),
                    })
                  }
                />
                {labelUi(day === 7 ? 'CN' : `T${day + 1}`)}
              </label>
            ))}
          </div>,
        )}
      </div>
    )
  }
  return (
    <LegacyOverlay title="Nhập nhanh giá và rate plan" modal style={overlayStyle} onClose={close}>
      <section
        className={`matrix-pricing-dialog matrix-quick-dialog${advanced ? ' is-advanced' : ''}`}
      >
        <header className="matrix-pricing-header">
          <h2>
            <Info size={16} aria-hidden="true" />
            {labelUi('Nhập nhanh')}
          </h2>
          <button type="button" aria-label="Đóng nhập nhanh" disabled={busy} onClick={close}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <form onSubmit={prepare}>
          <div className="matrix-pricing-body">
            <fieldset disabled={busy || blocked}>
              {field(
                'Kiểu giá trị',
                <select aria-label="Kiểu giá trị" value="rates" onChange={() => {}}>
                  <option value="rates">{labelUi('Giá bán (Rates)')}</option>
                </select>,
              )}
              {!advanced && (
                <>
                  {field(
                    'Loại phòng',
                    <select
                      aria-label="Loại phòng nhập nhanh"
                      value={roomValue}
                      onChange={(event) =>
                        updateRooms(
                          event.target.value === 'all'
                            ? types.map((type) => type.id)
                            : groups
                                .find((group) => group.id === event.target.value)
                                .plans.map((plan) => plan.id),
                        )
                      }
                    >
                      <option value="" disabled>
                        {labelUi('Chọn phòng')}
                      </option>
                      {roomValue === 'selected' && (
                        <option value="selected" disabled>
                          {labelUi('Các loại phòng đã chọn')}
                        </option>
                      )}
                      <option value="all">{labelUi('Tất cả loại phòng')}</option>
                      {groups.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                        </option>
                      ))}
                    </select>,
                  )}
                  {field(
                    'Gói giá hiện có',
                    <select
                      aria-label="Gói giá nhập nhanh"
                      value={roomIds.length === 1 ? roomIds[0] : 'all'}
                      onChange={(event) =>
                        updateRooms(
                          event.target.value === 'all'
                            ? chosenGroups.flatMap((group) => group.plans.map((plan) => plan.id))
                            : [event.target.value],
                          false,
                        )
                      }
                    >
                      <option value="all">{labelUi('Tất cả gói giá của phòng đã chọn')}</option>
                      {chosenGroups.flatMap((group) =>
                        group.plans.map((plan) => (
                          <option value={plan.id} key={plan.id}>
                            {plan.planName || planNames[plan.id] || 'Giá trực tiếp mặc định'}
                            {chosenGroups.length > 1 ? ` · ${group.name}` : ''}
                          </option>
                        )),
                      )}
                    </select>,
                  )}
                </>
              )}
              {advanced && field('Điều chỉnh', adjustmentFields)}
              <div className="matrix-quick-ranges">{ranges.map(dateFields)}</div>
              {advanced && (
                <div className="matrix-quick-add">
                  <button
                    type="button"
                    disabled={ranges.length >= 12}
                    onClick={() => {
                      setRanges((old) => [
                        ...old,
                        { id: nextRange.current++, start: '', end: '', weekdays: allWeekdays },
                      ])
                      change()
                    }}
                  >
                    <Plus size={14} aria-hidden="true" />
                    {labelUi('Thêm ngày')}
                  </button>
                </div>
              )}
              {!advanced && field('Điều chỉnh', adjustmentFields)}
              {advanced &&
                field(
                  'Loại phòng',
                  <div className="matrix-quick-plan-tree">
                    <label className="matrix-quick-select-all">
                      <input
                        type="checkbox"
                        checked={roomIds.length === types.length}
                        onChange={(event) =>
                          updateRooms(event.target.checked ? types.map((type) => type.id) : [])
                        }
                      />
                      {labelUi('Chọn tất cả')}
                    </label>
                    <div className="matrix-quick-plan-list">
                      {groups.map((type) => (
                        <div className="matrix-quick-plan-group" key={type.id}>
                          <label>
                            <input
                              type="checkbox"
                              checked={type.plans.every((plan) => roomIds.includes(plan.id))}
                              onChange={(event) =>
                                updateRooms(
                                  event.target.checked
                                    ? [
                                        ...new Set([
                                          ...roomIds,
                                          ...type.plans.map((plan) => plan.id),
                                        ]),
                                      ]
                                    : roomIds.filter(
                                        (id) => !type.plans.some((plan) => plan.id === id),
                                      ),
                                )
                              }
                            />
                            <strong>{type.name}</strong>
                          </label>
                          {type.plans.map((plan) => (
                            <label key={plan.id} className="matrix-quick-plan-child">
                              <input
                                type="checkbox"
                                checked={roomIds.includes(plan.id)}
                                onChange={() => toggleRoom(plan.id)}
                              />
                              {plan.planName || planNames[plan.id] || 'WALK IN'}
                            </label>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>,
                  'matrix-quick-targets',
                )}
            </fieldset>
            <p className="matrix-quick-scope">
              {labelUi(
                maskSelected
                  ? 'Áp dụng trong các ô đã chọn trên ma trận.'
                  : 'Áp dụng theo phòng, ngày và thứ đã chọn trong form.',
              )}{' '}
              {labelUi('Ngày kết thúc được tính vào phạm vi; giữ nguyên dừng bán.')}
            </p>
            {error && (
              <p className="matrix-pricing-error" ref={errorRef} tabIndex={-1} role="alert">
                {error}
              </p>
            )}
            {blocked && (
              <p className="matrix-pricing-error" role="status">
                {labelUi('Dữ liệu đang tải hoặc chưa hợp lệ. Tải lại ma trận trước khi thiết lập.')}
              </p>
            )}
            {preview && (
              <section className="matrix-pricing-preview" aria-label="Xem trước giá ma trận">
                <h3>
                  {labelUi('Xem trước thay đổi')} · {preview.changes.length} {labelUi('ô giá')} ·{' '}
                  {preview.currency}
                </h3>
                <div className="matrix-quick-preview-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{labelUi('Phòng / ngày')}</th>
                        <th>{labelUi('Giá hiện tại')}</th>
                        <th>{labelUi('Giá mới')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.changes.slice(0, 80).map((row) => (
                        <tr key={row.roomTypeId + row.date}>
                          <td>
                            {row.roomTypeName}
                            <small>
                              {formatDate(row.date)}
                              {row.stopSell ? ` · ${labelUi('Đang dừng bán')}` : ''}
                            </small>
                          </td>
                          <td>{money(row.price, preview.currency)}</td>
                          <td>{money(row.nextPrice, preview.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.changes.length > 80 && (
                  <p>
                    {labelUi('Hiển thị 80 ô đầu tiên. Xác nhận sẽ áp dụng toàn bộ số ô nêu trên.')}
                  </p>
                )}
                <p>{labelUi('Lưu giá tại PMS. Chưa xác nhận giao nhận tại OTA.')}</p>
              </section>
            )}
          </div>
          <footer className="matrix-pricing-footer">
            <button
              type="button"
              className="matrix-quick-advanced"
              disabled={busy}
              onClick={() => {
                if (advanced && ranges.length > 1) {
                  setError('Giữ lại một khoảng ngày trước khi chuyển về nhập nhanh.')
                  return
                }
                setAdvanced(!advanced)
                change()
              }}
            >
              <ChevronsRight size={16} aria-hidden="true" />
              {labelUi(advanced ? 'Cơ bản' : 'Nâng cao')}
            </button>
            <button type="button" disabled={busy} onClick={close}>
              <X size={15} aria-hidden="true" />
              {labelUi('Hủy')}
            </button>
            {preview ? (
              <button type="button" className="primary" disabled={busy || blocked} onClick={save}>
                <Save size={16} aria-hidden="true" />
                {labelUi(working === 'save' ? 'Đang lưu…' : 'Xác nhận lưu giá')}
              </button>
            ) : (
              <button type="submit" className="primary" disabled={busy || blocked}>
                <Save size={16} aria-hidden="true" />
                {labelUi(working === 'preview' ? 'Đang kiểm tra…' : 'Lưu')}
              </button>
            )}
          </footer>
        </form>
      </section>
    </LegacyOverlay>
  )
}
