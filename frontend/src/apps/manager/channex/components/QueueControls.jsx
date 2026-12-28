import { useCallback, useEffect, useRef, useState } from 'react'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { formatDateTime } from '../../../../shared/lib/date.js'
import {
  channelErrorMessage,
  channelJobLabel,
  channelJobStatuses,
} from '../../../pms/channel-manager/presentation.js'
import ProviderTasks from '../../../pms/channel-manager/ProviderTasks.jsx'
import QueuePolicyControls from './QueuePolicyControls.jsx'

export default function QueueControls(props) {
  return ['SUPER_ADMIN', 'SYSTEM_MANAGER'].includes(props.pms.user?.globalRole) ? (
    <Controls key={`${props.pms.tenantId}:${props.pms.user.id}`} {...props} />
  ) : null
}

function Controls({ pms, onChanged }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [policyBusy, setPolicyBusy] = useState(false)
  const policyWorking = useRef(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const active = useRef(false),
    working = useRef(false)
  const request = pms.requestTenant
  const canWrite = pms.access('channels.write', 'OTA_SYNC').allowed
  const reload = useCallback(async () => {
    const result = await request('/channels/queue')
    if (active.current) setData(result)
  }, [request])
  useEffect(() => {
    active.current = true
    reload().catch((e) => {
      if (active.current) setError(e.message)
    })
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !working.current && !policyWorking.current)
        reload().catch(() => {})
    }, 5000)
    return () => {
      active.current = false
      clearInterval(timer)
    }
  }, [reload])
  async function action(key, body, row) {
    if (working.current || policyWorking.current || !confirmed || !canWrite) return
    working.current = true
    setBusy(key)
    setError('')
    setMessage('')
    setConfirmed(false)
    try {
      if (row?.canRetry) {
        await request('/channels/jobs/' + encodeURIComponent(row.id) + '/retry', {
          method: 'POST',
          body: {},
        })
      }
      const path = row
        ? '/channels/queue/jobs/' + encodeURIComponent(row.id) + '/run'
        : '/channels/queue/setup'
      const result = await request(path, { method: 'POST', body: { confirm: true, ...body } })
      if (!active.current) return
      setData(result.queue)
      setMessage(
        result.processed === 0
          ? 'Tác vụ vẫn đang chờ; có thể đang được worker xử lý hoặc còn điều kiện cần hoàn tất.'
          : result.job.status === 'succeeded'
            ? 'Đã xử lý tác vụ thành công tại Channex/PMS. Giao nhận OTA được theo dõi riêng.'
            : 'Đã thử xử lý: ' +
              (result.job.errorCode
                ? channelErrorMessage(result.job.errorCode, result.job.failure)
                : channelJobStatuses[result.job.status]),
      )
      onChanged?.()
    } catch (e) {
      if (active.current) {
        setError(e.message)
        await reload().catch(() => {})
        onChanged?.()
      }
    } finally {
      working.current = false
      if (active.current) setBusy('')
    }
  }
  const time = (value) => (value ? formatDateTime(value, pms.settings?.timezone) : '—')
  async function policyRequest(path, options) {
    if (policyWorking.current) throw new Error('Đang lưu chính sách. Vui lòng chờ.')
    policyWorking.current = true
    setPolicyBusy(true)
    setError('')
    try {
      return await request(path, options)
    } finally {
      policyWorking.current = false
      if (active.current) setPolicyBusy(false)
    }
  }
  const workerLabels = {
    ok: 'Đang phản hồi',
    starting: 'Đang khởi động',
    stale: 'Mất phản hồi',
    missing: 'Chưa có worker phản hồi',
  }
  return (
    <section
      className="ota-panel ota-queue"
      aria-label={labelUi('Quản lý tác vụ Channex')}
      aria-busy={Boolean(busy)}
    >
      <header className="ota-queue-header">
        <div>
          <h3>{labelUi('Tác vụ Channex của khách sạn')}</h3>
          <p>
            {pms.tenant?.name} · {labelUi('Kết nối API và tác vụ đồng bộ có trạng thái riêng.')}
          </p>
        </div>
        <button
          type="button"
          className="ota-button"
          disabled={Boolean(busy)}
          onClick={() => {
            setError('')
            reload().catch((e) => {
              if (active.current) setError(e.message)
            })
          }}
        >
          {labelUi('Tải lại tác vụ')}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? (
        !error && <p role="status">{labelUi('Đang tải tác vụ…')}</p>
      ) : (
        <>
          <dl className="ota-queue-summary">
            <div>
              <dt>{labelUi('Worker Channex')}</dt>
              <dd className={data.worker.status === 'ok' ? 'is-healthy' : 'needs-attention'}>
                {labelUi(workerLabels[data.worker.status] || 'Chưa xác định')}
              </dd>
            </div>
            <div>
              <dt>{labelUi('Phản hồi gần nhất')}</dt>
              <dd>
                {time(data.worker.lastSeenAt)}
                {Number.isFinite(data.worker.ageSeconds) && (
                  <small>
                    {' · '}
                    {data.worker.ageSeconds}s {labelUi('trước')}
                  </small>
                )}
              </dd>
            </div>
            <div>
              <dt>{labelUi('Lượt kiểm tra hoàn tất gần nhất')}</dt>
              <dd>{time(data.worker.lastSuccessAt)}</dd>
            </div>
          </dl>
          {Number.isFinite(data.worker.intervalSeconds) && (
            <p>
              Heartbeat {data.worker.intervalSeconds}s · {labelUi('Mất phản hồi sau')}{' '}
              {data.worker.staleAfterSeconds}s.{' '}
              {labelUi('Worker hoạt động không đồng nghĩa giá đã được OTA cập nhật.')}
            </p>
          )}
          <div className="ota-queue-counts" aria-label={labelUi('Số lượng tác vụ theo trạng thái')}>
            {Object.entries(data.counts).map(([status, count]) => (
              <span key={status}>
                <span>{labelUi(channelJobStatuses[status] || status)}</span>
                <strong>{count}</strong>
              </span>
            ))}
          </div>
          <details className="ota-queue-settings">
            <summary>
              {labelUi('Chính sách xử lý tự động')}
              {data.policy && (
                <span>
                  {labelUi(
                    data.policy.invalid
                      ? 'Cần kiểm tra cấu hình'
                      : !data.policy.enabled
                        ? 'Đang tạm dừng'
                        : Object.keys(data.policy.haltedKinds).length
                          ? 'Một số nhóm đã dừng do lỗi'
                          : 'Đang bật',
                  )}
                </span>
              )}
            </summary>
            <QueuePolicyControls
              policy={data.policy}
              canWrite={canWrite}
              busy={policyBusy}
              request={policyRequest}
              onSaved={(result) => {
                setData(result)
                setMessage('Đã cập nhật chính sách tự động. Không cần duyệt từng tác vụ.')
                onChanged?.()
              }}
              onError={setError}
            />
          </details>
          {data.worker.status !== 'ok' && (
            <p className="ota-field-hint">
              {labelUi(
                'Có thể xử lý từng tác vụ tại đây. Để tự động nhận booking và gửi giá thường xuyên, quản trị server cần chạy worker Channex.',
              )}
            </p>
          )}
          {!data.webhookRegistrationAvailable && (
            <p>
              {labelUi(
                'Chưa cấu hình địa chỉ HTTPS nhận webhook. Kết nối API vẫn sử dụng được; booking có thể nhận qua kiểm tra feed.',
              )}
            </p>
          )}
          <details className="ota-queue-manual">
            <summary>{labelUi('Công cụ xử lý thủ công khi cần khắc phục sự cố')}</summary>
            <label className="ota-toggle">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={Boolean(busy) || !canWrite}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>
                {labelUi(
                  'Tôi xác nhận thực hiện tác vụ đã chọn cho khách sạn này, gồm gửi dữ liệu hoặc nhận booking từ Channex.',
                )}
              </span>
            </label>
            <div className="ota-page-actions">
              <button
                type="button"
                className="ota-button"
                disabled={Boolean(busy) || !confirmed || !canWrite || !data.connection?.active}
                onClick={() => action('feed', { kind: 'pull_bookings' })}
              >
                {labelUi('Kiểm tra booking ngay')}
              </button>
              <button
                type="button"
                className="ota-button"
                disabled={
                  Boolean(busy) ||
                  !confirmed ||
                  !canWrite ||
                  !data.connection?.active ||
                  !data.webhookRegistrationAvailable
                }
                onClick={() => action('webhook', { kind: 'setup_webhook' })}
              >
                {labelUi('Thiết lập webhook ngay')}
              </button>
            </div>
          </details>
          <details className="ota-queue-items">
            <summary>
              {labelUi('Danh sách tác vụ cần xử lý')} · {data.items.length}
            </summary>
            <div className="ota-queue-table-scroll">
              <table className="channex-table">
                <colgroup>
                  <col />
                  <col />
                  <col />
                  <col />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>{labelUi('Tác vụ')}</th>
                    <th>{labelUi('Trạng thái')}</th>
                    <th>{labelUi('Thời điểm xử lý')}</th>
                    <th>{labelUi('Nội dung / cần xử lý')}</th>
                    <th>{labelUi('Thao tác')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{labelUi(channelJobLabel(row))}</strong>
                        <details className="ota-support-ids">
                          <summary>{labelUi('Mã tác vụ')}</summary>
                          <code>{row.id}</code>
                          {row.queueEvent && <small>{row.queueEvent}</small>}
                        </details>
                      </td>
                      <td>
                        <span
                          className={`ota-status ota-status--${Object.hasOwn(channelJobStatuses, row.status) ? row.status : 'neutral'}`}
                        >
                          {labelUi(channelJobStatuses[row.status] || 'Chưa rõ trạng thái')}
                        </span>
                        <small>
                          {row.attempts} {labelUi('lần xử lý')}
                        </small>
                      </td>
                      <td>{time(row.availableAt)}</td>
                      <td>
                        {row.errorCode && (
                          <p>{labelUi(channelErrorMessage(row.errorCode, row.failure))}</p>
                        )}
                        {(row.waitingReason || row.blockedReason) && (
                          <p>{labelUi(row.waitingReason || row.blockedReason)}</p>
                        )}
                        {row.providerTasks?.length > 0 && (
                          <details className="ota-support-ids">
                            <summary>{labelUi('Phản hồi Channex')}</summary>
                            <ProviderTasks tasks={row.providerTasks} />
                          </details>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ota-button"
                          disabled={
                            Boolean(busy) ||
                            !confirmed ||
                            !canWrite ||
                            (!row.canRun && !row.canRetry)
                          }
                          title={
                            row.blockedReason ||
                            (!confirmed
                              ? labelUi(
                                  'Xác nhận trong công cụ xử lý thủ công trước khi thực hiện.',
                                )
                              : undefined)
                          }
                          onClick={() => action(row.id, {}, row)}
                        >
                          {labelUi(row.canRetry ? 'Thử lại ngay' : 'Xử lý ngay')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!data.items.length && <p>{labelUi('Không có tác vụ đang chờ hoặc cần xử lý.')}</p>}
            <p className="ota-field-hint">
              {labelUi(
                'Hiển thị tối đa 25 tác vụ cần xử lý. Dùng bảng lịch sử bên dưới để lọc và xem toàn bộ. Xử lý ngay vẫn tuân thủ quyền, đối soát tồn phòng và nhịp gửi Channex.',
              )}
            </p>
          </details>
        </>
      )}
    </section>
  )
}
