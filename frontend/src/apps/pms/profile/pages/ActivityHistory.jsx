import { useEffect, useState } from 'react'
import { History, RefreshCw } from 'lucide-react'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { formatDateTime } from '../../../../shared/lib/date.js'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { usePms } from '../../data/usePms.js'
import { activityCategories, activityEntity, activityLabel } from './activityLabels.js'
import './ActivityHistory.css'

export default function ActivityHistory() {
  const { tenantId, tenant, user, role, settings, requestTenant } = usePms()
  const owner = role === 'HOTEL_OWNER'
  const empty = { scope: owner ? 'all' : 'own', from: '', to: '', category: '' }
  const [draft, setDraft] = useState(empty),
    [filters, setFilters] = useState(empty)
  const [valid, setValid] = useState({ from: true, to: true })
  const [page, setPage] = useState(1),
    [revision, setRevision] = useState(0)
  const [dateKey, setDateKey] = useState(0)
  const [result, setResult] = useState(null)
  const params = new URLSearchParams({
    scope: owner ? filters.scope : 'own',
    page: String(page),
    pageSize: '25',
  })
  if (filters.from) params.set('start_date', filters.from)
  if (filters.to) params.set('end_date', filters.to)
  if (filters.category) params.set('category', filters.category)
  const path = '/activity?' + params
  const key = JSON.stringify([tenantId, user?.id, path, revision])
  useEffect(() => {
    if (!tenantId) return
    let current = true
    requestTenant(path)
      .then((data) => {
        if (current) setResult({ key, requestTenant, data })
      })
      .catch((failure) => {
        if (current)
          setResult({
            key,
            requestTenant,
            error: failure.message || 'Không tải được lịch sử thao tác.',
          })
      })
    return () => {
      current = false
    }
  }, [requestTenant, path, key, tenantId])
  const loaded = result?.key === key && result.requestTenant === requestTenant
  const data = loaded ? result.data : null,
    error = loaded ? result.error : ''
  const loading = Boolean(tenantId && !loaded)
  const invalid =
    !valid.from || !valid.to || Boolean(draft.from && draft.to && draft.from > draft.to)
  const update = (field, value) => setDraft((current) => ({ ...current, [field]: value }))
  function apply(event) {
    event.preventDefault()
    if (invalid) return
    setFilters({ ...draft })
    setPage(1)
  }
  const pagination = data?.pagination
  return (
    <section className="profile-activity" aria-labelledby="profile-activity-title">
      <header className="profile-activity-heading">
        <div>
          <h2 id="profile-activity-title">
            <History size={19} aria-hidden="true" />
            {labelUi('Lịch sử thao tác')}
          </h2>
          <p>
            {tenant?.name || labelUi('Khách sạn đang chọn')} ·{' '}
            {labelUi(
              owner
                ? 'Chủ khách sạn xem thao tác của mình và toàn bộ nhân viên thuộc khách sạn này.'
                : 'Bạn chỉ xem các thao tác do chính mình thực hiện tại khách sạn này.',
            )}
          </p>
        </div>
        <button
          type="button"
          className="pms-profile-button"
          disabled={!tenantId || loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={15} aria-hidden="true" />
          {labelUi('Tải lại')}
        </button>
      </header>
      {!tenantId ? (
        <p role="status">{labelUi('Chọn khách sạn để xem lịch sử thao tác.')}</p>
      ) : (
        <>
          <form className="profile-activity-filters" onSubmit={apply}>
            {owner && (
              <label>
                {labelUi('Phạm vi')}
                <select
                  value={draft.scope}
                  onChange={(event) => update('scope', event.target.value)}
                >
                  <option value="all">{labelUi('Toàn bộ khách sạn')}</option>
                  <option value="own">{labelUi('Thao tác của tôi')}</option>
                </select>
              </label>
            )}
            <label>
              {labelUi('Từ ngày')}
              <DateInput
                key={`from:${dateKey}`}
                value={draft.from}
                aria-label={labelUi('Lịch sử từ ngày')}
                onChange={(value) => update('from', value)}
                onValidityChange={(value) => setValid((current) => ({ ...current, from: value }))}
              />
            </label>
            <label>
              {labelUi('Đến ngày')}
              <DateInput
                value={draft.to}
                key={`to:${dateKey}`}
                aria-label={labelUi('Lịch sử đến ngày')}
                onChange={(value) => update('to', value)}
                onValidityChange={(value) => setValid((current) => ({ ...current, to: value }))}
              />
            </label>
            <label>
              {labelUi('Nhóm thao tác')}
              <select
                value={draft.category}
                onChange={(event) => update('category', event.target.value)}
              >
                <option value="">{labelUi('Tất cả thao tác')}</option>
                {activityCategories.map(([value, name]) => (
                  <option key={value} value={value}>
                    {labelUi(name)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="pms-profile-button is-primary" disabled={invalid}>
              {labelUi('Lọc lịch sử')}
            </button>
            <button
              type="button"
              className="pms-profile-button"
              onClick={() => {
                setDraft(empty)
                setFilters(empty)
                setPage(1)
                setDateKey((value) => value + 1)
                setValid({ from: true, to: true })
              }}
            >
              {labelUi('Xóa bộ lọc')}
            </button>
          </form>
          {invalid && (
            <p role="alert" className="pms-profile-feedback is-error">
              {labelUi('Chọn khoảng ngày hợp lệ, Đến ngày không trước Từ ngày.')}
            </p>
          )}
          <p className="profile-activity-hint">
            {labelUi(
              'Hiển thị các thao tác đã được hệ thống ghi nhận tại khách sạn. Thời gian theo múi giờ khách sạn.',
            )}{' '}
            ({data?.timezone || settings?.timezone || 'Asia/Ho_Chi_Minh'})
          </p>
          {loading && <p role="status">{labelUi('Đang tải lịch sử thao tác…')}</p>}
          {error && (
            <div role="alert" className="pms-profile-feedback is-error">
              {error}{' '}
              <button
                type="button"
                className="pms-profile-button"
                onClick={() => setRevision((value) => value + 1)}
              >
                {labelUi('Thử lại')}
              </button>
            </div>
          )}
          {data && (
            <>
              <p className="profile-activity-count">
                {pagination.totalItems} {labelUi('lượt thao tác')} ·{' '}
                {labelUi(data.scope === 'all' ? 'Toàn bộ khách sạn' : 'Thao tác của tôi')}
              </p>
              {data.auditLogs.length ? (
                <div className="profile-activity-table">
                  <table>
                    <thead>
                      <tr>
                        <th>{labelUi('Thời gian')}</th>
                        <th>{labelUi('Người thực hiện')}</th>
                        <th>{labelUi('Thao tác')}</th>
                        <th>{labelUi('Đối tượng')}</th>
                        <th>IP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.auditLogs.map((entry) => (
                        <tr key={entry.id}>
                          <td data-label={labelUi('Thời gian')}>
                            <time dateTime={entry.createdAt}>
                              {formatDateTime(entry.createdAt, data.timezone)}
                            </time>
                          </td>
                          <td data-label={labelUi('Người thực hiện')}>
                            {entry.userName ||
                              (entry.userId
                                ? labelUi('Người dùng không còn trong danh sách')
                                : labelUi('Hệ thống'))}
                            {entry.userId === user?.id && <small>{labelUi('Bạn')}</small>}
                          </td>
                          <td data-label={labelUi('Thao tác')}>
                            {labelUi(activityLabel(entry.event))}
                          </td>
                          <td data-label={labelUi('Đối tượng')}>
                            {labelUi(activityEntity(entry.entityType))}
                            <small>{entry.entityId}</small>
                          </td>
                          <td data-label="IP">{entry.ipAddress || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p role="status" className="profile-activity-empty">
                  {labelUi('Chưa có thao tác phù hợp với bộ lọc đã chọn.')}
                </p>
              )}
              <footer className="profile-activity-pagination">
                <span>
                  {labelUi('Trang')} {pagination.page} / {Math.max(1, pagination.totalPages)}
                </span>
                <div>
                  <button
                    type="button"
                    className="pms-profile-button"
                    disabled={page <= 1}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    {labelUi('Trước')}
                  </button>
                  <button
                    type="button"
                    className="pms-profile-button"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage((value) => value + 1)}
                  >
                    {labelUi('Sau')}
                  </button>
                </div>
              </footer>
            </>
          )}
        </>
      )}
    </section>
  )
}
