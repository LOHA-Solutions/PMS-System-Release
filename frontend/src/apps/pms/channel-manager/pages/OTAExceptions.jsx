import { useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { workflowLink } from '../../reconciliation/workflowNavigation.js'
import { useDraftGuard } from '../../../../shared/drafts/DraftGuardProvider.jsx'
import FormDialog from '../../components/FormDialog'
import { statusLabels } from '../../data/model.js'
import { useChannels } from '../useChannels'
import { channelCompletionAccess, RECONCILIATION_HASH } from '../integration'
import { isHotelCurrency } from '../../../../shared/lib/currencies.js'
import { decimalInput } from '../../../../shared/lib/number.js'
import { formatDate } from '../../../../shared/lib/date.js'
import { t as tUi, tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { channelIncidentEvent, channelIncidentMessage } from '../presentation'
import './OTAExceptions.css'

export function BookingReviewResolver({ pms, review, onClose, onResolved, closeLabel }) {
  useI18n()
  const location = useLocation()
  const [form, setForm] = useState({
    reservationId: review.reservationId || '',
    providerTotal: review.details?.amount || '',
    expectedTotal: '',
    reason: '',
    confirm: false,
    intent: crypto.randomUUID(),
    dirty: false,
  })
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const inFlight = useRef(false)
  const guard = useDraftGuard({
    dirty: form.dirty,
    pending: () => inFlight.current,
    onDiscard: () => setForm((previous) => ({ ...previous, dirty: false, confirm: false })),
  })
  const booking = pms.bookings?.find((row) => row.id === form.reservationId)
  const { currency } = review.details || {}
  // A stay in a currency LOHA does not offer was entered with a converted total.
  const candidates = (pms.bookings || []).filter(
    (row) => row.currency === currency || !isHotelCurrency(currency),
  )
  function change(name, value) {
    setForm((previous) => ({
      ...previous,
      [name]: value,
      dirty: true,
      intent: crypto.randomUUID(),
    }))
  }
  function close() {
    if (!inFlight.current) guard.requestLeave(onClose)
  }
  async function submit(event) {
    event.preventDefault()
    if (inFlight.current || !booking || !form.confirm) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      if (!form.reason.trim()) throw new Error(labelUi('Vui lòng nhập lý do.'))
      const input = {
        reservationId: booking.id,
        expectedVersion: booking.version,
        providerTotal: decimalInput(form.providerTotal),
        expectedTotal: decimalInput(form.expectedTotal),
        reason: form.reason.trim(),
        confirm: true,
      }
      if (pms.resolveChannelReview) await pms.resolveChannelReview(review.id, input, form.intent)
      else
        await pms.requestTenant(
          `/channels/booking-reviews/${encodeURIComponent(review.id)}/resolve`,
          { method: 'POST', body: input, intent: form.intent },
        )
      onResolved()
    } catch (err) {
      setError(err.message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return (
    <FormDialog
      title={labelUi('Đối soát cập nhật OTA với booking PMS')}
      busy={busy}
      error={error}
      onClose={close}
    >
      <form className="ota-exception-form" onSubmit={submit}>
        <p>
          {labelUi(
            'Hoàn tất sửa ngày, phòng, thuế/phí và tiền trên booking PMS trước khi liên kết. Thao tác này lưu quyết định đối soát và xếp xác nhận nhận dữ liệu; không tự thu tiền hoặc sửa booking.',
          )}
        </p>
        <p>
          {labelUi('Mã OTA:')} <strong>{review.details?.bookingCode || review.bookingId}</strong> ·{' '}
          {formatDate(review.details?.arrivalDate)} → {formatDate(review.details?.departureDate)} ·{' '}
          {review.details?.currency}
        </p>
        <GuestDetails guest={review.details?.guest} />
        <FinancialDetails details={review.details} />
        <fieldset disabled={busy}>
          <label>
            {labelUi('Booking PMS đã kiểm tra')}
            <select
              required
              value={form.reservationId}
              onChange={(event) => {
                change('reservationId', event.target.value)
                change('expectedTotal', '')
              }}
            >
              <option value="">{labelUi('Chọn booking đã nhập/điều chỉnh')}</option>
              {candidates.map((row) => (
                <option value={row.id} key={row.id}>
                  {row.guest} · {row.rooms?.join(', ')} · {formatDate(row.checkIn)} →{' '}
                  {formatDate(row.checkOut)} · {row.total} {row.currency}
                  {row.status !== 'CONFIRMED' && ` · ${statusLabels[row.status] || row.status}`}
                </option>
              ))}
            </select>
          </label>
          {booking && (
            <p role="status">
              {labelUi('Tổng PMS hiện tại:')}{' '}
              <strong>
                {booking.total} {booking.currency}
              </strong>
              . {labelUi('Phần chênh lệch với OTA phải được giải thích dưới đây.')}{' '}
              {!busy && (
                <Link
                  {...workflowLink(
                    '/id/reservations?' +
                      new URLSearchParams({ booking: booking.id, tab: 'payments' }),
                    booking.id,
                    pms,
                    location,
                  )}
                >
                  {labelUi('Mở booking PMS để kiểm tra')}
                </Link>
              )}
            </p>
          )}
          <div className="ota-exception-grid">
            <label>
              {labelUi('Tổng tiền gốc OTA')}
              <input
                required
                inputMode="decimal"
                maxLength={20}
                pattern="[0-9]{1,15}([.][0-9]{1,4})?"
                value={form.providerTotal}
                onChange={(event) => change('providerTotal', event.target.value)}
              />
            </label>
            <label>
              {labelUi('Nhập lại tổng PMS đã đối chiếu')}
              <input
                required
                inputMode="decimal"
                maxLength={20}
                pattern="[0-9]{1,15}([.][0-9]{1,4})?"
                value={form.expectedTotal}
                onChange={(event) => change('expectedTotal', event.target.value)}
              />
            </label>
          </div>
          <label>
            {labelUi('Kết quả đối soát và lý do chênh lệch')}
            <textarea
              required
              maxLength={1000}
              rows={4}
              value={form.reason}
              onChange={(event) => change('reason', event.target.value)}
            />
          </label>
          <label className="ota-exception-check">
            <input
              required
              type="checkbox"
              checked={form.confirm}
              onChange={(event) => change('confirm', event.target.checked)}
            />
            <span>
              {labelUi(
                'Tôi đã kiểm tra ngày/phòng, thuế/dịch vụ, khoản OTA thu hộ, hoa hồng và tổng tiền; booking PMS phản ánh đúng kết quả đối soát.',
              )}
            </span>
          </label>
        </fieldset>
        <div className="ota-exception-actions">
          <button type="button" className="ota-button" disabled={busy} onClick={close}>
            {closeLabel || labelUi('Đóng')}
          </button>
          <button
            type="submit"
            className="ota-button ota-button--primary"
            disabled={busy || !booking || !form.confirm}
          >
            {busy ? labelUi('Đang lưu…') : labelUi('Lưu đối soát và xếp xác nhận')}
          </button>
        </div>
      </form>
    </FormDialog>
  )
}

// The hotel needs these to enter the booking by hand; Channex masks them once acknowledged.
function GuestDetails({ guest = {} }) {
  useI18n()
  const contacts = [guest.name, guest.phone, guest.email].filter(Boolean).join(' · ')
  return (
    <>
      {contacts && <p>{tUi('channels.review.guest', { guest: contacts })}</p>}
      {guest.arrivalHour && (
        <p>{tUi('channels.review.arrivalHour', { time: guest.arrivalHour })}</p>
      )}
      {guest.notes && <p>{tUi('channels.review.guestNote', { note: guest.notes })}</p>}
    </>
  )
}

function FinancialDetails({ details = {} }) {
  useI18n()
  const lines = [
    ...(details.services || []).map((line) => ({ ...line, group: labelUi('Dịch vụ') })),
    ...(details.taxes || []).map((line) => ({ ...line, group: labelUi('Thuế/phí') })),
    ...(details.collectedTaxes || []).map((line) => ({ ...line, group: labelUi('OTA thu hộ') })),
    ...(details.rooms || []).flatMap((room, index) => [
      ...(room.services || []).map((line) => ({
        ...line,
        group: labelUi(`Phòng ${index + 1} · dịch vụ`),
      })),
      ...(room.taxes || []).map((line) => ({
        ...line,
        group: labelUi(`Phòng ${index + 1} · thuế/phí`),
      })),
      ...(room.collectedTaxes || []).map((line) => ({
        ...line,
        group: labelUi(`Phòng ${index + 1} · OTA thu hộ`),
      })),
    ]),
  ]
  return (
    <div className="ota-exception-financial">
      <p>
        {labelUi('Bên thu tiền:')}{' '}
        <strong>
          {details.paymentCollect === 'ota'
            ? 'OTA'
            : details.paymentCollect === 'property'
              ? labelUi('Khách sạn')
              : labelUi('Chưa xác định')}
        </strong>{' '}
        · {labelUi('Hoa hồng OTA:')} {details.otaCommission || labelUi('Chưa cung cấp')}
      </p>
      {lines.length > 0 && (
        <ul>
          {lines.map((line, index) => (
            <li key={index}>
              <strong>{line.group}: </strong>
              {line.name || line.type || labelUi('Chưa có tên')} ·{' '}
              {line.totalPrice || labelUi('Cần kiểm tra số tiền')} {details.currency}
              {line.included && ' · ' + labelUi('đã gồm giá phòng')}
              {line.withheld && ' · ' + labelUi('OTA giữ lại')}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ChannelIncidents({ pms, connectionPath, refreshKey = 0 }) {
  useI18n()
  const location = useLocation()
  const [status, setStatus] = useState('open'),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null)
  const query = useChannels(
    pms.requestTenant,
    pms.tenantId,
    `/channels/incidents?status=${status}&page=${page}&pageSize=25`,
    true,
    refreshKey,
  )
  const access = pms.access('channels.write', 'OTA_SYNC', true)
  const canResolve = channelCompletionAccess(pms, access)
  const items = query.data?.items || [],
    pagination = query.data?.pagination
  return (
    <section className="ota-panel ota-incidents" aria-labelledby="ota-incidents-title">
      <div className="ota-section-header">
        <div>
          <h2 id="ota-incidents-title">{labelUi('Sự cố và cảnh báo từ kênh bán')}</h2>
          <p>
            {labelUi(
              'Thông báo từ OTA có thể đến sau khi Channex đã nhận giá. Kiểm tra trên kênh trước khi xác nhận đã xử lý.',
            )}
          </p>
        </div>
        <button
          type="button"
          className="ota-button"
          disabled={query.loading}
          onClick={query.refresh}
        >
          {labelUi('Tải lại sự cố')}
        </button>
      </div>
      <div className="ota-exception-filter">
        <label>
          {labelUi('Trạng thái')}
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value)
              setPage(1)
            }}
          >
            <option value="open">{labelUi('Cần xử lý')}</option>
            <option value="resolved">{labelUi('Đã xử lý')}</option>
            <option value="all">{labelUi('Tất cả')}</option>
          </select>
        </label>
      </div>
      {query.loading ? (
        <p className="ota-state" role="status">
          {labelUi('Đang tải sự cố kênh…')}
        </p>
      ) : query.error ? (
        <p className="ota-state" role="alert">
          {query.error}
        </p>
      ) : !items.length ? (
        <p className="ota-state">{labelUi('Không có sự cố phù hợp.')}</p>
      ) : (
        <ul className="ota-incident-list">
          {items.map((row) => (
            <li key={row.id}>
              <div>
                <strong>
                  {row.channelName || 'Channex'} · {labelUi(channelIncidentEvent(row))}
                </strong>
                <p>{labelUi(channelIncidentMessage(row))}</p>
                {row.channelId && (
                  <small>
                    {labelUi('Mã kênh:')} {row.channelId}
                  </small>
                )}
                {row.details?.date && (
                  <small>
                    {tUi('channels.incident.date', { date: formatDate(row.details.date) })}
                  </small>
                )}
                <IncidentBooking id={row.details?.reservationId} pms={pms} location={location} />
                {row.errorType === 'inventory_waits_for_reconciliation' && !row.resolvedAt && (
                  <Link to={connectionPath + RECONCILIATION_HASH}>
                    {tUi('channels.onboarding.open')}
                  </Link>
                )}
                {row.details?.start_date && (
                  <small>
                    {labelUi('Từ ngày:')} {formatDate(row.details.start_date)}{' '}
                    {row.details?.end_date && `→ ${formatDate(row.details.end_date)}`}
                  </small>
                )}
                <small>
                  {labelUi('Người xử lý:')}{' '}
                  {query.data.assignees?.find((person) => person.id === row.assigneeId)?.name ||
                    labelUi('Chưa giao')}
                </small>
                {row.resolvedAt && (
                  <p>
                    {labelUi('Đã xử lý:')} {labelUi(row.resolutionNote)}
                  </p>
                )}
              </div>
              {canResolve && (
                <button type="button" className="ota-button" onClick={() => setSelected(row)}>
                  {row.resolvedAt ? labelUi('Xem / mở lại') : labelUi('Giao việc / xử lý')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {pagination && (
        <footer className="ota-history-footer ota-review-pagination">
          <span role="status">
            {labelUi(
              `Trang ${pagination.page} / ${Math.max(1, pagination.totalPages)} · ${pagination.totalItems} sự cố`,
            )}
          </span>
          <nav aria-label={labelUi('Phân trang sự cố kênh bán')}>
            <button
              type="button"
              className="ota-button"
              disabled={query.loading || page <= 1}
              onClick={() => setPage((value) => value - 1)}
            >
              {labelUi('Trang trước')}
            </button>
            <button
              type="button"
              className="ota-button"
              disabled={query.loading || page >= pagination.totalPages}
              onClick={() => setPage((value) => value + 1)}
            >
              {labelUi('Trang sau')}
            </button>
          </nav>
        </footer>
      )}
      {selected && (
        <IncidentForm
          key={selected.id}
          pms={pms}
          incident={selected}
          assignees={query.data?.assignees || []}
          onClose={() => setSelected(null)}
          onSaved={() => {
            setSelected(null)
            query.refresh()
          }}
        />
      )}
    </section>
  )
}

function IncidentBooking({ id, pms, location }) {
  if (!id) return null
  return pms.bookings?.some((row) => row.id === id) ? (
    <Link
      {...workflowLink(
        '/id/reservations?' + new URLSearchParams({ booking: id }),
        id,
        pms,
        location,
      )}
    >
      {tUi('channels.incident.openBooking')}
    </Link>
  ) : (
    <small>{tUi('channels.incident.booking', { id })}</small>
  )
}

function IncidentForm({ pms, incident, assignees, onClose, onSaved }) {
  useI18n()
  const [form, setForm] = useState({
    action: incident.resolvedAt ? 'reopen' : 'resolve',
    assigneeId: incident.assigneeId || '',
    reason: '',
    verified: false,
    intent: crypto.randomUUID(),
    dirty: false,
  })
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const inFlight = useRef(false)
  const guard = useDraftGuard({ dirty: form.dirty, pending: busy, onDiscard: onClose })
  function change(name, value) {
    setForm((previous) => ({
      ...previous,
      [name]: value,
      dirty: true,
      intent: crypto.randomUUID(),
    }))
  }
  function close() {
    if (!inFlight.current) guard.requestLeave(onClose)
  }
  async function submit(event) {
    event.preventDefault()
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    const input = {
      action: form.action,
      reason: form.reason,
      ...(form.action === 'assign'
        ? { assigneeId: form.assigneeId || null }
        : form.action === 'resolve'
          ? { verified: form.verified }
          : {}),
    }
    try {
      if (pms.channelIncidentAction)
        await pms.channelIncidentAction(incident.id, input, form.intent)
      else
        await pms.requestTenant(`/channels/incidents/${encodeURIComponent(incident.id)}/actions`, {
          method: 'POST',
          body: input,
          intent: form.intent,
        })
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return (
    <FormDialog title={labelUi('Xử lý sự cố kênh bán')} busy={busy} error={error} onClose={close}>
      <form className="ota-exception-form" onSubmit={submit}>
        <p>
          {incident.channelName || 'Channex'} · {labelUi(channelIncidentMessage(incident))}
        </p>
        <fieldset disabled={busy}>
          <label>
            {labelUi('Thao tác')}
            <select value={form.action} onChange={(event) => change('action', event.target.value)}>
              <option value="resolve">{labelUi('Xác nhận đã xử lý')}</option>
              <option value="assign">{labelUi('Giao người xử lý')}</option>
              <option value="reopen">{labelUi('Mở lại sự cố')}</option>
            </select>
          </label>
          {form.action === 'assign' && (
            <label>
              {labelUi('Người xử lý')}
              <select
                value={form.assigneeId}
                onChange={(event) => change('assigneeId', event.target.value)}
              >
                <option value="">{labelUi('Chưa giao')}</option>
                {assignees.map((person) => (
                  <option value={person.id} key={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {labelUi('Kết quả kiểm tra / lý do')}
            <textarea
              required
              maxLength={1000}
              rows={4}
              value={form.reason}
              onChange={(event) => change('reason', event.target.value)}
            />
          </label>
          {form.action === 'resolve' && (
            <label className="ota-exception-check">
              <input
                required
                type="checkbox"
                checked={form.verified}
                onChange={(event) => change('verified', event.target.checked)}
              />
              <span>
                {labelUi(
                  'Tôi đã kiểm tra giá, phòng trống hoặc kết quả liên quan trên kênh; sự cố đã được khắc phục.',
                )}
              </span>
            </label>
          )}
        </fieldset>
        <div className="ota-exception-actions">
          <button type="button" className="ota-button" disabled={busy} onClick={close}>
            {labelUi('Đóng')}
          </button>
          <button type="submit" className="ota-button ota-button--primary" disabled={busy}>
            {busy ? labelUi('Đang lưu…') : labelUi('Lưu kết quả')}
          </button>
        </div>
      </form>
    </FormDialog>
  )
}
