import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { useSearchParams } from 'react-router-dom'
import {
  ArrowRight, BedDouble, Clock3, Info, LayoutDashboard, Link2,
  ListChecks, RadioTower, RefreshCw, Settings2,
} from 'lucide-react'
import LinkedChannexTools from '../../../manager/channex/components/LinkedChannexTools'
import { useChannels } from '../useChannels'
import { integrationTab } from '../integration'
import { connectionStatus } from '../presentation'
import { ChannelWorkspace } from './OTA'
import { HistoryWorkspace } from './OTAHistory'
import { ClientChannelWorkspace } from './ClientChannels'
import IntegrationOverview from './IntegrationOverview.jsx'
import ChannelMappingBoard from './ChannelMappingBoard.jsx'
import '../IntegrationWorkspace.css'

const tabs = [
  // ['overview', 'Tổng quan', 'Bắt đầu tại đây', LayoutDashboard],
  // ['connection', 'Kết nối', 'Liên kết khách sạn', Link2],
  ['mapping', 'Phòng & giá', 'Ghép phòng, đặt giá', BedDouble],
  // ['channels', 'Kênh OTA', 'Thiết lập kênh bán', RadioTower],
  // ['operations', 'Đối soát & đồng bộ', 'Chuẩn bị mở bán', ListChecks],
  // ['history', 'Lịch sử', 'Theo dõi & xử lý', Clock3],
]
const descriptions = {
  connection: 'Liên kết đúng khách sạn Channex và bật tiếp nhận đặt phòng trước khi thiết lập OTA.',
  mapping: 'Chọn hạng phòng và gói giá PMS tương ứng với Channel Manager, kiểm tra tỷ lệ bán và giá dự kiến gửi.',
  channels: 'Cấp quyền trên Extranet, kiểm tra đầy đủ mapping và ARI theo khoảng ngày đã chọn trước khi xác nhận kích hoạt.',
  operations: 'Đối chiếu booking có sẵn và tồn phòng trước khi gửi ARI. Sau kích hoạt, kiểm tra booking kéo về và đối soát lại.',
  history: 'Xem từng yêu cầu, xử lý booking cần đối soát và thử lại tác vụ được phép.',
  advanced: 'Danh mục và dữ liệu Channex dành cho người có quyền quản trị.',
}

export default function IntegrationWorkspace({
  pms, basePath = '/id/settings?section=channels', embedded = false,
  initialTab = 'overview', hideHeading = false,
}) {
  useI18n()
  const [params, setParams] = useSearchParams()
  const manager = ['SUPER_ADMIN', 'SYSTEM_MANAGER'].includes(pms.user?.globalRole)
  const requested = params.get('tab') || initialTab
  const tab = params.has('success') || params.has('channel_id') || params.has('token')
    ? 'channels' : manager && requested === 'advanced' ? 'advanced' : integrationTab(requested)
  const query = useChannels(pms.requestTenant, pms.tenantId)
  const connection = query.data?.connection
  const status = connectionStatus(connection)
  const writeAccess = pms.access('channels.write', 'OTA_SYNC', true)
  const canWrite = writeAccess.allowed
  const activeTab = tabs.find(([id]) => id === tab)
  const workspaceKey = `${pms.tenantId}:${pms.user?.id}:${pms.authGeneration}:${tab}`
  const path = (value) => basePath + (basePath.includes('?') ? '&' : '?') + 'tab=' + value
  function selectTab(value) {
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      next.set('tab', value)
      return next
    })
  }
  const props = {
    pms, embedded: true, query,
    connectionPath: path('connection'), historyPath: path('history'), channelsPath: path('channels'),
  }
  return (
    <div className="ota-integration ota-hub">
      <header className="ota-hub-header">
        <div className="ota-hub-identity">
          <span className="ota-hub-brand" aria-hidden="true"><RadioTower size={24} /></span>
          {/* <div>
            <span className="ota-hub-eyebrow">{labelUi('KẾT NỐI PHÂN PHỐI')}</span>
            {!hideHeading
              ? embedded ? <h2>Kênh phân phối</h2> : <h1>Kênh phân phối</h1>
              : <strong className="ota-hub-hotel-name">{pms.tenant?.name || labelUi('Khách sạn đang chọn')}</strong>}
            {!hideHeading && <p>{pms.tenant?.name || labelUi('Thiết lập và vận hành kênh bán phòng')}</p>}
          </div> */}
        </div>
        <div className="ota-hub-header-actions">
          {query.data && <span className={`ota-status ota-status--${status.tone}`}>Channex · {labelUi(status.label)}</span>}
          {connection && <span className={`ota-hub-environment ${connection.environment === 'production' ? 'is-production' : ''}`}>{labelUi(connection.environment === 'production' ? 'Vận hành' : 'Thử nghiệm')}</span>}
          <button type="button" className="ota-hub-refresh" disabled={query.loading || pms.pendingRequests?.writes > 0} onClick={query.refresh} aria-label={labelUi('Tải lại trạng thái OTA')}>
            <RefreshCw size={17} aria-hidden="true" className={query.loading ? 'ota-spin' : ''} />
            <span>{labelUi('Tải lại')}</span>
          </button>
        </div>
      </header>
      {/* <nav className="ota-hub-navigation" aria-label={labelUi('Channex và kênh OTA')}>
        {tabs.map(([id, name, hint, Icon], index) => (
          <button type="button" key={id} className={tab === id ? 'is-active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => selectTab(id)}>
            <span className="ota-hub-nav-icon"><Icon size={18} aria-hidden="true" /></span>
            <span><strong>{labelUi(name)}</strong><small>{labelUi(hint)}</small></span>
            {index > 0 && index < 5 && <span className="ota-hub-nav-number" aria-hidden="true">0{index}</span>}
          </button>
        ))}
      </nav> */}
      <div className="ota-hub-content">
        <ChannelMappingBoard key={workspaceKey} pms={pms} onSaved={query.refresh} />
        {/* {tab !== 'overview' && (
          <div className="ota-hub-page-intro">
            <div><span className="ota-hub-eyebrow">{labelUi('THIẾT LẬP & VẬN HÀNH')}</span><h2>{labelUi(activeTab?.[1] || 'Dữ liệu Channex nâng cao')}</h2><p>{labelUi(descriptions[tab])}</p></div>
            <button type="button" className="ota-hub-text-button" onClick={() => selectTab('overview')}>{labelUi('Xem lộ trình')}<ArrowRight size={15} aria-hidden="true" /></button>
          </div>
        )}
        {['overview', 'advanced'].includes(tab) && query.loading ? (
          <div className="ota-hub-loading" role="status"><RefreshCw size={22} className="ota-spin" aria-hidden="true" /><p>{labelUi('Đang tải thiết lập của khách sạn…')}</p></div>
        ) : ['overview', 'advanced'].includes(tab) && query.error ? (
          <div className="ota-notice ota-notice--error" role="alert"><Info size={19} aria-hidden="true" /><span>{query.error}</span><button type="button" className="ota-button" onClick={query.refresh}>{labelUi('Thử lại')}</button></div>
        ) : query.data && (
          <>
            {tab === 'overview' && <>
              {!canWrite && <p className="ota-hub-view-only">{labelUi(writeAccess.message || 'Bạn đang ở chế độ xem. Chủ khách sạn hoặc người có quyền hỗ trợ có thể thay đổi thiết lập.')}</p>}
              <IntegrationOverview snapshot={query.data} canWrite={canWrite} onSelect={selectTab} />
            </>}
            {tab === 'advanced' && (connection?.credentialsConfigured
              ? <LinkedChannexTools pms={pms} connection={connection} />
              : <div className="ota-hub-prerequisite"><Link2 size={24} aria-hidden="true" /><h3>{labelUi('Liên kết khách sạn trước')}</h3><p>{labelUi('Cần kết nối Channex để mở danh mục và dữ liệu nâng cao.')}</p><button type="button" className="ota-hub-primary" onClick={() => selectTab('connection')}>{labelUi('Mở kết nối')}<ArrowRight size={16} aria-hidden="true" /></button></div>)}
          </>
        )}
            {['connection', 'operations'].includes(tab) && <ChannelWorkspace key={workspaceKey} {...props} section={tab} />}
            {tab === 'mapping' && <ChannelMappingBoard key={workspaceKey} pms={pms} onSaved={query.refresh} />}
            {tab === 'channels' && <ClientChannelWorkspace key={workspaceKey} {...props} settingsPath={path('connection')} />}
            {tab === 'history' && <HistoryWorkspace {...props} />} */}
      </div>
      {/* <footer className="ota-hub-footer">
        <p>{labelUi('Giá và tồn phòng được quản lý tại PMS. Trạng thái giao nhận OTA được kiểm tra riêng từng kênh.')}</p>
        {manager && <button type="button" className="ota-hub-text-button" aria-current={tab === 'advanced' ? 'page' : undefined} onClick={() => selectTab('advanced')}><Settings2 size={15} aria-hidden="true" />{labelUi('Dữ liệu Channex nâng cao')}</button>}
      </footer> */}
    </div>
  )
}
