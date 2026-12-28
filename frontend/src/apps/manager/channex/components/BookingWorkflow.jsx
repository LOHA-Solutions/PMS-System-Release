import { useState } from 'react'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { addDays } from '../../../pms/data/model.js'
import { channexToday } from '../presentation.js'
import { rateScheduleRangeError } from '../rateSchedule.js'

const phases = {
  DRAFT: 'Chuẩn bị khách sạn',
  PROPERTY_READY: 'Kiểm tra kết nối và ghép nối',
  INVENTORY_READY: 'Đang chuẩn bị ARI theo khoảng ngày đã chọn',
  READY_TO_ACTIVATE: 'Sẵn sàng kích hoạt',
  ACTIVE_IMPORT_PENDING: 'Kênh đã bật · chờ yêu cầu kéo booking',
  RECONCILING: 'Cần đối soát booking và tồn phòng',
  LIVE: 'Đã ký xác nhận đối soát',
  ACTION_REQUIRED: 'Cần kiểm tra trước khi tiếp tục',
}

export default function BookingWorkflow({ workflow, property = {}, busy, onAction, onRefresh }) {
  const [propertyConfirmed, setPropertyConfirmed] = useState(false)
  const [ariConfirmed, setAriConfirmed] = useState(false)
  const [draft, setDraft] = useState(null)
  const [stateLength, setStateLength] = useState(null)
  if (!workflow)
    return <p role="alert">{labelUi('Chưa tải được workflow; tải lại trước khi kích hoạt.')}</p>
  const coverage = workflow.coverage
  const seed = workflow.seed
  const today = workflow.today || channexToday(property.timezone)
  const scope = `${workflow.environment}:${workflow.propertyId}:${workflow.hotelId}`
  const range =
    draft?.scope === scope
      ? draft
      : {
          start: seed?.start || today,
          end: seed?.end || addDays(today, 7),
        }
  const rangeError =
    rateScheduleRangeError(range, today) ||
    (workflow.maxEnd && range.end > workflow.maxEnd
      ? 'Khoảng gửi vượt cửa sổ lưu tồn phòng hiện tại của Channex.'
      : '')
  const days = stateLength ?? workflow.stateLength ?? 730
  function updateRange(field, value) {
    setDraft({ ...range, scope, [field]: value })
    setAriConfirmed(false)
  }
  return (
    <section className="channex-editor-section" aria-label={labelUi('Workflow Booking.com')}>
      <h3>{labelUi(phases[workflow.state] || phases.ACTION_REQUIRED)}</h3>
      <p>
        {workflow.environment} · Property ID: <code>{workflow.propertyId}</code>
      </p>
      <ol className="ota-onboarding-steps">
        <li>
          {labelUi(
            'Bật nhận booking tại PMS và kiểm tra feed trước khi mở bán. Webhook giúp nhận thông báo nhanh hơn và có thể thiết lập riêng.',
          )}
        </li>
        <li>
          {labelUi(
            'Khách sạn chọn Channex tại Booking.com Extranet → Account → Connectivity Provider.',
          )}
        </li>
        <li>
          {labelUi(
            'Ghép theo Room ID / Rate ID; kiểm tra tiền tệ và số khách. Sản phẩm chưa ghép vẫn có thể mở bán.',
          )}
        </li>
        <li>
          {labelUi(
            'Nhập booking tương lai từ PMS cũ hoặc hồ sơ Extranet, kiểm tra phòng bảo trì và booking trực tiếp; xác nhận tồn phòng tại mục Đối chiếu booking.',
          )}
        </li>
        <li>
          {labelUi(
            'Chọn khoảng ngày, xem trước giá và gửi ARI cho khoảng đã chọn rồi xác nhận kích hoạt. Tối đa 730 ngày, không bắt buộc gửi đủ.',
          )}
        </li>
        <li>
          {labelUi(
            'Sau kích hoạt: tự động yêu cầu kéo booking, xử lý revision/ACK, đối chiếu tồn phòng và gửi lại ARI trước khi ký đối soát.',
          )}
        </li>
      </ol>
      {coverage && (
        <div role="status">
          <p>
            {labelUi('Coverage phòng/gói giá')}:{' '}
            {coverage.complete ? labelUi('Đầy đủ') : labelUi('Chưa đạt')} · {coverage.total}
          </p>
          {!!(coverage.missing?.length || coverage.invalid?.length) && (
            <table className="channex-table">
              <thead>
                <tr>
                  <th>Room ID</th>
                  <th>Rate ID</th>
                  <th>{labelUi('Vấn đề')}</th>
                </tr>
              </thead>
              <tbody>
                {(coverage.missing || []).map((pair, index) => (
                  <tr key={`missing-${index}`}>
                    <td>{pair.roomId}</td>
                    <td>{pair.rateId}</td>
                    <td>{labelUi('Chưa ghép · có thể vẫn bán')}</td>
                  </tr>
                ))}
                {(coverage.invalid || []).map((pair, index) => (
                  <tr key={`invalid-${index}`}>
                    <td>{pair.roomId}</td>
                    <td>{pair.rateId}</td>
                    <td>{labelUi('Ghép sai, trùng hoặc không tương thích')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {(!workflow.channelActive || !workflow.propertyConfirmed) && (
        <>
          <label className="channex-channel-confirm">
            <input
              type="checkbox"
              checked={propertyConfirmed}
              disabled={busy}
              onChange={(event) => setPropertyConfirmed(event.target.checked)}
            />
            <span>
              {labelUi('Tôi xác nhận đúng khách sạn trên Extranet và đã cấp quyền cho Channex.')}{' '}
              Hotel ID: <code>{workflow.hotelId || '—'}</code>
            </span>
          </label>
          <div className="channex-actions">
            <button
              type="button"
              className="manager-button"
              disabled={busy || !propertyConfirmed}
              onClick={() => onAction('confirm_property')}
            >
              {labelUi('Xác nhận Hotel ID / Extranet')}
            </button>
            {!workflow.channelActive && (
              <>
                <label>
                  {labelUi('Cửa sổ lưu tồn phòng Channex (100–730 ngày)')}
                  <input
                    type="number"
                    min="100"
                    max="730"
                    value={days}
                    disabled={busy}
                    onChange={(event) => setStateLength(Number(event.target.value))}
                  />
                </label>
                <button
                  type="button"
                  className="manager-button"
                  disabled={
                    busy ||
                    !propertyConfirmed ||
                    !Number.isInteger(days) ||
                    days < 100 ||
                    days > 730
                  }
                  onClick={() => onAction('prepare_property', { stateLength: days })}
                >
                  {labelUi('Cập nhật cửa sổ lưu tồn phòng')}
                </button>
              </>
            )}
          </div>
        </>
      )}
      <>
        <div className="channex-actions">
          <label>
            {labelUi('Ngày bắt đầu gửi ARI')}
            <input
              type="date"
              value={range.start}
              min={today}
              max={workflow.maxEnd || addDays(today, 730)}
              disabled={busy}
              onChange={(event) => updateRange('start', event.target.value)}
            />
          </label>
          <label>
            {labelUi('Ngày kết thúc (không bao gồm)')}
            <input
              type="date"
              value={range.end}
              min={addDays(range.start || today, 1)}
              max={workflow.maxEnd || addDays(today, 730)}
              disabled={busy}
              onChange={(event) => updateRange('end', event.target.value)}
            />
          </label>
        </div>
        {rangeError && <p role="alert">{labelUi(rangeError)}</p>}
        <p className="channex-editor-hint">
          {labelUi(
            'ARI hiện dùng giá cơ bản/giá theo ngày và stop-sell của PMS. Min-stay gửi là 1 đêm, max-stay không giới hạn, cho phép đến/đi; các giá trị này thay thế restriction cũ trên Channex. Quy tắc LOS và khuyến mãi PMS chưa áp dụng lên OTA.',
          )}
        </p>
        <label className="channex-channel-confirm">
          <input
            type="checkbox"
            checked={ariConfirmed}
            disabled={busy || !workflow.canSeed || Boolean(rangeError)}
            onChange={(event) => setAriConfirmed(event.target.checked)}
          />
          <span>
            {labelUi(
              'Tôi đã xem trước giá và đối chiếu booking/tồn phòng; cho phép gửi ARI từ PMS cho đúng khoảng ngày đã chọn.',
            )}
          </span>
        </label>
        <button
          type="button"
          className="manager-button"
          disabled={busy || !workflow.canSeed || !ariConfirmed || Boolean(rangeError)}
          onClick={() => {
            setAriConfirmed(false)
            onAction('seed_ari', { start: range.start, end: range.end })
          }}
        >
          {workflow.channelActive
            ? labelUi('Cập nhật ARI theo khoảng đã chọn')
            : labelUi('Gửi ARI ban đầu theo khoảng đã chọn')}
        </button>
      </>
      {seed && (
        <p role="status">
          {seed.start && seed.end && (
            <span>
              {seed.start} → {seed.end} ·{' '}
            </span>
          )}
          {labelUi('ARI được Channex chấp nhận và khớp PMS hiện tại')}: {seed.accepted}/{seed.total}{' '}
          {labelUi('batch')} · {labelUi('Lỗi')}: {seed.failed || 0}
        </p>
      )}
      {workflow.importJobId && (
        <p>
          {labelUi('Yêu cầu kéo booking')}:{' '}
          {workflow.importStatus === 'succeeded'
            ? labelUi('Đã được chấp nhận · cần đối soát')
            : workflow.importStatus === 'failed'
              ? labelUi('Thất bại · thử lại tại Lịch sử đồng bộ')
              : labelUi('Đang chờ xử lý')}
        </p>
      )}
      {workflow.channelActive && !workflow.importJobId && (
        <button
          type="button"
          className="manager-button"
          disabled={busy}
          onClick={() => onAction('load_bookings')}
        >
          {labelUi('Yêu cầu kéo booking tương lai')}
        </button>
      )}
      <p className="channex-editor-hint" role="status">
        {workflow.deliveryStatus === 'human_verified'
          ? `${labelUi('Đã được người vận hành xác minh')}: ${workflow.signedOffAt} · ${workflow.signedOffBy}`
          : labelUi(
              'Chưa xác minh giao nhận tại OTA. Kênh đang bật hoặc Channex chấp nhận ARI chưa chứng minh Booking.com đã nhận đủ dữ liệu.',
            )}
      </p>
      <div className="channex-actions">
        <button type="button" className="manager-button" disabled={busy} onClick={onRefresh}>
          {labelUi('Tải lại kiểm tra workflow')}
        </button>
        <a
          className="manager-button"
          href={
            workflow.environment === 'production'
              ? 'https://app.channex.io/channels'
              : 'https://staging.channex.io/channels'
          }
          target="_blank"
          rel="noreferrer"
        >
          {labelUi('Mở Channex Dashboard')}
        </a>
      </div>
    </section>
  )
}
