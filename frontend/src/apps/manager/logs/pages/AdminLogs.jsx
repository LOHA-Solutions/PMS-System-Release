import { useEffect, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { usePms } from '../../../pms/data/usePms'
import { formatDateTime } from '../../../../shared/lib/date.js'
import { tr, useI18n } from '../../../../shared/i18n/useI18n.js'
import './AdminLogs.css'

export default function AdminLogs() {
  useI18n()
  const { searchQuery = '' } = useOutletContext() || {}
  const { user, authGeneration, getSystemAudit } = usePms()
  const [page, setPage] = useState(1)
  const [eventDraft, setEventDraft] = useState('')
  const [event, setEvent] = useState('')
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const canView = user?.globalRole === 'SUPER_ADMIN' && user.active !== false

  useEffect(() => {
    let current = true
    Promise.resolve()
      .then(() => {
        if (!current) return null
        setLoading(true)
        setResult(null)
        setError('')
        return canView ? getSystemAudit(page, event) : null
      })
      .then((data) => {
        if (current) setResult(data)
      })
      .catch((err) => {
        if (current) setError(err.message)
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [getSystemAudit, page, event, revision, canView, user?.id, authGeneration])

  if (!canView) return <p role="alert">{tr('Bạn không có quyền quản trị phần này (403).')}</p>

  const query = searchQuery.trim().toLowerCase()
  const rows = (result?.auditLogs || []).filter((row) =>
    [row.userName, row.userId, row.tenantId, row.event, row.entityId, row.ipAddress]
      .join(' ')
      .toLowerCase()
      .includes(query),
  )
  const total = result?.pagination.totalItems || 0

  return (
    <section className="manager-page admin-logs" aria-busy={loading}>
      <div className="manager-page-heading">
        <div>
          <h2>{tr('Nhật ký hệ thống')}</h2>
          <p>{tr('Nhật ký kiểm toán toàn hệ thống')}</p>
        </div>
        <button
          className="manager-button"
          disabled={loading}
          onClick={() => setRevision((v) => v + 1)}
        >
          <RefreshCw size={16} /> {tr('Làm mới')}
        </button>
      </div>
      <form
        className="admin-logs-filters"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
          setEvent(eventDraft.trim())
        }}
      >
        <label>
          {tr('Sự kiện')}
          <input
            value={eventDraft}
            maxLength={80}
            onChange={(e) => setEventDraft(e.target.value)}
          />
        </label>
        <button className="manager-button" disabled={loading}>
          {tr('Lọc')}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">{tr('Đang tải…')}</p>}
      {result && (
        <>
          {query && (
            <p role="status">
              {tr('Tìm kiếm trong trang hiện tại')}: {rows.length}
            </p>
          )}
          <div className="manager-panel manager-table-wrap">
            <table className="manager-table">
              <caption className="visually-hidden">{tr('Nhật ký hệ thống')}</caption>
              <thead>
                <tr>
                  {[
                    'Thời gian',
                    'Người dùng',
                    'Khách sạn',
                    'Sự kiện',
                    'Đối tượng',
                    'Địa chỉ IP',
                    'Chi tiết',
                  ].map((label) => (
                    <th key={label} scope="col">
                      {tr(label)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDateTime(row.createdAt)}</td>
                    <td>{row.userName || row.userId || tr('Hệ thống')}</td>
                    <td>{row.tenantId || '—'}</td>
                    <td>{row.event}</td>
                    <td>
                      {row.entityType} · {row.entityId}
                    </td>
                    <td>{row.ipAddress || '—'}</td>
                    <td>
                      <details>
                        <summary>{tr('Chi tiết')}</summary>
                        <pre>{JSON.stringify(row.details, null, 2)}</pre>
                      </details>
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={7}>{tr('Chưa có thao tác được ghi nhận.')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="admin-logs-pagination">
            <button
              className="manager-button"
              disabled={loading || page <= 1}
              onClick={() => setPage((v) => v - 1)}
            >
              {tr('Trước')}
            </button>
            <span>
              {tr('Trang')} {page} / {Math.max(1, Math.ceil(total / 50))} · {total}
            </span>
            <button
              className="manager-button"
              disabled={loading || page * 50 >= total}
              onClick={() => setPage((v) => v + 1)}
            >
              {tr('Sau')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
