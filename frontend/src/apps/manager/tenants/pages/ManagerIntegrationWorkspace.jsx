import { t as tUi, tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { useSearchParams } from 'react-router-dom'
import { useRef } from 'react'
import {
  ArrowRight,
  BedDouble,
  Clock3,
  Info,
  LayoutDashboard,
  Link2,
  RadioTower,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import LinkedChannexTools from '../../channex/components/LinkedChannexTools'
import { useChannels } from '../../../pms/channel-manager/useChannels'
import { useRevealActive } from '../../../pms/components/useRevealActive'
import { integrationState, integrationTab } from '../../../pms/channel-manager/integration'
import { connectionStatus } from '../../../pms/channel-manager/presentation'
import { ChannelWorkspace } from '../../../pms/channel-manager/pages/OTA'
import { HistoryWorkspace } from '../../../pms/channel-manager/pages/OTAHistory'
import { ClientChannelWorkspace } from '../../../pms/channel-manager/pages/ClientChannels'
import ChannelMappingBoard from '../../../pms/channel-manager/pages/ChannelMappingBoard.jsx'
import IntegrationOverview from '../../../pms/channel-manager/pages/IntegrationOverview.jsx'
import '../../../pms/channel-manager/IntegrationWorkspace.css'
import './ManagerIntegrationWorkspace.css'

const tabs = [
  ['overview', 'Tổng quan & hướng dẫn', 'Lộ trình thiết lập', LayoutDashboard],
  ['connection', '1. Kết nối', 'Liên kết khách sạn', Link2],
  ['mapping', '2. Ghép phòng & giá', 'Phòng và nguồn giá PMS', BedDouble],
  ['operations', '3. Kiểm tra mở bán', 'Đối soát khi thiết lập', ShieldCheck],
  ['channels', '4. Kênh OTA', 'Cấu hình từng kênh bán', RadioTower],
  ['history', 'Tác vụ & lịch sử đồng bộ', 'Theo dõi và xử lý lỗi', Clock3],
]
export default function ManagerIntegrationWorkspace({
  pms,
  basePath = '/manager/channex',
  embedded = false,
  initialTab = 'overview',
  hideHeading = false,
}) {
  useI18n()
  const [params, setParams] = useSearchParams()
  const manager = ['SUPER_ADMIN', 'SYSTEM_MANAGER'].includes(pms.user?.globalRole)
  const requested = params.get('tab') || initialTab
  const tab =
    params.has('success') || params.has('channel_id') || params.has('token')
      ? 'channels'
      : manager && requested === 'advanced'
        ? 'advanced'
        : integrationTab(requested)
  const tabsRef = useRef(null)
  useRevealActive(tabsRef, tab)
  const query = useChannels(pms.requestTenant, pms.tenantId)
  const connection = query.data?.connection
  const status = connectionStatus(connection)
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
    pms,
    embedded: true,
    query,
    connectionPath: path('connection'),
    reconciliationPath: path('operations'),
    historyPath: path('history'),
    channelsPath: path('channels'),
  }
  return (
    <div className="ota-integration ota-hub manager-setup-workspace">
      <header className="ota-hub-header">
        {!hideHeading &&
          (embedded ? (
            <h2 className="ota-visually-hidden">
              {pms.tenant?.name || labelUi('Khách sạn đang chọn')}
            </h2>
          ) : (
            <h1 className="ota-visually-hidden">
              {pms.tenant?.name || labelUi('Khách sạn đang chọn')}
            </h1>
          ))}
        <div className="ota-hub-header-actions">
          {query.data && (
            <span className={`ota-status ota-status--${status.tone}`}>
              Channex · {labelUi(status.label)}
            </span>
          )}
          {connection && (
            <span
              className={`ota-hub-environment ${connection.environment === 'production' ? 'is-production' : ''}`}
            >
              {labelUi(connection.environment === 'production' ? 'Vận hành' : 'Thử nghiệm')}
            </span>
          )}
          <button
            type="button"
            className="ota-hub-refresh"
            disabled={query.loading || pms.pendingRequests?.writes > 0}
            onClick={query.refresh}
            aria-label={labelUi('Tải lại trạng thái OTA')}
          >
            <RefreshCw size={17} aria-hidden="true" className={query.loading ? 'ota-spin' : ''} />
            {labelUi('Tải lại')}
          </button>
        </div>
      </header>
      <nav
        ref={tabsRef}
        className="ota-hub-navigation ota-integration-tabs manager-setup-navigation"
        aria-label={labelUi('Channex và kênh OTA')}
      >
        {tabs.map(([id, label, hint, Icon]) => (
          <button
            type="button"
            key={id}
            aria-current={tab === id ? 'page' : undefined}
            className={tab === id ? 'is-active' : ''}
            onClick={() => selectTab(id)}
          >
            <span className="ota-hub-nav-icon">
              <Icon size={18} aria-hidden="true" />
            </span>
            <span>
              <strong>{labelUi(label)}</strong>
              <small>{labelUi(hint)}</small>
            </span>
          </button>
        ))}
      </nav>
      <div className="ota-hub-content" data-tab={tab}>
        {tab !== 'operations' && integrationState(query.data || undefined).heldBack && (
          <div className="ota-notice ota-notice--warning" role="status">
            <TriangleAlert size={18} aria-hidden="true" />
            <span>{tUi('channels.onboarding.heldBack')}</span>
            <button
              type="button"
              className="ota-button ota-button--small"
              onClick={() => selectTab('operations')}
            >
              {tUi('channels.onboarding.open')}
            </button>
          </div>
        )}
        {['overview', 'advanced'].includes(tab) &&
          (query.loading ? (
            <div className="ota-hub-loading" role="status">
              <RefreshCw size={22} className="ota-spin" aria-hidden="true" />
              <p>{labelUi('Đang tải thiết lập của khách sạn…')}</p>
            </div>
          ) : query.error ? (
            <div role="alert" className="ota-notice ota-notice--error">
              <Info size={18} aria-hidden="true" />
              <span>{query.error}</span>
              <button type="button" className="ota-button" onClick={query.refresh}>
                {labelUi('Thử lại')}
              </button>
            </div>
          ) : (
            query.data &&
            (tab === 'overview' ? (
              <IntegrationOverview
                snapshot={query.data}
                canWrite={pms.access('channels.write', 'OTA_SYNC', true).allowed}
                onSelect={selectTab}
              />
            ) : connection?.credentialsConfigured ? (
              <LinkedChannexTools key={workspaceKey} pms={pms} connection={connection} />
            ) : (
              <div className="ota-hub-prerequisite">
                <Link2 size={24} aria-hidden="true" />
                <h3>{labelUi('Liên kết khách sạn trước')}</h3>
                <p>{labelUi('Cần kết nối Channex để mở danh mục và dữ liệu nâng cao.')}</p>
                <button
                  type="button"
                  className="ota-hub-primary"
                  onClick={() => selectTab('connection')}
                >
                  {labelUi('Mở kết nối')}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>
            ))
          ))}
        {['connection', 'operations'].includes(tab) && (
          <ChannelWorkspace key={workspaceKey} {...props} section={tab} />
        )}
        {tab === 'mapping' && (
          <ChannelMappingBoard key={workspaceKey} pms={pms} onSaved={query.refresh} />
        )}
        {tab === 'channels' && (
          <ClientChannelWorkspace key={workspaceKey} {...props} settingsPath={path('connection')} />
        )}
        {tab === 'history' && <HistoryWorkspace key={workspaceKey} {...props} />}
      </div>
      {manager && (
        <footer className="ota-hub-footer manager-setup-footer">
          <button
            type="button"
            className="ota-hub-text-button"
            onClick={() => selectTab('advanced')}
            aria-current={tab === 'advanced' ? 'page' : undefined}
          >
            <Settings2 size={15} aria-hidden="true" />
            {labelUi('Công cụ kỹ thuật')}
          </button>
        </footer>
      )}
    </div>
  )
}
