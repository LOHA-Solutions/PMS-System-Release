import { useEffect } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import ChannelMappingBoard from './ChannelMappingBoard.jsx'
import { HistoryWorkspace } from './OTAHistory.jsx'
import '../IntegrationWorkspace.css'

const MAPPING_PATH = '/id/settings?section=channels'

export default function IntegrationWorkspace({ pms, embedded = false, hideHeading = false }) {
  useI18n()
  const location = useLocation()
  const navigate = useNavigate()
  // Administrators set the channels up, but only the hotel can match an OTA booking to its
  // own: notifications and the night audit still open the bookings that wait for that.
  const reviewing = new URLSearchParams(location.search).get('tab') === 'history'
  const title = labelUi(reviewing ? 'Lịch sử đồng bộ' : 'Phòng & giá')
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (
      (params.has('tab') && !['mapping', 'history'].includes(params.get('tab'))) ||
      ['token', 'channel_id', 'success'].some((key) => params.has(key))
    ) {
      const next = new URLSearchParams(params)
      if (next.has('tab') && next.get('tab') !== 'history') next.set('tab', 'mapping')
      for (const key of ['token', 'channel_id', 'success']) next.delete(key)
      navigate(
        { pathname: location.pathname, search: '?' + next.toString(), hash: location.hash },
        { replace: true, state: location.state },
      )
    }
  }, [location, navigate])
  return (
    <div className="ota-integration ota-hub ota-client-mapping">
      {!hideHeading &&
        (embedded ? (
          <h2 className="ota-visually-hidden">{title}</h2>
        ) : (
          <h1 className="ota-visually-hidden">{title}</h1>
        ))}
      <div className="ota-hub-content">
        {reviewing ? (
          <>
            <Link className="ota-text-link" to={MAPPING_PATH}>
              <ArrowLeft size={16} aria-hidden="true" /> {labelUi('Phòng & giá')}
            </Link>
            <HistoryWorkspace pms={pms} connectionPath={MAPPING_PATH} embedded />
          </>
        ) : (
          <ChannelMappingBoard
            key={`${pms.tenantId}:${pms.user?.id}:${pms.authGeneration}`}
            pms={pms}
            setupByAdmin
          />
        )}
      </div>
    </div>
  )
}
