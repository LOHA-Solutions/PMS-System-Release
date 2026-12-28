import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BedDouble,
  Check,
  CircleHelp,
  Clock3,
  Link2,
  ListChecks,
  RadioTower,
  ShieldCheck,
} from 'lucide-react'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { integrationSetup } from '../integration.js'

const nextSteps = {
  connection: [
    '01',
    'Liên kết khách sạn',
    'Xác minh Property ID và bật nhận đặt phòng từ Channex.',
  ],
  mapping: [
    '02',
    'Chuẩn bị phòng & giá',
    'Ghép đủ loại phòng, chọn gói gửi giá và thiết lập giá theo ngày hoặc tuần.',
  ],
  channels: [
    '03',
    'Kiểm tra kênh bán phòng',
    'Cấp quyền trên Extranet, ghép đúng mã phòng/gói giá và kiểm tra điều kiện kích hoạt.',
  ],
  operations: [
    '04',
    'Đối soát trước khi mở bán',
    'Nhập đủ booking tương lai, đối chiếu tồn phòng và chuẩn bị ARI cho khoảng ngày đã chọn.',
  ],
}

export default function IntegrationOverview({ snapshot, canWrite, onSelect }) {
  const state = integrationSetup(snapshot)
  const [number, title, description] = nextSteps[state.next]
  const setup = [
    [
      'connection',
      Link2,
      'Liên kết khách sạn',
      'Xác minh kết nối và bật tiếp nhận đặt phòng.',
      state.connected,
    ],
    [
      'mapping',
      BedDouble,
      'Phòng & gói giá PMS',
      `${state.mapped}/${state.total} loại phòng có nguồn gửi giá đang bật.`,
      state.mappingComplete,
    ],
    [
      'operations',
      ListChecks,
      'Đối chiếu tồn phòng',
      'Kiểm tra booking có sẵn, phòng bảo trì và tồn phòng thực tế.',
      state.reconciled,
    ],
    [
      'channels',
      RadioTower,
      'Thiết lập từng kênh OTA',
      'Kiểm tra mapping, ARI theo khoảng ngày đã chọn và xác nhận tác động trước khi kích hoạt.',
      false,
    ],
  ]
  const reviews = Math.max(state.bookingReviewCount, snapshot.onboarding?.reviewCount || 0)
  return (
    <div className="ota-hub-overview">
      <section className="ota-hub-welcome" aria-labelledby="ota-welcome-title">
        <div className="ota-hub-welcome-copy">
          <span className="ota-hub-eyebrow">{labelUi('PHÂN PHỐI PHÒNG TỪ PMS')}</span>
          <h2 id="ota-welcome-title">{labelUi('Thiết lập Channex theo từng bước')}</h2>
          <p>{labelUi('Kiểm tra mục chưa hoàn tất và mở cấu hình khi cần chỉnh sửa.')}</p>
          <div className="ota-hub-data-flow" aria-label={labelUi('Luồng dữ liệu')}>
            <span>LOHA PMS</span>
            <ArrowRight size={15} aria-hidden="true" />
            <span>Channex</span>
            <ArrowRight size={15} aria-hidden="true" />
            <span>{labelUi('Kênh OTA')}</span>
          </div>
        </div>
        <div className="ota-hub-next">
          <span className="ota-hub-eyebrow">
            {labelUi('BƯỚC TIẾP THEO')} <span>{number}</span>
          </span>
          <h3>{labelUi(title)}</h3>
          <p>{labelUi(description)}</p>
          <button type="button" className="ota-hub-primary" onClick={() => onSelect(state.next)}>
            {labelUi(canWrite ? 'Tiếp tục thiết lập' : 'Xem thiết lập')}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      </section>

      <section className="ota-hub-metrics" aria-label={labelUi('Tóm tắt dữ liệu PMS')}>
        <article>
          <BedDouble size={19} aria-hidden="true" />
          <div>
            <strong>
              {state.mapped}
              <span> / {state.total}</span>
            </strong>
            <p>{labelUi('Loại phòng đã ghép PMS')}</p>
          </div>
        </article>
        <article>
          <Clock3 size={19} aria-hidden="true" />
          <div>
            <strong>{state.pending.length}</strong>
            <p>{labelUi('Tác vụ gần đây đang chờ')}</p>
          </div>
        </article>
        <article className={reviews || state.failed.length ? 'needs-attention' : ''}>
          <ListChecks size={19} aria-hidden="true" />
          <div>
            <strong>{reviews}</strong>
            <p>{labelUi('Booking cần đối soát')}</p>
          </div>
          {reviews > 0 && (
            <button
              type="button"
              onClick={() => onSelect('history')}
              aria-label={labelUi('Xem booking cần đối soát')}
            >
              <ArrowUpRight size={17} aria-hidden="true" />
            </button>
          )}
        </article>
      </section>

      <div className="ota-hub-overview-grid">
        <section className="ota-hub-checklist" aria-labelledby="ota-setup-title">
          <div className="ota-hub-section-heading">
            <div>
              <span className="ota-hub-eyebrow">{labelUi('LỘ TRÌNH THIẾT LẬP')}</span>
              <h3 id="ota-setup-title">{labelUi('Chuẩn bị trước khi mở bán')}</h3>
            </div>
            <span className="ota-hub-progress">
              {state.completed}/3 {labelUi('bước PMS')}
            </span>
          </div>
          <div className="ota-hub-progress-track" aria-hidden="true">
            <span style={{ width: `${(state.completed / 3) * 100}%` }} />
          </div>
          <ol>
            {setup.map(([id, Icon, heading, detail, done]) => (
              <li key={id}>
                <span className={`ota-hub-step-icon${done ? ' is-complete' : ''}`}>
                  {done ? (
                    <Check size={18} aria-hidden="true" />
                  ) : (
                    <Icon size={18} aria-hidden="true" />
                  )}
                </span>
                <div>
                  <strong>{labelUi(heading)}</strong>
                  <p>{labelUi(detail)}</p>
                  <span className="ota-hub-step-status">
                    {labelUi(
                      done
                        ? 'Đã chuẩn bị tại PMS'
                        : id === 'channels'
                          ? 'Kiểm tra riêng từng kênh'
                          : 'Cần thiết lập',
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  className="ota-hub-open-step"
                  onClick={() => onSelect(id)}
                  aria-label={`${labelUi('Mở')} ${labelUi(heading)}`}
                >
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
        </section>
        <aside className="ota-hub-guidance" aria-labelledby="ota-flow-title">
          <details className="ota-hub-flow-help">
            <summary id="ota-flow-title">
              <CircleHelp size={16} aria-hidden="true" /> {labelUi('Hướng dẫn luồng dữ liệu')}
            </summary>
            <div className="ota-hub-direction">
              <ArrowUpRight size={19} aria-hidden="true" />
              <div>
                <strong>{labelUi('Giá & phòng trống')}</strong>
                <p>{labelUi('PMS → Channex → OTA')}</p>
              </div>
            </div>
            <div className="ota-hub-direction">
              <ArrowDownLeft size={19} aria-hidden="true" />
              <div>
                <strong>{labelUi('Đặt phòng & thay đổi')}</strong>
                <p>{labelUi('OTA → Channex → PMS')}</p>
              </div>
            </div>
          </details>
          <div className="ota-hub-delivery-note">
            <ShieldCheck size={20} aria-hidden="true" />
            <p>
              {labelUi(
                'Channex chấp nhận dữ liệu chưa xác nhận OTA đã nhận. Theo dõi từng kênh và hoàn tất đối soát trước khi xác nhận vận hành.',
              )}
            </p>
          </div>
          <button type="button" className="ota-hub-text-button" onClick={() => onSelect('history')}>
            {labelUi('Mở lịch sử xử lý')}
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </aside>
      </div>
      {(reviews > 0 || state.failed.length > 0) && (
        <div className="ota-hub-attention" role="status">
          <ListChecks size={20} aria-hidden="true" />
          <div>
            <strong>{labelUi('Có dữ liệu cần kiểm tra')}</strong>
            <p>
              {reviews} {labelUi('booking cần đối soát')} · {state.failed.length}{' '}
              {labelUi('tác vụ gần đây thất bại')}
            </p>
          </div>
          <button type="button" className="ota-button" onClick={() => onSelect('history')}>
            {labelUi('Xem & xử lý')}
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
