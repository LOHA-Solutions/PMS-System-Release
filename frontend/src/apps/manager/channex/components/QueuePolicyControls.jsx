import { useState } from 'react'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import './QueuePolicyControls.css'

const events = {
  booking: 'Nhận và xử lý booking (công tắc chung)',
  booking_new: 'Booking mới',
  booking_modification: 'Thay đổi booking',
  booking_cancellation: 'Hủy booking',
  non_acked_booking: 'Nhắc booking chưa được xác nhận',
  ari: 'Ghi nhận thông báo ARI; không tự đẩy ngược dữ liệu',
  sync_error: 'Lỗi đồng bộ — có thể kích hoạt dừng tự động',
  sync_warning: 'Cảnh báo đồng bộ',
  rate_error: 'Lỗi giá — có thể kích hoạt dừng tự động',
}
const kinds = {
  push_ari: 'Gửi giá & phòng trống',
  pull_bookings: 'Nhận / xử lý cập nhật booking',
  ack_revision: 'Xác nhận đã nhận booking',
  setup_webhook: 'Tự thiết lập webhook',
  pause_mapping: 'Đóng bán khi tạm dừng ghép nối',
  load_bookings: 'Tải booking có sẵn từ OTA',
}
function values(policy) {
  return {
    version: policy.version,
    enabled: policy.enabled,
    haltOnError: policy.haltOnError,
    events: { ...policy.events },
    kinds: { ...policy.kinds },
  }
}

export default function QueuePolicyControls({ policy, canWrite, busy, request, onSaved, onError }) {
  const [draft, setDraft] = useState(null)
  if (!policy) return <p>{labelUi('Thiết lập kết nối để quản lý chính sách tác vụ tự động.')}</p>
  const current = draft || values(policy)
  const stale = Boolean(draft && draft.version !== policy.version)
  function update(group, key, enabled) {
    setDraft(
      group
        ? { ...current, [group]: { ...current[group], [key]: enabled } }
        : { ...current, [key]: enabled },
    )
  }
  async function save(value, resume = false) {
    try {
      const result = await request(resume ? '/channels/queue/resume' : '/channels/queue/policy', {
        method: resume ? 'POST' : 'PUT',
        body: resume ? { confirm: true, version: policy.version } : value,
      })
      setDraft(null)
      onSaved(result)
    } catch (error) {
      onError(error.message)
    }
  }
  return (
    <div className="ota-queue-policy">
      <h3>{labelUi('Chính sách xử lý tự động')}</h3>
      <p>
        {labelUi(
          'Khách hàng thiết lập hoặc phát sinh thay đổi thì hệ thống tự xử lý khi được bật. Admin không cần duyệt từng tác vụ.',
        )}
      </p>
      <p role="status">
        <strong>
          {labelUi(
            !policy.enabled
              ? 'Đã tạm dừng toàn bộ tác vụ'
              : Object.keys(policy.haltedKinds).length
                ? 'Một số nhóm đã tự dừng vì lỗi'
                : 'Đang cho phép xử lý tự động',
          )}
        </strong>
      </p>
      {policy.invalid && (
        <p role="alert">
          {labelUi('Cấu hình chưa hợp lệ; đang dừng để chờ quản trị viên lưu lại.')}
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={current.enabled}
          disabled={busy || !canWrite}
          onChange={(e) => update(null, 'enabled', e.target.checked)}
        />
        {labelUi('Bật xử lý tác vụ tự động')}
      </label>
      <label>
        <input
          type="checkbox"
          checked={current.haltOnError}
          disabled={busy || !canWrite}
          onChange={(e) => update(null, 'haltOnError', e.target.checked)}
        />
        {labelUi('Tự dừng nhóm tác vụ khi có lỗi')}
      </label>
      <div className="ota-page-actions">
        <button
          type="button"
          className="ota-button"
          disabled={busy || !canWrite || !policy.enabled}
          onClick={() => save({ ...values(policy), enabled: false })}
        >
          {labelUi('Tạm dừng tất cả ngay')}
        </button>
        <button
          type="button"
          className="ota-button"
          disabled={busy || !canWrite || !Object.keys(policy.haltedKinds).length}
          onClick={() => save(null, true)}
        >
          {labelUi('Tiếp tục các nhóm đã dừng do lỗi')}
        </button>
      </div>
      {Object.entries(policy.haltedKinds).map(([kind, error]) => (
        <p role="alert" key={kind}>
          {labelUi(kinds[kind])}: <code>{error.errorCode}</code> · {error.at}
        </p>
      ))}
      <details>
        <summary>{labelUi('Chọn sự kiện Channex và nhóm tác vụ PMS')}</summary>
        <fieldset disabled={busy || !canWrite}>
          <legend>{labelUi('Sự kiện Channex')}</legend>
          {Object.entries(events).map(([code, label]) => (
            <label key={code} style={{ display: 'block', margin: '8px 0' }}>
              <input
                type="checkbox"
                checked={current.events[code]}
                onChange={(e) => update('events', code, e.target.checked)}
              />{' '}
              <code>{code}</code> — {labelUi(label)}
            </label>
          ))}
        </fieldset>
        <fieldset disabled={busy || !canWrite}>
          <legend>{labelUi('Nhóm tác vụ PMS')}</legend>
          {Object.entries(kinds).map(([code, label]) => (
            <label key={code} style={{ display: 'block', margin: '8px 0' }}>
              <input
                type="checkbox"
                checked={current.kinds[code]}
                onChange={(e) => update('kinds', code, e.target.checked)}
              />{' '}
              {labelUi(label)} <small>({code})</small>
            </label>
          ))}
        </fieldset>
      </details>
      {stale && (
        <p role="alert">
          {labelUi(
            'Chính sách đã thay đổi trong lúc chỉnh sửa. Bấm bỏ thay đổi để tải bản hiện tại.',
          )}
        </p>
      )}
      <div className="ota-page-actions">
        <button
          type="button"
          className="ota-button"
          disabled={busy || !canWrite || stale}
          onClick={() => save(current)}
        >
          {labelUi('Lưu chính sách tự động')}
        </button>
        {draft && (
          <button type="button" className="ota-button" onClick={() => setDraft(null)}>
            {labelUi('Bỏ thay đổi')}
          </button>
        )}
      </div>
      <p className="ota-field-hint">
        {labelUi(
          'Tạm dừng chặn bước gửi tiếp theo; không thu hồi yêu cầu đã gửi hoặc tự đóng bán trên OTA. Booking chờ vẫn được giữ, cảnh báo lỗi luôn được lưu. Cần worker đang chạy để xử lý nền tự động.',
        )}
      </p>
    </div>
  )
}
