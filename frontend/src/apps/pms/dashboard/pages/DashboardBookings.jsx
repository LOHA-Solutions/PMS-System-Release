import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { formatDate } from '../../../../shared/lib/date.js'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { addDays, bookingRooms, money, nights, statusLabels } from '../../data/model.js'
import BookingSourceBadge from '../../reservations/components/BookingSourceBadge.jsx'
import { overviewGroups } from '../bookingOverview.js'
import './DashboardBookings.css'

const labels = {
  arrivals: 'Khách đến',
  departures: 'Khách đi',
  new: 'Đặt phòng mới',
  inhouse: 'Lượt lưu trú qua đêm',
}
const fold = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/đ/g, 'd')

export default function DashboardBookings({ pms, report, queues, day }) {
  const id = useId()
  const [tab, setTab] = useState(
    queues.includes('arrivals') && Array.isArray(pms.bookings) ? 'new' : queues[0],
  )
  const [period, setPeriod] = useState('today')
  const [rangeKey, setRangeKey] = useState(0)
  const [range, setRange] = useState({ from: day, to: day })
  const [valid, setValid] = useState({ from: true, to: true })
  const [query, setQuery] = useState('')
  const groups = overviewGroups(
    pms.bookings,
    report,
    range.from,
    range.to,
    pms.settings.timezone,
    day,
  )
  const invalid = !groups || !valid.from || !valid.to
  const tabs = [...queues, ...(queues.includes('arrivals') ? ['new', 'inhouse'] : [])]
  const hasFinance = Boolean(report.financial)
  const selectPeriod = (value) => {
    setPeriod(value)
    if (value !== 'custom') {
      setRangeKey((current) => current + 1)
      setValid({ from: true, to: true })
      const offset = value === 'yesterday' ? -1 : value === 'tomorrow' ? 1 : 0
      const from = addDays(day, offset)
      setRange({
        from,
        to: value === 'week' ? addDays(day, 6) : from,
      })
    }
  }
  const onTabKey = (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const buttons = [...event.currentTarget.parentElement.querySelectorAll('button:not(:disabled)')]
    const index = buttons.indexOf(event.currentTarget)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next].focus()
    buttons[next].click()
  }
  return (
    <section
      className="pms-dashboard-queues pms-dashboard-panel dashboard-reservations"
      aria-label={labelUi('Đặt phòng')}
    >
      <header className="dashboard-reservations-heading">
        <h2>{labelUi('Đặt phòng')}</h2>
        <select
          aria-label={labelUi('Khoảng ngày đặt phòng')}
          value={period}
          onChange={(event) => selectPeriod(event.target.value)}
        >
          <option value="yesterday">{labelUi('Hôm qua')}</option>
          <option value="today">{labelUi('Hôm nay')}</option>
          <option value="tomorrow">{labelUi('Ngày mai')}</option>
          <option value="week">{labelUi('7 ngày tới')}</option>
          <option value="custom">{labelUi('Tùy chọn')}</option>
        </select>
        <input
          type="search"
          aria-label={labelUi('Tìm đặt phòng trên tổng quan')}
          placeholder={labelUi('Tên khách, mã đặt phòng, số phòng…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query && (
          <button
            type="button"
            aria-label={labelUi('Xóa tìm kiếm đặt phòng')}
            onClick={() => setQuery('')}
          >
            ×
          </button>
        )}
      </header>
      <div className="dashboard-reservations-range">
        {['from', 'to'].map((key) => (
          <label key={key}>
            {labelUi(key === 'from' ? 'Từ ngày' : 'Đến ngày')}
            <DateInput
              key={`${key}:${rangeKey}`}
              aria-label={labelUi(key === 'from' ? 'Tổng quan từ ngày' : 'Tổng quan đến ngày')}
              required
              value={range[key]}
              onChange={(value) => {
                setPeriod('custom')
                setRange((current) => ({ ...current, [key]: value }))
              }}
              onValidityChange={(value) => setValid((current) => ({ ...current, [key]: value }))}
            />
          </label>
        ))}
      </div>
      <div
        className="dashboard-reservations-tabs"
        role="tablist"
        aria-label={labelUi('Nhóm đặt phòng')}
      >
        {tabs.map((key) => (
          <button
            key={key}
            id={`${id}-${key}`}
            role="tab"
            type="button"
            aria-controls={`${id}-${key}-panel`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            disabled={groups?.[key] === null}
            onKeyDown={onTabKey}
            onClick={() => setTab(key)}
          >
            {labelUi(labels[key])}{' '}
            <span>{invalid || groups?.[key] === null ? '—' : groups[key].length}</span>
          </button>
        ))}
        {queues.includes('arrivals') && (
          <button
            role="tab"
            type="button"
            aria-selected="false"
            disabled
            title={labelUi('Chưa có nguồn dữ liệu yêu cầu của khách')}
          >
            {labelUi('Yêu cầu của khách')} <span>—</span>
          </button>
        )}
      </div>
      {invalid && (
        <p role="alert" className="dashboard-reservations-empty">
          {labelUi('Chọn khoảng ngày hợp lệ, Đến ngày không trước Từ ngày.')}
        </p>
      )}
      {tabs.map((key) => {
        const rows = invalid
          ? []
          : (groups[key] || []).filter((b) =>
              fold([b.guest, b.id, b.phone, ...bookingRooms(b)].join(' ')).includes(
                fold(query.trim()),
              ),
            )
        return (
          <div
            key={key}
            id={`${id}-${key}-panel`}
            role="tabpanel"
            tabIndex={0}
            aria-labelledby={`${id}-${key}`}
            hidden={key !== tab}
            data-queue={queues.includes(key) ? key : undefined}
            className="dashboard-reservations-list"
          >
            {rows.slice(0, 10).map((b) => (
              <ReservationRow
                key={b.id}
                booking={b}
                pms={pms}
                hasFinance={hasFinance}
                payments={key === 'departures'}
              />
            ))}
            {!invalid && !rows.length && (
              <p className="dashboard-reservations-empty">
                {query
                  ? `${labelUi('Không có đặt phòng khớp')} “${query}”.`
                  : labelUi('Không có đặt phòng phù hợp.')}
              </p>
            )}
            {rows.length > 10 && (
              <p className="dashboard-reservations-empty">
                {labelUi('Hiển thị 10 đặt phòng đầu tiên. Mở danh sách để xem tất cả.')}
              </p>
            )}
            {!invalid && queues.includes(key) && range.from === range.to && (
              <Link
                className="dashboard-reservations-open-group"
                to={`/id/reservations?task=${key}&date=${range.from}`}
              >
                {labelUi('Mở danh sách đặt phòng')}
              </Link>
            )}
          </div>
        )
      })}
      <footer>
        <Link to="/id/reservations">{labelUi('Xem tất cả đặt phòng')}</Link>
      </footer>
    </section>
  )
}

function ReservationRow({ booking: b, pms, hasFinance, payments }) {
  const target =
    '/id/reservations?booking=' + encodeURIComponent(b.id) + (payments ? '&tab=payments' : '')
  const numbers = bookingRooms(b)
  const types = [
    ...new Set(
      numbers
        .map(
          (number) =>
            (pms.roomTypes || []).find(
              (type) => type.id === (pms.rooms || []).find((room) => room.id === number)?.typeId,
            )?.name,
        )
        .filter(Boolean),
    ),
  ]
  const nationality = b.guests?.[0]?.nationality
  const flag = /^[A-Z]{2}$/.test(nationality || '')
    ? [...nationality].map((char) => String.fromCodePoint(127397 + char.charCodeAt(0))).join('')
    : ''
  const party =
    Number.isInteger(b.adults) && Number.isInteger(b.children)
      ? `${b.adults} ${labelUi('người lớn')}${b.children ? `, ${b.children} ${labelUi('trẻ em')}` : ''}`
      : b.guests?.length
        ? `${b.guests.length} ${labelUi('khách đã khai báo')}`
        : ''
  return (
    <article className="dashboard-reservation-row">
      <div className="dashboard-reservation-identity">
        <strong>
          {flag ? (
            <span aria-label={nationality}>{flag}</span>
          ) : (
            <BookingSourceBadge source={b.source} decorative />
          )}{' '}
          <Link to={target}>{b.guest}</Link>
        </strong>
        <Link className="dashboard-reservation-id" to={target}>
          {b.id}
        </Link>
        <span>
          {types.join(', ') ||
            (numbers.length
              ? `${labelUi('Phòng')} ${numbers.join(', ')}`
              : labelUi('Chưa xếp phòng'))}
        </span>
        {b.source && <small>{b.source}</small>}
      </div>
      <div className="dashboard-reservation-stay">
        <span>
          {formatDate(b.checkIn)} – {formatDate(b.checkOut)}
        </span>
        {b.checkIn && b.checkOut && (
          <span>
            {nights(b.checkIn, b.checkOut)} {labelUi('đêm')}
            {party && ` · ${party}`}
          </span>
        )}
        <span>{labelUi(statusLabels[b.status] || b.status || '')}</span>
      </div>
      <div className="dashboard-reservation-total">
        {hasFinance && (b.total != null || b.balance != null) ? (
          <strong>
            {b.total == null && `${labelUi('Còn phải thu')}: `}
            {money(b.total ?? b.balance, b.currency)}
          </strong>
        ) : (
          <span>{labelUi('Xem chi tiết đặt phòng')}</span>
        )}
        {b.createdAt && (
          <span>
            {labelUi('Đặt lúc')}: {formatDate(b.createdAt, pms.settings.timezone)}
          </span>
        )}
      </div>
    </article>
  )
}
