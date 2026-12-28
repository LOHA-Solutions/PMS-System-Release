import FormDialog from '../../components/FormDialog.jsx'
import DateInput from '../../../../shared/components/DateInput.jsx'
import { formatDateTime } from '../../../../shared/lib/date.js'
import { tr as labelUi, t as tUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  BedDouble,
  CalendarDays,
  Check,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Link2,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import { usePms } from '../../data/usePms'
import { today, addDays } from '../../data/model'
import { useChannels } from '../useChannels'
import { mappingCatalogState } from '../catalog'
import {
  connectionFormState,
  connectionStatus,
  mappingStatus,
  syncBlockReason,
  webhookStatus,
} from '../presentation'
import { syncRangeError } from '../integration'
import ChannexSourcePicker from './ChannexSourcePicker'
import BookingOnboarding from './BookingOnboarding'
import AriPreview from './AriPreview'
import RatePlanPricing from '../../../manager/channex/components/RatePlanPricing.jsx'
import ProviderTasks from '../ProviderTasks.jsx'
import '../ChannelManager.css'

function SetupDisclosure({ enabled, title, open = false, children }) {
  if (!enabled) return children
  return (
    <details className="ota-setup-disclosure" open={open}>
      <summary>{labelUi(title)}</summary>
      {children}
    </details>
  )
}

export default function OTA() {
  const pms = usePms()
  return <ChannelWorkspace key={`${pms.tenantId}:${pms.user?.id}`} pms={pms} />
}

export function ChannelWorkspace({
  pms,
  connectionPath = '/id/ota',
  historyPath = '/id/ota-history',
  channelsPath = '/id/settings?section=channels&tab=channels',
  embedded = false,
  query: sharedQuery,
  section = 'all',
}) {
  useI18n()
  const localQuery = useChannels(pms.requestTenant, pms.tenantId, '/channels', !sharedQuery)
  const query = sharedQuery || localQuery
  const [config, setConfig] = useState(null),
    [mapping, setMapping] = useState(null)
  const [pricingPlan, setPricingPlan] = useState(null)
  const [showApiKey, setShowApiKey] = useState(false)
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  const [connectionError, setConnectionError] = useState(null)
  const [range, setRange] = useState({
    start: today(pms.settings.timezone),
    end: addDays(today(pms.settings.timezone), 7),
  })
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const active = useRef(true),
    inFlight = useRef(false),
    configButton = useRef(null),
    mappingButton = useRef(null),
    errorNotice = useRef(null),
    successNotice = useRef(null)
  const access = pms.access('channels.write', 'OTA_SYNC', true)
  const canWrite = access.allowed
  const accessMessage =
    access.reason === 'role'
      ? 'Bạn đang ở chế độ chỉ xem. Chủ khách sạn có thể cấu hình và đồng bộ OTA.'
      : access.message
  const connection = query.data?.connection
  const storageAvailable = query.data?.credentialStorageAvailable === true
  const configState = connectionFormState(config, connection, storageAvailable)
  const rooms = query.data?.roomTypes || [],
    mappings = query.data?.mappings || []
  const status = connectionStatus(connection)
  const webhook = webhookStatus(
    connection,
    query.data?.webhookRegistrationAvailable,
    query.data?.jobs,
  )
  const pullReason = !canWrite
    ? accessMessage
    : syncBlockReason(connection, mappings, 'pull_bookings')
  const pushReason = !canWrite ? accessMessage : syncBlockReason(connection, mappings, 'push_ari')
  const mappedCount = mappings.filter(
    (row) => row.active && !row.pauseRequested && rooms.some((room) => room.id === row.roomTypeId),
  ).length
  const selectedMapping = mappings.find((row) => row.roomTypeId === mapping?.roomTypeId)
  const unmappedRooms = rooms.filter((room) => !mappings.some((row) => row.roomTypeId === room.id))
  const catalog = useChannels(
    pms.requestTenant,
    `${pms.tenantId}:${connection?.environment}:${connection?.propertyId}:${connection?.verifiedAt}`,
    '/channels/catalog',
    Boolean(connection?.credentialsConfigured && (mapping || mappings.length)),
  )
  const catalogState = mappingCatalogState(
    catalog.data,
    mappings,
    mapping,
    pms.settings.currency || 'VND',
  )
  const verifiedTime = connection?.verifiedAt
    ? formatDateTime(connection.verifiedAt, pms.settings.timezone)
    : ''
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (error) errorNotice.current?.focus()
    else if (message) successNotice.current?.focus()
  }, [error, message])

  async function save(path, body) {
    if (inFlight.current || !canWrite) return
    if (path === 'mappings' && !catalogState.canSave) return
    if (path === 'jobs' && body.kind === 'push_ari') {
      const dateError = syncRangeError(body.start, body.end)
      if (dateError) {
        setError(dateError)
        return
      }
    }
    inFlight.current = true
    setBusy(path === 'jobs' ? body.kind : path)
    setError('')
    setMessage('')
    const immediate = path === 'jobs' && body.mode === 'immediate'
    const controller = path === 'config' || immediate ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 30000) : null
    try {
      const result = await pms.requestTenant('/channels/' + path, {
        method: path === 'jobs' ? 'POST' : 'PUT',
        body,
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!active.current) return
      setConfig(null)
      setSourcePickerOpen(false)
      setShowApiKey(false)
      setMapping(null)
      query.refresh()
      const closing = path === 'mappings' && result.pauseRequested
      setMessage({
        text: closing
          ? 'Đã yêu cầu đóng bán trên Channex. Ghép nối tạm dừng ngay khi Channex nhận xong.'
          : path === 'jobs'
            ? immediate
              ? result.syncStatus === 'pending'
                ? 'Channex chưa phản hồi. Tác vụ đang chờ tự thử lại; xem lý do và tiến độ trong lịch sử đồng bộ.'
                : 'Channex đã tiếp nhận đợt cập nhật giá và phòng trống. Mã tác vụ được hiển thị bên dưới; giao nhận OTA được theo dõi riêng.'
              : 'Đã thêm vào hàng đợi. Theo dõi kết quả tại Lịch sử đồng bộ.'
            : path === 'mappings'
              ? 'Đã lưu ghép nối loại phòng.'
              : result.connected
                ? 'Đã kết nối Channex. Bạn có thể tiếp tục ghép phòng và gói giá; webhook được thiết lập riêng.' +
                  (result.webhookWarning ? ' ' + result.webhookWarning : '')
                : 'Đã lưu cấu hình Channex.',
        queued: (path === 'jobs' && (!immediate || result.syncStatus === 'pending')) || closing,
        providerTasks: immediate ? result.providerTasks || [] : [],
      })
    } catch (err) {
      if (active.current) {
        const uncertain = controller?.signal.aborted || err.name === 'AbortError'
        const text = uncertain
          ? immediate
            ? 'Chưa nhận được kết quả đồng bộ trong 30 giây. Channex có thể đã tiếp nhận một phần; kiểm tra lịch sử và mã tác vụ trước khi gửi lại.'
            : 'Chưa nhận được kết quả kết nối trong 30 giây. Tải lại trạng thái trước khi gửi lại; yêu cầu trước có thể đã được lưu.'
          : err.message || 'Không thể kết nối Channex. Kiểm tra Property ID, API key và môi trường.'
        setError(text)
        if (path === 'config' || immediate)
          setConnectionError({ message: text, uncertain, sync: immediate, job: err.details?.job })
      }
    } finally {
      if (timer) clearTimeout(timer)
      inFlight.current = false
      if (active.current) setBusy('')
    }
  }

  function editConnection() {
    setError('')
    setMessage('')
    setShowApiKey(false)
    setConfig({
      environment: connection?.environment || 'staging',
      propertyId: connection?.propertyId || '',
      apiKey: '',
      active: connection?.active ?? true,
    })
  }
  function editMapping(row, roomTypeId = '') {
    setError('')
    setMessage('')
    if (!mapping) catalog.refresh()
    const firstUnmapped = rooms.find(
      (room) => !mappings.some((item) => item.roomTypeId === room.id),
    )
    if (!row && !roomTypeId) {
      roomTypeId = firstUnmapped?.id || rooms[0]?.id || ''
      row = mappings.find((item) => item.roomTypeId === roomTypeId)
    }
    setMapping(
      row
        ? {
            roomTypeId: row.roomTypeId,
            channexRoomTypeId: row.channexRoomTypeId,
            channexRatePlanId: row.channexRatePlanId,
            inboundRatePlanIds: row.inboundRatePlanIds || [],
            active: row.pauseRequested ? false : row.active,
          }
        : {
            roomTypeId: roomTypeId || firstUnmapped?.id || rooms[0]?.id || '',
            channexRoomTypeId: '',
            channexRatePlanId: '',
            inboundRatePlanIds: [],
            active: true,
          },
    )
  }

  return (
    <div className={`ota-page${embedded ? ' ota-page--embedded' : ''}`}>
      {connectionError && (
        <FormDialog
          title={labelUi(
            connectionError.sync
              ? 'Chưa hoàn tất đồng bộ Channex'
              : connectionError.uncertain
                ? 'Chưa xác nhận kết nối Channex'
                : 'Không thể kết nối Channex',
          )}
          error={connectionError.message}
          onClose={() => setConnectionError(null)}
        >
          <ProviderTasks tasks={connectionError.job?.providerTasks} />
          {connectionError.sync && (
            <Link to={historyPath} onClick={() => setConnectionError(null)}>
              {labelUi('Mở lịch sử đồng bộ để đối chiếu')}
            </Link>
          )}
          <div className="ota-page-actions">
            <button
              type="button"
              className="ota-button"
              onClick={() => {
                if (connectionError.uncertain) {
                  if (!connectionError.sync) {
                    setConfig(null)
                    setSourcePickerOpen(false)
                  }
                  query.refresh()
                }
                setConnectionError(null)
              }}
            >
              {labelUi(
                connectionError.sync
                  ? 'Tải lại trạng thái đồng bộ'
                  : connectionError.uncertain
                    ? 'Tải lại trạng thái kết nối'
                    : 'Quay lại chỉnh sửa',
              )}
            </button>
          </div>
        </FormDialog>
      )}
      {section === 'all' && (
        <header className="ota-page-header">
          <div>
            {!embedded && <p className="ota-eyebrow">{labelUi('PHÂN PHỐI & BÁN PHÒNG')}</p>}
            {embedded ? (
              <h2>{labelUi('Kết nối, ghép phòng & đồng bộ')}</h2>
            ) : (
              <h1>{labelUi('Kênh OTA')}</h1>
            )}
            <p>
              {labelUi(
                'Thiết lập một lần, sau đó gửi giá và phòng trống hoặc nhận đặt phòng ngay tại đây.',
              )}
            </p>
          </div>
          <div className="ota-page-actions">
            <button
              className="ota-button ota-button--secondary"
              disabled={!!busy || query.loading}
              onClick={query.refresh}
            >
              <RefreshCw size={16} className={query.loading ? 'ota-spin' : ''} aria-hidden="true" />{' '}
              {tUi('common.reset')}
            </button>
          </div>
        </header>
      )}
      {!embedded && (
        <nav className="ota-tabs" aria-label={tUi('nav.channelManagement')}>
          <Link className="ota-tab is-active" aria-current="page" to={connectionPath}>
            <Link2 size={16} aria-hidden="true" /> {labelUi('Kết nối Channex')}
          </Link>
          <Link className="ota-tab" to={historyPath}>
            <Clock3 size={16} aria-hidden="true" /> {labelUi('Lịch sử đồng bộ')}
          </Link>
        </nav>
      )}
      {(error || query.error) && (
        <div ref={errorNotice} tabIndex={-1} className="ota-notice ota-notice--error" role="alert">
          <Info size={18} aria-hidden="true" />
          <span>{labelUi(error || query.error)}</span>
          {query.error && (
            <button className="ota-button ota-button--small" onClick={query.refresh}>
              {tUi('common.retry')}
            </button>
          )}
        </div>
      )}
      {message && (
        <div
          ref={successNotice}
          tabIndex={-1}
          className="ota-notice ota-notice--success"
          role="status"
        >
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{labelUi(message.text)}</span>
          {message.queued && (
            <Link to={historyPath}>
              {labelUi('Xem lịch sử')} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          )}
        </div>
      )}
      {message?.providerTasks?.length > 0 && <ProviderTasks tasks={message.providerTasks} />}
      {!canWrite && (
        <div className="ota-notice ota-notice--info" role="status">
          <ShieldCheck size={18} aria-hidden="true" />
          <span>{labelUi(accessMessage)}</span>
        </div>
      )}
      {query.loading && (
        <div className="ota-state ota-state--loading" role="status">
          <RefreshCw size={24} className="ota-spin" aria-hidden="true" />
          <p>{labelUi('Đang tải thông tin kênh OTA…')}</p>
        </div>
      )}
      {query.data && (
        <>
          {['all', 'connection'].includes(section) && (
            <section className="ota-panel ota-connection" aria-labelledby="ota-connection-title">
              <div className="ota-section-header">
                <div className="ota-provider">
                  <span className="ota-provider-logo" aria-hidden="true">
                    <Link2 size={26} />
                  </span>
                  <div>
                    <div className="ota-title-line">
                      <h2 id="ota-connection-title">Channex</h2>
                      <span className={`ota-status ota-status--${status.tone}`}>
                        <span className="ota-status-dot" />
                        {status.label}
                      </span>
                    </div>
                    <p>{labelUi('Một kết nối, quản lý các kênh bán phòng.')}</p>
                  </div>
                </div>
                {canWrite && (
                  <button
                    ref={configButton}
                    className={`ota-button ${connection ? 'ota-button--secondary' : 'ota-button--primary'}`}
                    disabled={!!busy}
                    aria-haspopup="dialog"
                    aria-controls="ota-connection-form"
                    onClick={editConnection}
                  >
                    <Settings2 size={16} aria-hidden="true" />
                    {connection ? labelUi('Chỉnh sửa kết nối') : labelUi('Nhập mã & khóa API')}
                  </button>
                )}
              </div>
              {canWrite &&
                ['SUPER_ADMIN', 'SYSTEM_MANAGER'].includes(pms.user?.globalRole) &&
                (!connection?.credentialsConfigured || !connection?.verifiedAt) && (
                  <>
                    <div className="ota-source-entry">
                      <div>
                        <strong>{labelUi('Đã có khách sạn trên Channex?')}</strong>
                        <p>
                          {labelUi(
                            'Chọn theo tên từ tài khoản đã cấu hình, không cần nhập lại mã và khóa API.',
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="ota-button ota-button--secondary"
                        disabled={Boolean(busy) || Boolean(config)}
                        aria-haspopup="dialog"
                        onClick={() => setSourcePickerOpen(true)}
                      >
                        <Link2 size={16} aria-hidden="true" />
                        {labelUi('Chọn khách sạn có sẵn')}
                      </button>
                    </div>
                    {sourcePickerOpen && (
                      <FormDialog
                        title={labelUi('Chọn khách sạn Channex')}
                        busy={Boolean(busy)}
                        error={error}
                        onClose={() => setSourcePickerOpen(false)}
                      >
                        <ChannexSourcePicker
                          pms={pms}
                          disabled={Boolean(busy)}
                          storageAvailable={storageAvailable}
                          onConnect={(body) => save('config', body)}
                        />
                      </FormDialog>
                    )}
                  </>
                )}
              {config ? (
                <FormDialog
                  title={labelUi('Kết nối Channex')}
                  busy={Boolean(busy)}
                  error={error}
                  onClose={() => setConfig(null)}
                >
                  <form
                    id="ota-connection-form"
                    className="ota-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      save('config', config)
                    }}
                  >
                    <fieldset disabled={!!busy || !canWrite}>
                      <div className="ota-form-heading">
                        <h3>
                          {connection ? labelUi('Chỉnh sửa kết nối') : labelUi('Thiết lập Channex')}
                        </h3>
                        <p>
                          {labelUi(
                            'Nhập mã khách sạn và khóa API. LOHA kiểm tra kết nối trước khi lưu cho',
                          )}{' '}
                          {pms.tenant?.name}.
                        </p>
                      </div>
                      <div className="ota-form-grid">
                        <label className="ota-field">
                          {labelUi('Môi trường')}
                          <select
                            value={config.environment}
                            onChange={(event) =>
                              setConfig((old) => ({ ...old, environment: event.target.value }))
                            }
                          >
                            <option value="staging">{labelUi('Thử nghiệm (Staging)')}</option>
                            <option value="production">{labelUi('Vận hành (Production)')}</option>
                          </select>
                        </label>
                        <label className="ota-field ota-field--wide">
                          {labelUi('Mã khách sạn Channex (Property ID)')}
                          <input
                            autoFocus
                            required
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                            value={config.propertyId}
                            onChange={(event) =>
                              setConfig((old) => ({
                                ...old,
                                propertyId: event.target.value.trim(),
                              }))
                            }
                          />
                          <span className="ota-field-hint">
                            {labelUi('Lấy Property ID trong tài khoản Channex của khách sạn.')}
                          </span>
                        </label>
                      </div>
                      <div className="ota-api-key-field">
                        <label className="ota-field" htmlFor="ota-api-key">
                          {labelUi('Khóa API Channex')}
                        </label>
                        <div className="ota-secret-input">
                          <input
                            id="ota-api-key"
                            type={showApiKey ? 'text' : 'password'}
                            required={configState.keyRequired}
                            disabled={!storageAvailable}
                            spellCheck={false}
                            autoComplete="new-password"
                            autoCapitalize="none"
                            aria-describedby="ota-api-key-hint"
                            placeholder={
                              connection?.credentialsConfigured
                                ? labelUi('Nhập khóa mới nếu muốn thay thế')
                                : labelUi('Nhập khóa API của khách sạn')
                            }
                            value={config.apiKey}
                            onChange={(event) =>
                              setConfig((old) => ({ ...old, apiKey: event.target.value }))
                            }
                          />
                          <button
                            className="ota-button ota-button--ghost ota-button--small"
                            type="button"
                            disabled={!storageAvailable}
                            aria-label={
                              showApiKey
                                ? labelUi('Ẩn khóa API đang nhập')
                                : labelUi('Hiện khóa API đang nhập')
                            }
                            aria-pressed={showApiKey}
                            aria-controls="ota-api-key"
                            onClick={() => setShowApiKey((value) => !value)}
                          >
                            {showApiKey ? (
                              <EyeOff size={16} aria-hidden="true" />
                            ) : (
                              <Eye size={16} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                        <p id="ota-api-key-hint" className="ota-field-hint">
                          {connection?.credentialsConfigured
                            ? configState.keyRequired
                              ? labelUi(
                                  'Nhập lại khóa API để xác minh khách sạn hoặc môi trường mới.',
                                )
                              : connection.credentialSource === 'environment'
                                ? labelUi(
                                    'Để trống để giữ khóa đang dùng. Nhập khóa để chuyển sang lưu mã hóa trong LOHA.',
                                  )
                                : labelUi('Để trống để giữ khóa đã lưu. Nhập khóa mới để thay thế.')
                            : labelUi(
                                'Khóa được mã hóa khi lưu và không hiển thị lại. Chỉ dùng khóa được cấp quyền cho khách sạn này.',
                              )}
                        </p>
                      </div>
                      {!storageAvailable && (
                        <div
                          className="ota-notice ota-notice--info ota-storage-notice"
                          role="status"
                        >
                          <ShieldCheck size={18} aria-hidden="true" />
                          <span>
                            {labelUi(
                              'Hệ thống chưa bật lưu khóa an toàn. Liên hệ quản trị viên để hoàn tất thiết lập chung trước khi nhập khóa API.',
                            )}
                          </span>
                        </div>
                      )}
                      <label className="ota-toggle">
                        <span>
                          <strong>{labelUi('Cho phép đồng bộ')}</strong>
                          <small>
                            {labelUi('Bật để hệ thống tiếp nhận và xử lý tác vụ đồng bộ.')}
                          </small>
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          checked={config.active}
                          onChange={(event) =>
                            setConfig((old) => ({ ...old, active: event.target.checked }))
                          }
                        />
                        <span className="ota-toggle-track" aria-hidden="true" />
                      </label>
                      {!!query.data.jobs?.length && (
                        <p className="ota-field-hint">
                          <Info size={14} aria-hidden="true" />{' '}
                          {labelUi(
                            'Mã khách sạn và môi trường không thể đổi sau khi có lịch sử đồng bộ.',
                          )}
                        </p>
                      )}
                      <div className="ota-form-actions">
                        <button
                          className="ota-button ota-button--secondary"
                          type="button"
                          onClick={() => {
                            setConfig(null)
                            setShowApiKey(false)
                            setError('')
                            configButton.current?.focus()
                          }}
                        >
                          {tUi('common.cancel')}
                        </button>
                        <button
                          className="ota-button ota-button--primary"
                          type="submit"
                          disabled={!configState.canSave}
                        >
                          <Check size={16} aria-hidden="true" />
                          {busy === 'config'
                            ? labelUi('Đang kiểm tra & lưu…')
                            : config.apiKey.trim() || !connection
                              ? labelUi('Kiểm tra & lưu')
                              : tUi('common.saveChanges')}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </FormDialog>
              ) : (
                <>
                  {connection ? (
                    <>
                      {section === 'connection' && (
                        <div className="ota-connection-summary">
                          <div>
                            <span>{labelUi('Khách sạn PMS')}</span>
                            <strong>{pms.tenant?.name || labelUi('Khách sạn đang chọn')}</strong>
                          </div>
                          <div>
                            <span>{labelUi('Nhận booking qua webhook')}</span>
                            <strong>{webhook.label}</strong>
                            <small>{webhook.hint}</small>
                          </div>
                          <div>
                            <span>{labelUi('Xác minh kết nối gần nhất')}</span>
                            <strong>{verifiedTime || labelUi('Chưa xác minh')}</strong>
                          </div>
                        </div>
                      )}
                      <details className="ota-technical">
                        <summary>{labelUi('Chi tiết kết nối dành cho kỹ thuật')}</summary>
                        <div className="ota-connection-details">
                          <div>
                            <span className="ota-detail-label">{labelUi('MÔI TRƯỜNG')}</span>
                            <strong>
                              {connection.environment === 'production'
                                ? labelUi('Vận hành')
                                : labelUi('Thử nghiệm')}
                              <span className="ota-environment">
                                {connection.environment === 'production' ? 'Production' : 'Staging'}
                              </span>
                            </strong>
                          </div>
                          <div className="ota-property">
                            <span className="ota-detail-label">
                              {labelUi('MÃ KHÁCH SẠN CHANNEX')}
                            </span>
                            <code>{connection.propertyId}</code>
                          </div>
                          <div>
                            <span className="ota-detail-label">{labelUi('XÁC THỰC')}</span>
                            <span
                              className={`ota-credential ${connection.credentialsConfigured ? 'is-ready' : ''}`}
                            >
                              <KeyRound size={14} aria-hidden="true" />
                              <span>
                                {labelUi('Khóa API:')}{' '}
                                {connection.credentialsConfigured
                                  ? connection.credentialSource === 'encrypted'
                                    ? labelUi('Đã lưu mã hóa')
                                    : labelUi('Đang dùng cấu hình cũ')
                                  : labelUi('Chưa cấu hình')}
                              </span>
                            </span>
                            <span className={`ota-credential ${verifiedTime ? 'is-ready' : ''}`}>
                              <CheckCircle2 size={14} aria-hidden="true" />
                              <span>
                                {verifiedTime ? (
                                  <>
                                    {labelUi('Kiểm tra lần cuối:')}{' '}
                                    <time dateTime={connection.verifiedAt}>{verifiedTime}</time>
                                  </>
                                ) : (
                                  labelUi('Chưa kiểm tra kết nối')
                                )}
                              </span>
                            </span>
                            <span className={`ota-status ota-status--${webhook.tone}`}>
                              <ShieldCheck size={14} aria-hidden="true" />
                              Webhook: {webhook.label}
                            </span>
                            <p className="ota-webhook-hint">
                              {webhook.hint}
                              {webhook.tone === 'warning' && (
                                <>
                                  {' '}
                                  <Link to={historyPath}>{labelUi('Xem lịch sử')}</Link>
                                </>
                              )}
                            </p>
                          </div>
                        </div>
                      </details>
                    </>
                  ) : section === 'all' ? (
                    <div className="ota-onboarding">
                      <div>
                        <h3>{labelUi('Bắt đầu phân phối phòng qua Channex')}</h3>
                        <p>
                          {labelUi(
                            'Hoàn tất kết nối một lần để quản lý giá và phòng trống từ LOHA.',
                          )}
                        </p>
                      </div>
                      <ol>
                        <li>
                          <span>01</span>
                          <div>
                            <strong>{labelUi('Thiết lập kết nối')}</strong>
                            <small>{labelUi('Ghép mã khách sạn và xác thực.')}</small>
                          </div>
                        </li>
                        <li>
                          <span>02</span>
                          <div>
                            <strong>{labelUi('Ghép loại phòng')}</strong>
                            <small>{labelUi('Chọn phòng và gói giá tương ứng.')}</small>
                          </div>
                        </li>
                        <li>
                          <span>03</span>
                          <div>
                            <strong>{labelUi('Đồng bộ & theo dõi')}</strong>
                            <small>{labelUi('Gửi dữ liệu và kiểm tra kết quả.')}</small>
                          </div>
                        </li>
                      </ol>
                    </div>
                  ) : (
                    <div className="ota-connection-start">
                      <h3>{labelUi('Liên kết PMS với Channex')}</h3>
                      <p>
                        {labelUi(
                          'Nhập Property ID và khóa API được cấp cho khách sạn. PMS sẽ xác minh trước khi lưu và bật tiếp nhận booking.',
                        )}
                      </p>
                      <p>
                        {labelUi(
                          'Sau khi liên kết, mở Phòng & giá để ghép đúng loại phòng và gói gửi giá.',
                        )}
                      </p>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {['all', 'mapping'].includes(section) && (
            <section className="ota-panel" aria-labelledby="ota-mapping-title">
              <div className="ota-section-header">
                <div>
                  <div className="ota-title-line">
                    <h2 id="ota-mapping-title">{labelUi('Ghép nối loại phòng')}</h2>
                    <span className="ota-count">
                      {mappedCount}/{rooms.length}
                    </span>
                  </div>
                  <p>{labelUi('Ghép phòng tại LOHA với loại phòng và gói giá trên Channex.')}</p>
                </div>
                {canWrite && (
                  <button
                    ref={mappingButton}
                    className="ota-button ota-button--secondary"
                    disabled={!!busy || !rooms.length || !connection}
                    aria-haspopup="dialog"
                    aria-controls="ota-mapping-form"
                    onClick={() => editMapping()}
                  >
                    <Plus size={16} aria-hidden="true" /> {labelUi('Ghép loại phòng')}
                  </button>
                )}
              </div>
              {section === 'mapping' && !mapping && connection && unmappedRooms.length > 0 && (
                <div className="ota-mapping-gaps">
                  <div>
                    <strong>{labelUi('Loại phòng chưa ghép')}</strong>
                    <p>
                      {labelUi(
                        'Chọn từng loại phòng để liên kết với phòng và gói giá tương ứng trên Channex.',
                      )}
                    </p>
                  </div>
                  <ul>
                    {unmappedRooms.map((room) => (
                      <li key={room.id}>
                        {canWrite ? (
                          <button
                            type="button"
                            className="ota-button ota-button--secondary"
                            disabled={!!busy}
                            onClick={() => editMapping(null, room.id)}
                          >
                            <Plus size={14} aria-hidden="true" />
                            {room.name}
                          </button>
                        ) : (
                          <span>{room.name}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {mapping && (
                <FormDialog
                  title={labelUi('Ghép phòng và gói giá')}
                  busy={Boolean(busy)}
                  error={error}
                  onClose={() => setMapping(null)}
                >
                  <form
                    id="ota-mapping-form"
                    className="ota-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      save('mappings', mapping)
                    }}
                  >
                    <fieldset disabled={!!busy || !canWrite}>
                      <div className="ota-form-heading">
                        <h3>{labelUi('Ghép phòng và gói giá')}</h3>
                        <p>
                          {labelUi(
                            'Mỗi loại phòng có một gói chính gửi giá; có thể chọn thêm gói chỉ nhận booking.',
                          )}
                        </p>
                      </div>
                      <div className="ota-catalog-toolbar">
                        <span role="status">
                          {catalog.loading
                            ? labelUi('Đang tải phòng và gói giá từ Channex…')
                            : catalog.data
                              ? labelUi(
                                  `Danh mục của khách sạn Channex · ${connection.environment === 'production' ? 'Production' : 'Staging'}`,
                                )
                              : catalog.error
                                ? labelUi('Chưa tải được danh mục Channex.')
                                : labelUi('Lưu khóa API để lấy danh mục phòng và gói giá.')}
                        </span>
                        <button
                          className="ota-button ota-button--secondary ota-button--small"
                          type="button"
                          disabled={catalog.loading || !connection?.credentialsConfigured}
                          onClick={catalog.refresh}
                        >
                          <RefreshCw size={14} aria-hidden="true" /> {labelUi('Tải lại danh mục')}
                        </button>
                      </div>
                      {catalog.error && (
                        <div className="ota-notice ota-notice--error" role="alert">
                          <Info size={16} aria-hidden="true" />
                          <span>
                            {catalog.error}{' '}
                            {labelUi('Bạn vẫn có thể đổi trạng thái ghép nối đã lưu.')}
                          </span>
                        </div>
                      )}
                      <div className="ota-form-grid">
                        <label className="ota-field">
                          {labelUi('Loại phòng LOHA')}
                          <select
                            autoFocus
                            required
                            value={mapping.roomTypeId}
                            onChange={(event) =>
                              editMapping(
                                mappings.find((row) => row.roomTypeId === event.target.value),
                                event.target.value,
                              )
                            }
                          >
                            {rooms.map((room) => (
                              <option key={room.id} value={room.id}>
                                {room.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="ota-field">
                          {tUi('common.status')}
                          <select
                            disabled={selectedMapping?.pauseRequested}
                            value={String(mapping.active)}
                            onChange={(event) =>
                              setMapping((old) => ({
                                ...old,
                                active: event.target.value === 'true',
                              }))
                            }
                          >
                            <option value="true">{labelUi('Đang bật')}</option>
                            <option value="false">{labelUi('Tạm dừng')}</option>
                          </select>
                        </label>
                        <label className="ota-field">
                          {labelUi('Loại phòng Channex')}
                          <select
                            required
                            disabled={
                              selectedMapping?.targetLocked || catalog.loading || !catalog.data
                            }
                            aria-describedby="ota-mapping-hint"
                            value={mapping.channexRoomTypeId}
                            onChange={(event) =>
                              setMapping((old) => ({
                                ...old,
                                channexRoomTypeId: event.target.value,
                                channexRatePlanId: '',
                                inboundRatePlanIds: [],
                              }))
                            }
                          >
                            <option value="">
                              {catalog.loading
                                ? labelUi('Đang tải loại phòng…')
                                : labelUi('Chọn loại phòng Channex')}
                            </option>
                            {mapping.channexRoomTypeId &&
                              !catalogState.roomTypes.some(
                                (room) => room.id === mapping.channexRoomTypeId,
                              ) && (
                                <option value={mapping.channexRoomTypeId} disabled>
                                  {labelUi('Phòng đã lưu')} · {mapping.channexRoomTypeId}
                                </option>
                              )}
                            {catalogState.roomTypes.map((room) => (
                              <option key={room.id} value={room.id} disabled={!room.available}>
                                {room.name}
                                {!room.available
                                  ? ' ' + labelUi('· Đã ghép với loại phòng khác')
                                  : ''}
                              </option>
                            ))}
                          </select>
                          <span className="ota-field-hint">
                            {mapping.channexRoomTypeId ? (
                              <code>{mapping.channexRoomTypeId}</code>
                            ) : catalog.data && !catalogState.roomTypes.length ? (
                              labelUi('Channex chưa có loại phòng cho khách sạn này.')
                            ) : (
                              labelUi('Chọn theo tên, LOHA lưu mã liên kết tự động.')
                            )}
                          </span>
                        </label>
                        <label className="ota-field">
                          {labelUi('Gói chính nhận giá từ LOHA')}
                          <select
                            required
                            disabled={
                              selectedMapping?.targetLocked ||
                              catalog.loading ||
                              !catalog.data ||
                              !mapping.channexRoomTypeId
                            }
                            aria-describedby="ota-rate-catalog-hint ota-mapping-hint"
                            value={mapping.channexRatePlanId}
                            onChange={(event) =>
                              setMapping((old) => ({
                                ...old,
                                channexRatePlanId: event.target.value,
                                inboundRatePlanIds: old.inboundRatePlanIds.filter(
                                  (id) => id !== event.target.value,
                                ),
                              }))
                            }
                          >
                            <option value="">
                              {!mapping.channexRoomTypeId
                                ? labelUi('Chọn loại phòng trước')
                                : labelUi('Chọn gói giá Channex')}
                            </option>
                            {mapping.channexRatePlanId &&
                              !catalogState.ratePlans.some(
                                (rate) => rate.id === mapping.channexRatePlanId,
                              ) && (
                                <option value={mapping.channexRatePlanId} disabled>
                                  {labelUi('Gói giá đã lưu')} · {mapping.channexRatePlanId}
                                </option>
                              )}
                            {catalogState.ratePlans.map((rate) => (
                              <option key={rate.id} value={rate.id} disabled={!rate.available}>
                                {rate.name} · {rate.currency}
                                {!rate.supported
                                  ? ' ' + labelUi('· Chưa hỗ trợ')
                                  : !rate.available
                                    ? ' ' + labelUi('· Đã ghép')
                                    : ''}
                              </option>
                            ))}
                          </select>
                          <span className="ota-field-hint">
                            {mapping.channexRatePlanId ? (
                              <code>{mapping.channexRatePlanId}</code>
                            ) : (
                              labelUi('Gói giá thuộc đúng loại phòng Channex đã chọn.')
                            )}
                          </span>
                        </label>
                      </div>
                      <p id="ota-rate-catalog-hint" className="ota-field-hint">
                        {catalog.data &&
                        mapping.channexRoomTypeId &&
                        !catalogState.ratePlans.some((rate) => rate.available)
                          ? labelUi('Chưa có gói giá phù hợp.') + ' '
                          : ''}
                        {labelUi('Đồng bộ hiện hỗ trợ gói giá Manual, theo phòng, dùng')}{' '}
                        {pms.settings.currency || 'VND'}.
                      </p>
                      <fieldset
                        className="ota-inbound-plans"
                        disabled={
                          catalog.loading || !catalog.data || selectedMapping?.pauseRequested
                        }
                      >
                        <legend>{labelUi('Gói giá bổ sung để nhận đặt phòng')}</legend>
                        <p className="ota-field-hint">
                          {labelUi(
                            'Gói chính nhận giá từ LOHA. Chọn thêm gói cùng loại phòng và tiền tệ để nhận đúng booking; LOHA không gửi giá vào các gói bổ sung.',
                          )}
                        </p>
                        {catalogState.inboundPlans.map((rate) => (
                          <label className="ota-inbound-choice" key={rate.id}>
                            <input
                              type="checkbox"
                              checked={mapping.inboundRatePlanIds.includes(rate.id)}
                              disabled={
                                !rate.available ||
                                (selectedMapping?.targetLocked &&
                                  selectedMapping.inboundRatePlanIds?.includes(rate.id))
                              }
                              onChange={(event) =>
                                setMapping((old) => ({
                                  ...old,
                                  inboundRatePlanIds: event.target.checked
                                    ? [...old.inboundRatePlanIds, rate.id]
                                    : old.inboundRatePlanIds.filter((id) => id !== rate.id),
                                }))
                              }
                            />
                            <span>
                              {rate.name} · {rate.currency}
                              {!rate.supported ? ` · ${labelUi('Chỉ nhận booking')}` : ''}
                            </span>
                          </label>
                        ))}
                        {mapping.inboundRatePlanIds
                          .filter((id) => !catalogState.inboundPlans.some((rate) => rate.id === id))
                          .map((id) => (
                            <p className="ota-field-hint" key={id}>
                              {labelUi('Gói nhận booking đã lưu')}: <code>{id}</code>
                            </p>
                          ))}
                      </fieldset>
                      <p id="ota-mapping-hint" className="ota-field-hint">
                        <Info size={14} aria-hidden="true" />
                        {selectedMapping?.pauseRequested ? (
                          <>
                            {labelUi('Đang đóng bán trên Channex.')}{' '}
                            <Link to={historyPath}>
                              {labelUi('Xem tiến độ hoặc thử lại tại Lịch sử đồng bộ.')}
                            </Link>
                          </>
                        ) : selectedMapping?.targetLocked ? (
                          labelUi(
                            'Mã ghép nối được bảo vệ theo lịch sử OTA. Chọn Tạm dừng để yêu cầu đóng bán; bạn có thể bật lại sau khi hoàn tất.',
                          )
                        ) : (
                          labelUi(
                            'Ghép nối chưa sử dụng có thể sửa mã và trạng thái. Lịch sử webhook hoặc lấy danh sách booking không khóa ghép nối.',
                          )
                        )}
                      </p>
                      <div className="ota-form-actions">
                        <button
                          className="ota-button ota-button--secondary"
                          type="button"
                          onClick={() => {
                            setMapping(null)
                            setError('')
                            mappingButton.current?.focus()
                          }}
                        >
                          {tUi('common.cancel')}
                        </button>
                        <button
                          className="ota-button ota-button--primary"
                          type="submit"
                          disabled={!catalogState.canSave}
                        >
                          <Check size={16} aria-hidden="true" />
                          {busy === 'mappings' ? tUi('common.saving') : labelUi('Lưu ghép nối')}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </FormDialog>
              )}
              {mappings.length ? (
                <div className="ota-mappings">
                  <div className="ota-mapping-labels">
                    <span>{labelUi('LOẠI PHÒNG LOHA')}</span>
                    <span>{labelUi('PHÒNG & GÓI GIÁ CHANNEX')}</span>
                    <span>{labelUi('TRẠNG THÁI')}</span>
                    <span />
                  </div>
                  {mappings.map((row) => (
                    <div className="ota-mapping-row" key={row.id}>
                      <div className="ota-room-name">
                        <span className="ota-room-icon">
                          <BedDouble size={20} aria-hidden="true" />
                        </span>
                        <div>
                          <strong>
                            {rooms.find((room) => room.id === row.roomTypeId)?.name ||
                              labelUi('Loại phòng đã ngừng dùng')}
                          </strong>
                          <small>{labelUi('Loại phòng LOHA')}</small>
                        </div>
                        <ArrowRight className="ota-mapping-arrow" size={17} aria-hidden="true" />
                      </div>
                      <MappingTarget
                        row={row}
                        catalog={catalog.data}
                        onPricing={
                          canWrite && section === 'mapping'
                            ? () => {
                                const plan = catalog.data?.ratePlans.find(
                                  (item) => item.id === row.channexRatePlanId,
                                )
                                if (plan) setPricingPlan(plan)
                              }
                            : undefined
                        }
                        pricingDisabled={
                          !!busy ||
                          catalog.loading ||
                          !row.active ||
                          row.pauseRequested ||
                          !catalog.data?.ratePlans.some(
                            (item) => item.id === row.channexRatePlanId && item.supported,
                          )
                        }
                      />
                      <span className={`ota-status ota-status--${mappingStatus(row).tone}`}>
                        <span className="ota-status-dot" />
                        {mappingStatus(row).label}
                      </span>
                      {canWrite && (
                        <button
                          className="ota-button ota-button--ghost ota-button--small"
                          disabled={!!busy}
                          aria-label={labelUi(
                            `Sửa ghép nối ${rooms.find((room) => room.id === row.roomTypeId)?.name || row.roomTypeId}`,
                          )}
                          onClick={() => editMapping(row)}
                        >
                          <SlidersHorizontal size={16} aria-hidden="true" />
                          <span>{tUi('common.edit')}</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                !mapping && (
                  <div className="ota-state ota-state--empty">
                    <span className="ota-state-icon">
                      <BedDouble size={24} aria-hidden="true" />
                    </span>
                    <h3>{labelUi('Chưa có loại phòng được ghép nối')}</h3>
                    <p>
                      {!connection
                        ? labelUi(
                            'Thiết lập kết nối Channex trước, sau đó ghép loại phòng để gửi giá và tồn phòng.',
                          )
                        : !rooms.length
                          ? labelUi('Thêm loại phòng trong Cài đặt khách sạn để bắt đầu ghép nối.')
                          : labelUi(
                              'Ghép loại phòng đầu tiên để Channex nhận đúng giá và số phòng trống.',
                            )}
                    </p>
                  </div>
                )
              )}
            </section>
          )}

          {section === 'operations' && (
            <p className="ota-notice ota-notice--info">
              {labelUi(
                'Sau khi đối soát ban đầu, chỉ cần chỉnh giá và xác nhận lưu. Khi worker và xử lý tự động đang bật, thay đổi sẽ được gửi lên Channex. Công cụ gửi lại dùng khi cần khắc phục sự cố.',
              )}{' '}
              <Link to={historyPath}>{labelUi('Kiểm tra chế độ tự động')}</Link>
            </p>
          )}
          {connection && ['all', 'operations'].includes(section) && (
            <SetupDisclosure
              enabled={section === 'operations'}
              open={!connection.inventoryReconciledAt}
              title={
                connection.inventoryReconciledAt
                  ? 'Đã đối soát tồn phòng · Xem chi tiết'
                  : 'Đối soát tồn phòng trước khi mở bán'
              }
            >
              <BookingOnboarding
                pms={pms}
                onboarding={query.data.onboarding}
                connection={connection}
                channelsPath={channelsPath}
                historyPath={historyPath}
                disabledReason={pullReason}
                disabled={!!busy}
                onReconciled={() => {
                  setError('')
                  setMessage({ text: tUi('channels.onboarding.saved') })
                  query.refresh()
                }}
              />
            </SetupDisclosure>
          )}

          {['all', 'operations'].includes(section) && (
            <SetupDisclosure
              enabled={section === 'operations'}
              title="Công cụ gửi lại & kiểm tra thủ công"
            >
              <section className="ota-panel" aria-labelledby="ota-sync-title">
                <div className="ota-section-header">
                  <div>
                    <h2 id="ota-sync-title">{labelUi('Đồng bộ dữ liệu')}</h2>
                    <p>{labelUi('Chủ động gửi giá, phòng trống hoặc nhận các đặt phòng mới.')}</p>
                  </div>
                  <Link className="ota-text-link" to={historyPath}>
                    {labelUi('Xem lịch sử')} <ArrowUpRight size={16} aria-hidden="true" />
                  </Link>
                </div>
                <div className="ota-sync-grid">
                  <form
                    className="ota-sync-action"
                    onSubmit={(event) => {
                      event.preventDefault()
                      if (!pushReason)
                        save('jobs', { kind: 'push_ari', ...range, mode: 'immediate' })
                    }}
                  >
                    <div className="ota-sync-heading">
                      <span className="ota-action-icon">
                        <ArrowUpRight size={20} aria-hidden="true" />
                      </span>
                      <div>
                        <h3>{labelUi('Gửi giá & phòng trống')}</h3>
                        <p>{labelUi('Cập nhật dữ liệu từ LOHA lên Channex.')}</p>
                      </div>
                    </div>
                    <fieldset disabled={!!busy}>
                      <div className="ota-date-range">
                        <label className="ota-field">
                          {tUi('common.fromDate')}
                          <DateInput
                            required
                            value={range.start}
                            onChange={(start) => setRange((old) => ({ ...old, start }))}
                          />
                        </label>
                        <span className="ota-date-arrow" aria-hidden="true">
                          <ArrowRight size={16} />
                        </span>
                        <label className="ota-field">
                          {labelUi('Đến trước ngày')}
                          <DateInput
                            required
                            min={range.start || undefined}
                            value={range.end}
                            onChange={(end) => setRange((old) => ({ ...old, end }))}
                          />
                        </label>
                      </div>
                      <button
                        className="ota-button ota-button--primary"
                        type="submit"
                        disabled={!!pushReason}
                        aria-describedby="ota-push-hint"
                      >
                        <ArrowUpRight size={16} aria-hidden="true" />
                        {busy === 'push_ari'
                          ? labelUi('Đang gửi và chờ phản hồi Channex…')
                          : labelUi('Gửi giá & phòng trống')}
                      </button>
                    </fieldset>
                    <p
                      id="ota-push-hint"
                      className={`ota-action-hint ${pushReason ? 'is-blocked' : ''}`}
                    >
                      {labelUi(pushReason || 'Tối đa 31 ngày mỗi lần, không gồm ngày kết thúc.')}
                    </p>
                  </form>
                  <div className="ota-sync-action">
                    <div className="ota-sync-heading">
                      <span className="ota-action-icon">
                        <ArrowDownToLine size={20} aria-hidden="true" />
                      </span>
                      <div>
                        <h3>{labelUi('Nhận đặt phòng')}</h3>
                        <p>{labelUi('Lấy các cập nhật đặt phòng từ Channex.')}</p>
                      </div>
                    </div>
                    <p className="ota-sync-copy">
                      {labelUi(
                        'Nhận đặt phòng mới cùng các thay đổi hoặc hủy phòng để cập nhật lịch lưu trú tại khách sạn.',
                      )}
                    </p>
                    <button
                      className="ota-button ota-button--secondary"
                      disabled={!!busy || !!pullReason}
                      aria-describedby="ota-pull-hint"
                      onClick={() => save('jobs', { kind: 'pull_bookings' })}
                    >
                      <ArrowDownToLine size={16} aria-hidden="true" />
                      {busy === 'pull_bookings'
                        ? labelUi('Đang xếp hàng…')
                        : labelUi('Nhận đặt phòng')}
                    </button>
                    <p
                      id="ota-pull-hint"
                      className={`ota-action-hint ${pullReason ? 'is-blocked' : ''}`}
                    >
                      {labelUi(
                        pullReason ||
                          'Tác vụ được xử lý trong hàng đợi. Xem kết quả ở Lịch sử đồng bộ.',
                      )}
                    </p>
                  </div>
                </div>
                <AriPreview
                  pms={pms}
                  range={range}
                  connection={connection}
                  mappings={mappings}
                  disabled={!!busy}
                  refreshKey={query.revision}
                />
                <div className="ota-panel-footnote">
                  <CircleHelp size={15} aria-hidden="true" />
                  <span>
                    {labelUi(
                      'Gửi giá và phòng trống sẽ chờ phản hồi Channex ngay tại đây; nhận booking chạy nền. Mã tác vụ và kết quả được lưu trong lịch sử.',
                    )}
                  </span>
                </div>
              </section>
            </SetupDisclosure>
          )}
          <p className="ota-page-footnote">
            <ShieldCheck size={15} aria-hidden="true" />
            {labelUi('Khóa nhập tại LOHA được lưu mã hóa riêng cho từng khách sạn.')}
          </p>
        </>
      )}
      {canWrite && connection && pricingPlan && (
        <RatePlanPricing
          key={`${pms.tenantId}:${connection.environment}:${connection.propertyId}:${pricingPlan.id}`}
          account={{ environment: connection.environment }}
          property={{
            id: connection.propertyId,
            name: pms.tenant?.name,
            timezone: pms.settings.timezone,
          }}
          plan={pricingPlan}
          requestPricing={pms.requestTenant}
          onClose={() => setPricingPlan(null)}
          onSaved={(text) => {
            setPricingPlan(null)
            setMessage({ text })
            query.refresh()
          }}
        />
      )}
    </div>
  )
}

function MappingTarget({ row, catalog, onPricing, pricingDisabled }) {
  useI18n()
  return (
    <div className="ota-mapping-ids">
      <strong>
        {catalog?.roomTypes.find((room) => room.id === row.channexRoomTypeId)?.name ||
          labelUi('Loại phòng đã liên kết')}
      </strong>
      <span>
        {catalog?.ratePlans.find((rate) => rate.id === row.channexRatePlanId)?.name ||
          labelUi('Gói giá đã liên kết')}
      </span>
      {/* {onPricing && (
        <button
          type="button"
          className="ota-button ota-button--secondary ota-button--small"
          disabled={pricingDisabled}
          aria-label={`Thiết lập giá gói ${catalog?.ratePlans.find((plan) => plan.id === row.channexRatePlanId)?.name || row.channexRatePlanId}`}
          onClick={onPricing}
        >
          <CalendarDays size={14} aria-hidden="true" />
          {labelUi('Thiết lập giá rate plan')}
        </button>
      )} */}
      {!!row.inboundRatePlanIds?.length && (
        <small>
          {labelUi('Gói chỉ nhận booking')}:{' '}
          {row.inboundRatePlanIds
            .map((id) => catalog?.ratePlans.find((rate) => rate.id === id)?.name || id)
            .join(', ')}
        </small>
      )}
      <details>
        <summary>{labelUi('Mã kỹ thuật')}</summary>
        <span>
          {tUi('common.room')} <code>{row.channexRoomTypeId}</code>
        </span>
        <span>
          {labelUi('Gói giá')} <code>{row.channexRatePlanId}</code>
        </span>
      </details>
    </div>
  )
}
