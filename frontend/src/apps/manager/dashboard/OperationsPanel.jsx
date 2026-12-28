import { formatDateTime } from '../../../shared/lib/date.js'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { usePms } from '../../pms/data/usePms'
import { tr as labelUi, useI18n } from '../../../shared/i18n/useI18n.js'
import { operationAge, operationsNeedAttention, workerState } from './operationsPresentation.js'
import './OperationsPanel.css'

export default function OperationsPanel() {
  useI18n()
  const { requestSystem } = usePms()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    let current = true
    requestSystem('/api/admin/operations')
      .then((data) => {
        if (current) setResult({ revision, data })
      })
      .catch((error) => {
        if (current) setResult({ revision, error: error.message })
      })
    return () => {
      current = false
    }
  }, [requestSystem, revision])
  const loading = result?.revision !== revision
  const data = loading ? null : result?.data
  const channels = data?.channels
  const checkedAt =
    data?.checkedAt && Number.isFinite(Date.parse(data.checkedAt))
      ? formatDateTime(data.checkedAt)
      : null
  return (
    <section
      className="manager-panel operations-panel"
      aria-labelledby="operations-title"
      aria-busy={loading}
    >
      <div className="dashboard-panel-heading">
        <div>
          <h3 id="operations-title">{labelUi('Tình trạng vận hành')}</h3>
          <p>
            {checkedAt
              ? labelUi(`Ghi nhận lúc ${checkedAt}. Tải lại để xem trạng thái mới.`)
              : labelUi('Theo dõi trạng thái phản hồi của các tác vụ nền.')}
          </p>
        </div>
        <button
          type="button"
          className="manager-button"
          disabled={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={16} aria-hidden="true" />
          {labelUi('Tải lại vận hành')}
        </button>
      </div>
      {loading ? (
        <p className="operations-message" role="status">
          {labelUi('Đang kiểm tra vận hành…')}
        </p>
      ) : result?.error ? (
        <p className="operations-message operations-warning" role="alert">
          {labelUi('Không tải được trạng thái:')} {result.error}{' '}
          {labelUi('Chọn Tải lại vận hành để thử lại.')}
        </p>
      ) : (
        data && (
          <>
            {operationsNeedAttention(data) && (
              <p className="operations-message operations-warning" role="status">
                {labelUi('Cần kiểm tra tác vụ nền chưa phản hồi.')}
              </p>
            )}
            <dl className="operations-workers">
              {[
                ['channels', 'Đồng bộ OTA'],
                ['housekeeping', 'Lập kế hoạch buồng'],
              ].map(([kind, label]) => {
                const worker = data.workers[kind]
                const latestSuccess = worker.instances
                  .map((row) => row.lastSuccessAgeSeconds)
                  .filter(Number.isFinite)
                  .sort((a, b) => a - b)[0]
                return (
                  <div key={kind}>
                    <dt>{labelUi(label)}</dt>
                    <dd
                      className={
                        worker.required && worker.status !== 'ok' ? 'operations-warning' : ''
                      }
                    >
                      {labelUi(workerState(worker))}
                    </dd>
                    <dd>
                      {labelUi('Hoàn tất vòng gần nhất:')} {labelUi(operationAge(latestSuccess))}
                    </dd>
                    {worker.uncoveredTenantCount > 0 && (
                      <dd>
                        {labelUi(
                          `${worker.uncoveredTenantCount} khách sạn chưa được phủ bởi tác vụ đang phản hồi.`,
                        )}
                      </dd>
                    )}
                  </div>
                )
              })}
            </dl>
            {channels && (
              <dl className="operations-queue">
                <div>
                  <dt>{labelUi('Đang chờ / đang chạy')}</dt>
                  <dd>
                    {channels.counts.queued} / {channels.counts.processing}
                  </dd>
                </div>
                <div>
                  <dt>{labelUi('Tác vụ chờ lâu nhất')}</dt>
                  <dd>
                    {channels.counts.queued + channels.counts.processing
                      ? labelUi(operationAge(channels.oldestPendingAgeSeconds))
                      : labelUi('Không có tác vụ chờ')}
                  </dd>
                </div>
                <div>
                  <dt>{labelUi('Tác vụ thất bại')}</dt>
                  <dd>{channels.counts.failed}</dd>
                </div>
                <div>
                  <dt>{labelUi('Booking cần kiểm tra')}</dt>
                  <dd>{channels.openReviewCount}</dd>
                </div>
                <div>
                  <dt>{labelUi('Booking cần kiểm tra lâu nhất')}</dt>
                  <dd>
                    {channels.openReviewCount
                      ? labelUi(operationAge(channels.oldestReviewAgeSeconds))
                      : labelUi('Không có booking chờ kiểm tra')}
                  </dd>
                </div>
                <div>
                  <dt>{labelUi('Khách sạn chờ gửi lại tồn/giá')}</dt>
                  <dd>{channels.dirtyTenantCount ?? labelUi('Chưa có dữ liệu')}</dd>
                </div>
                <div>
                  <dt>{labelUi('Tồn/giá chờ gửi lâu nhất')}</dt>
                  <dd>
                    {channels.dirtyTenantCount
                      ? labelUi(operationAge(channels.oldestDirtyAgeSeconds))
                      : labelUi('Không có tồn/giá chờ gửi')}
                  </dd>
                </div>
              </dl>
            )}
            <Link to="/manager/channex" className="dashboard-panel-footer">
              {labelUi('Mở tích hợp Channex để kiểm tra các khách sạn')}
            </Link>
          </>
        )
      )}
    </section>
  )
}
