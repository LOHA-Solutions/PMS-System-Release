import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarDays, Eye, Save, X } from 'lucide-react'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { addDays } from '../../../pms/data/model.js'
import LegacyOverlay from '../../../pms/components/LegacyOverlay.jsx'
import { channexMoney, channexToday, dateLabel, environmentLabel } from '../presentation.js'
import { rateScheduleChanges, rateScheduleRangeError, scheduleWeekdays } from '../rateSchedule.js'
import { useChannexQuery } from '../useChannexQuery.js'
import { DataState } from './RemoteData.jsx'
import '../pages/ManagerChannex.css'
import '../ChannexSurface.css'
import { previewPrice } from '../../../pms/channel-manager/mappingWorkspace.js'
import './RatePlanPricing.css'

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

export default function RatePlanPricing({
  account,
  property,
  plan,
  requestPricing,
  onClose,
  onSaved,
}) {
  useI18n()
  const today = channexToday(property.timezone)
  const [range, setRange] = useState({ start: today, end: addDays(today, 7) })
  const { start, end } = range
  const [mode, setMode] = useState('daily')
  const [draft, setDraft] = useState({ key: '', daily: {}, weekly: {} })
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [needsReload, setNeedsReload] = useState(false)
  const [startValid, setStartValid] = useState(true),
    [endValid, setEndValid] = useState(true)
  const working = useRef(false),
    mounted = useRef(true),
    errorRef = useRef(null)
  const rangeError =
    !startValid || !endValid ? 'Ngày không hợp lệ.' : rateScheduleRangeError(range, today)
  const scope = { environment: account.environment, propertyId: property.id, ...range }
  const path = `/channels/rate-plans/${encodeURIComponent(plan.id)}/prices`
  const queryPath = rangeError
    ? ''
    : path +
      '?' +
      new URLSearchParams({
        environment: account.environment,
        propertyId: property.id,
        start,
        end,
      })
  const request = useCallback(
    () => (queryPath ? requestPricing(queryPath) : Promise.resolve({ prices: [] })),
    [requestPricing, queryPath],
  )
  const query = useChannexQuery(request, 'prices')
  const data = query.data
  const key = JSON.stringify([scope, data?.revision])
  const current = draft.key === key ? draft : { daily: {}, weekly: {} }
  const fingerprint = JSON.stringify([key, mode, current])
  const shownPreview = preview?.key === fingerprint ? preview : null
  const blocked =
    busy ||
    needsReload ||
    Boolean(rangeError) ||
    query.loading ||
    Boolean(query.error) ||
    !data?.revision
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  const close = () => {
    if (!working.current) onClose()
  }
  function updateRange(field, value) {
    setRange((previous) => ({ ...previous, [field]: value }))
    setPreview(null)
    setError('')
  }
  function reload() {
    setDraft({ key: '', daily: {}, weekly: {} })
    setPreview(null)
    setError('')
    setNeedsReload(false)
    query.refresh()
  }
  function update(group, field, value) {
    setDraft({ key, ...current, [group]: { ...current[group], [field]: value } })
    setPreview(null)
    setError('')
  }
  function prepare(event) {
    event.preventDefault()
    if (blocked || working.current) return
    try {
      const changes = rateScheduleChanges(mode, current.daily, current.weekly, data.prices)
      setPreview({ key: fingerprint, ...changes })
      setError('')
    } catch (failure) {
      setPreview(null)
      setError(failure.message)
    }
  }
  async function save() {
    if (working.current || blocked || !shownPreview) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      const result = await requestPricing(path, {
        method: 'PUT',
        body: {
          ...scope,
          revision: data.revision,
          mode,
          prices: shownPreview.prices,
          confirm: true,
        },
      })
      if (mounted.current) {
        const status =
          result.syncStatus === 'reconciliation_required'
            ? 'Chờ đối chiếu booking/tồn phòng trước khi gửi ARI.'
            : result.syncStatus === 'paused'
              ? 'Kết nối đang tạm dừng; giá chưa được gửi.'
              : 'Đang chờ worker gửi ARI; chưa xác minh giao nhận tại OTA.'
        onSaved(
          result.savedDays
            ? `Đã lưu giá ${result.savedDays} ngày trong PMS. ${status}`
            : 'Giá không thay đổi; không tạo lượt đồng bộ mới.',
        )
      }
    } catch (failure) {
      if (mounted.current) {
        setError(
          (failure.message || 'Chưa lưu được giá.') +
            ' Tải lại giá để kiểm tra trước khi lưu tiếp.',
        )
        setPreview(null)
        setNeedsReload(true)
      }
    } finally {
      working.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <div className="channex-surface channex-pricing-host">
      <LegacyOverlay
        modal
        title={labelUi('Thiết lập giá rate plan')}
        onClose={close}
        style={overlayStyle}
      >
        <div className="channex-editor channex-rate-pricing">
          <div className="channex-editor-heading">
            <span className="channex-editor-icon">
              <CalendarDays size={21} aria-hidden="true" />
            </span>
            <div>
              <h2>{labelUi('Thiết lập giá rate plan')}</h2>
              <p>
                {plan.name} · {property.name} · {environmentLabel(account.environment)}
              </p>
            </div>
            <button
              type="button"
              className="manager-icon-button"
              aria-label={labelUi('Đóng thiết lập giá')}
              disabled={busy}
              onClick={close}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <form onSubmit={prepare}>
            <details className="channex-editor-hint channex-pricing-help">
              <summary>{labelUi('Giá PMS và đồng bộ Channex')}</summary>
              <p>
                {labelUi(
                  'Giá được lưu tại PMS và dùng chung với lịch giá hằng ngày của nguồn giá đã ghép. Mỗi rate plan có thể có giá riêng; trạng thái dừng bán được giữ nguyên. Xác nhận lưu sẽ xếp hàng gửi Channex khi đã đủ điều kiện.',
                )}
              </p>
            </details>
            <fieldset disabled={busy} className="channex-editor-fields">
              <div className="channex-editor-grid">
                <label>
                  {labelUi('Từ ngày')}
                  <DateInput
                    required
                    aria-label={labelUi('Giá từ ngày')}
                    min={today}
                    max={addDays(today, 729)}
                    value={range.start}
                    onValidityChange={setStartValid}
                    onChange={(value) => updateRange('start', value)}
                  />
                </label>
                <label>
                  {labelUi('Đến ngày (không gồm ngày này)')}
                  <DateInput
                    required
                    aria-label={labelUi('Giá đến ngày')}
                    min={today}
                    max={addDays(today, 730)}
                    value={range.end}
                    onValidityChange={setEndValid}
                    onChange={(value) => updateRange('end', value)}
                  />
                </label>
              </div>
              {rangeError && (
                <p className="channex-editor-error" role="alert">
                  {labelUi(rangeError)}
                </p>
              )}
              <div
                className="channex-actions channex-pricing-mode"
                role="group"
                aria-label={labelUi('Cách thiết lập giá')}
              >
                {['daily', 'weekly'].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`manager-button ${mode === value ? 'manager-button-primary' : ''}`}
                    aria-pressed={mode === value}
                    onClick={() => {
                      setMode(value)
                      setPreview(null)
                    }}
                  >
                    {labelUi(value === 'daily' ? 'Theo ngày' : 'Theo tuần')}
                  </button>
                ))}
              </div>
              <DataState query={query} label="giá PMS của gói đã ghép">
                {data?.revision && (
                  <>
                    <div className="channex-pricing-summary">
                      <strong>{data.roomTypeName}</strong>
                      <span>{data.currency}</span>
                      <span>{data.timezone}</span>
                    </div>
                    <p className="channex-channel-note">
                      {labelUi('Giá gửi Channex = giá PMS × (1 + điều chỉnh)')} ·{' '}
                      {data.adjustmentPercent || 0}%.{' '}
                      {labelUi('Phần trăm được PMS áp dụng khi gửi, giá gốc PMS được giữ nguyên.')}
                    </p>
                    {mode === 'daily' ? (
                      <div className="channex-rate-pricing-table">
                        <table className="manager-table channex-table channex-pricing-values">
                          <colgroup>
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                          </colgroup>
                          <thead>
                            <tr>
                              <th>{labelUi('Ngày')}</th>
                              <th>{labelUi('Giá hiện tại')}</th>
                              <th>{labelUi('Giá mới')}</th>
                              <th>{labelUi('Giá dự kiến gửi Channex')}</th>
                              <th>{labelUi('Bán phòng')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.prices.map((row) => (
                              <tr key={row.date}>
                                <td>{dateLabel(row.date)}</td>
                                <td>{channexMoney(row.price, data.currency)}</td>
                                <td>
                                  <input
                                    aria-label={`Giá ngày ${row.date}`}
                                    type="text"
                                    inputMode="decimal"
                                    maxLength={20}
                                    value={current.daily[row.date] ?? ''}
                                    placeholder={labelUi('Giữ giá hiện tại')}
                                    onChange={(event) =>
                                      update('daily', row.date, event.target.value)
                                    }
                                  />
                                </td>
                                <td>
                                  {channexMoney(
                                    previewPrice(
                                      current.daily[row.date] || row.price,
                                      data.adjustmentPercent || 0,
                                    ),
                                    data.currency,
                                  )}
                                </td>
                                <td>
                                  <span
                                    className={`channex-pricing-status ${row.stopSell ? 'is-stopped' : ''}`}
                                  >
                                    {labelUi(row.stopSell ? 'Dừng bán' : 'Mở bán')}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <>
                        <p className="channex-channel-note">
                          {labelUi(
                            'Giá mỗi đêm theo thứ, lặp trong khoảng ngày đã chọn. Để trống một thứ để giữ nguyên giá; không phải giá trọn gói 7 đêm.',
                          )}
                        </p>
                        <div className="channex-editor-grid channex-weekday-prices">
                          {scheduleWeekdays.map(([day, label]) => (
                            <label key={day}>
                              {labelUi(label)} · {data.currency}
                              <input
                                aria-label={`Giá ${label}`}
                                type="text"
                                inputMode="decimal"
                                maxLength={20}
                                value={current.weekly[day] ?? ''}
                                placeholder={labelUi('Giữ giá hiện tại')}
                                onChange={(event) => update('weekly', day, event.target.value)}
                              />
                            </label>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
              </DataState>
            </fieldset>
            {error && (
              <p ref={errorRef} tabIndex={-1} className="channex-editor-error" role="alert">
                {labelUi(error)}
              </p>
            )}
            {shownPreview && (
              <section
                className="channex-editor-section"
                aria-label={labelUi('Xem trước thay đổi giá')}
              >
                <h3>
                  {labelUi('Xem trước thay đổi giá')} · {shownPreview.targets.length}{' '}
                  {labelUi('ngày')}
                </h3>
                <div className="channex-rate-pricing-table">
                  <table className="manager-table channex-table channex-pricing-values is-preview">
                    <thead>
                      <tr>
                        <th>{labelUi('Ngày')}</th>
                        <th>{labelUi('Giá hiện tại')}</th>
                        <th>{labelUi('Giá mới')}</th>
                        <th>{labelUi('Giá dự kiến gửi Channex')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownPreview.targets.map((row) => (
                        <tr key={row.date}>
                          <td>{dateLabel(row.date)}</td>
                          <td>{channexMoney(row.price, data.currency)}</td>
                          <td>{channexMoney(row.nextPrice, data.currency)}</td>
                          <td>
                            {channexMoney(
                              previewPrice(row.nextPrice, data.adjustmentPercent || 0),
                              data.currency,
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="channex-editor-hint">
                  {labelUi(
                    'Xác nhận lưu đúng phạm vi trên. PMS sẽ xếp hoặc giữ tác vụ ARI theo trạng thái đối chiếu; chưa xác minh giao nhận tại OTA.',
                  )}
                </p>
              </section>
            )}
            <div className="channex-editor-actions">
              <button
                type="button"
                className="manager-button channex-pricing-reload"
                disabled={busy}
                onClick={reload}
              >
                {labelUi('Tải lại giá')}
              </button>
              <button type="button" className="manager-button" disabled={busy} onClick={close}>
                {labelUi('Đóng')}
              </button>
              {shownPreview ? (
                <button
                  type="button"
                  className="manager-button manager-button-primary"
                  disabled={blocked}
                  onClick={save}
                >
                  <Save size={15} aria-hidden="true" />
                  {labelUi(busy ? 'Đang lưu…' : 'Lưu giá & xếp đồng bộ')}
                </button>
              ) : (
                <button
                  type="submit"
                  className="manager-button manager-button-primary"
                  disabled={blocked}
                >
                  <Eye size={15} aria-hidden="true" />
                  {labelUi('Xem trước thay đổi')}
                </button>
              )}
            </div>
          </form>
        </div>
      </LegacyOverlay>
    </div>
  )
}
