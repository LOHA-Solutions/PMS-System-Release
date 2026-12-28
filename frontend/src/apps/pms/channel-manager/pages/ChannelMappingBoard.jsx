import { useEffect, useRef, useState } from 'react'
import { CalendarDays, RefreshCw, Save, Search, Settings2 } from 'lucide-react'
import FormDialog from '../../components/FormDialog.jsx'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { useDraftGuard } from '../../../../shared/drafts/DraftGuardProvider.jsx'
import { useChannels } from '../useChannels.js'
import {
  mappingDrafts,
  mappingPayload,
  mappingSummary,
  previewPrice,
  rateMappingState,
} from '../mappingWorkspace.js'
import '../ChannelMappingBoard.css'
import RatePlanPricing from '../../../manager/channex/components/RatePlanPricing.jsx'

export default function ChannelMappingBoard({ pms, onSaved, setupByAdmin = false }) {
  const workspace = useChannels(pms.requestTenant, pms.tenantId, '/channels/mapping-workspace')
  const catalog = useChannels(
    pms.requestTenant,
    pms.tenantId,
    '/channels/catalog',
    Boolean(workspace.data?.propertyId),
    workspace.revision,
  )
  if (workspace.error || catalog.error)
    return (
      <div className="ota-notice ota-notice--error" role="alert">
        <span>{workspace.error || catalog.error}</span>
        <button type="button" className="ota-button" onClick={workspace.refresh}>
          {labelUi('Thử lại')}
        </button>
      </div>
    )
  if (workspace.loading) return <p role="status">{labelUi('Đang tải cấu hình mapping…')}</p>
  if (!workspace.data?.propertyId)
    return (
      <p className="ota-notice ota-notice--info">
        {labelUi(
          setupByAdmin
            ? 'Khách sạn chưa được liên kết với Channex. Vui lòng liên hệ quản trị viên để thiết lập kết nối.'
            : 'Liên kết khách sạn ở bước Kết nối trước khi tải phòng và gói giá Channex.',
        )}
      </p>
    )
  if (catalog.loading)
    return <p role="status">{labelUi('Đang tải hạng phòng và gói giá từ Channex…')}</p>
  if (!catalog.data) return null
  return (
    <MappingEditor
      key={`${pms.tenantId}:${workspace.revision}`}
      pms={pms}
      initial={workspace.data}
      catalog={catalog.data}
      onRefresh={workspace.refresh}
      onSaved={onSaved}
    />
  )
}

export function MappingEditor({ pms, initial, catalog, onRefresh, onSaved }) {
  const [state, setState] = useState(initial)
  const [pricing, setPricing] = useState(null)
  const [baseline, setBaseline] = useState(() => mappingDrafts(initial, catalog))
  const [drafts, setDrafts] = useState(baseline)
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState('all'),
    [editorId, setEditorId] = useState(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const working = useRef(false)
  const editorElement = useRef(null)
  useEffect(() => {
    if (error && editorId) editorElement.current?.closest('dialog')?.scrollTo({ top: 0 })
  }, [error, editorId])
  const changed = Object.keys(drafts).filter(
    (id) => JSON.stringify(drafts[id]) !== JSON.stringify(baseline[id]),
  )
  const { requestLeave } = useDraftGuard({
    dirty: changed.length > 0,
    pending: busy,
    onDiscard: () => setDrafts(baseline),
  })
  const canWrite = pms.access('channels.write', 'OTA_SYNC', true).allowed
  const summary = mappingSummary(state, catalog)
  const money = (value) =>
    new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 4 }).format(value) +
    ' ' +
    (pms.settings?.currency || 'VND')
  function update(id, patch) {
    setDrafts((value) => ({ ...value, [id]: { ...value[id], ...patch } }))
    setMessage('')
  }
  function updateRate(id, rateId, patch) {
    update(id, {
      ratePlans: drafts[id].ratePlans.map((rate) =>
        rate.remoteRatePlanId === rateId ? { ...rate, ...patch } : rate,
      ),
    })
  }
  async function save(ids) {
    if (!canWrite || working.current || !ids.length) return
    working.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const next = await pms.requestTenant('/channels/mapping-workspace', {
        method: 'PUT',
        body: { revision: state.revision, rooms: ids.map((id) => mappingPayload(drafts[id])) },
      })
      const saved = mappingDrafts(next, catalog)
      setState(next)
      setBaseline(saved)
      setDrafts((current) =>
        Object.fromEntries(
          Object.keys(saved).map((id) => [id, ids.includes(id) ? saved[id] : current[id]]),
        ),
      )
      setMessage(
        `Đã lưu ${next.savedRooms} hạng phòng. Đối soát tồn phòng trước khi gửi thay đổi lên Channex.`,
      )
      setEditorId(null)
      onSaved?.()
    } catch (failure) {
      setError(failure.message || 'Không lưu được mapping. Vui lòng thử lại.')
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const rooms = catalog.roomTypes.filter((room) => {
    const incomplete =
      !state.mappings.some(
        (item) => item.channexRoomTypeId === room.id && item.active && !item.pauseRequested,
      ) ||
      catalog.ratePlans.some(
        (rate) => rate.roomTypeId === room.id && rateMappingState(state, room, rate) !== 'outbound',
      )
    return (
      room.name.toLocaleLowerCase('vi').includes(search.toLocaleLowerCase('vi')) &&
      (filter === 'all' || incomplete)
    )
  })
  return (
    <section
      className="channel-mapping-board"
      aria-labelledby="channel-mapping-title"
      aria-busy={busy}
    >
      <header className="cmb-heading">
        <div>
          <h2 id="channel-mapping-title" className="ota-visually-hidden">
            {labelUi('Ghép phòng & gói giá')}
          </h2>
          <p>{labelUi('Mở cấu hình từng hạng phòng để chọn phòng PMS, gói giá và tỷ lệ bán.')}</p>
        </div>
        <div className="cmb-actions">
          <button
            type="button"
            className="ota-button"
            disabled={busy || !canWrite || !Object.values(drafts).some((room) => room.roomTypeId)}
            onClick={() =>
              setDrafts((current) =>
                Object.fromEntries(
                  Object.entries(current).map(([id, room]) => [
                    id,
                    {
                      ...room,
                      ratePlans: room.ratePlans.map((rate) =>
                        room.roomTypeId &&
                        !rate.localRatePlanId &&
                        catalog.ratePlans.some(
                          (item) => item.id === rate.remoteRatePlanId && item.supported,
                        )
                          ? { ...rate, useCatalogRate: true }
                          : rate,
                      ),
                    },
                  ]),
                ),
              )
            }
          >
            {labelUi('Dùng các gói hiện có')}
          </button>
          <button
            type="button"
            className="ota-button"
            disabled={busy}
            onClick={() => requestLeave(onRefresh)}
          >
            <RefreshCw size={15} />
            {labelUi('Tải lại từ Channex')}
          </button>
          <button
            type="button"
            className="ota-button ota-button--primary"
            disabled={busy || !canWrite || !changed.length}
            onClick={() => save(changed)}
          >
            <Save size={15} />
            {labelUi(busy ? 'Đang lưu…' : 'Lưu tất cả')}
            {changed.length > 0 && ` (${changed.length})`}
          </button>
        </div>
      </header>
      <div className="cmb-metrics">
        <article>
          <span>{labelUi('Hạng phòng Channex')}</span>
          <strong>
            {summary.mappedRooms} / {summary.rooms} {labelUi('đã ghép')}
          </strong>
        </article>
        <article>
          <span>{labelUi('Gói giá Channex')}</span>
          <strong>
            {summary.outbound} {labelUi('gửi giá')} · {summary.missingRates}{' '}
            {labelUi('chưa cấu hình gửi')}
          </strong>
        </article>
        <article
          className={
            summary.missingRates || summary.rooms > summary.mappedRooms ? 'needs-attention' : ''
          }
        >
          <span>{labelUi('Cần xử lý')}</span>
          <strong>
            {summary.rooms - summary.mappedRooms} {labelUi('hạng phòng')} · {summary.missingRates}{' '}
            {labelUi('gói giá')}
          </strong>
        </article>
      </div>
      {error && !editorId && (
        <p role="alert" className="ota-notice ota-notice--error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="ota-notice ota-notice--success">
          {message}
        </p>
      )}
      {!canWrite && (
        <p className="ota-notice ota-notice--info">
          {labelUi('Bạn có quyền xem cấu hình. Cần quyền quản lý kênh để lưu thay đổi.')}
        </p>
      )}
      <div className="cmb-toolbar">
        <div>
          <label className="cmb-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label={labelUi('Tìm hạng phòng Channex')}
              placeholder={labelUi('Tìm hạng phòng Channex')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="cmb-actions">
            {[
              ['all', 'Tất cả'],
              ['incomplete', 'Chưa hoàn tất'],
            ].map(([id, label]) => (
              <button
                type="button"
                key={id}
                className={`ota-button ${filter === id ? 'is-selected' : ''}`}
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {labelUi(label)}
              </button>
            ))}
          </div>
        </div>
      </div>
      <details className="cmb-explainer">
        <summary>{labelUi('Cách tính giá và số phòng gửi')}</summary>
        <p className="cmb-help">
          {labelUi(
            'PMS tính giá gửi = giá PMS × (1 + điều chỉnh %). Giá theo ngày được ưu tiên hơn giá cơ bản. Tồn gửi = làm tròn xuống (phòng còn bán × tỷ lệ bán %). Các tỷ lệ áp dụng chung qua Channex, không cộng thêm vào giá gốc PMS.',
          )}
        </p>
      </details>
      {rooms.map((room) => {
        const draft = drafts[room.id],
          mapping = state.mappings.find((item) => item.channexRoomTypeId === room.id)
        const rates = catalog.ratePlans.filter((rate) => rate.roomTypeId === room.id)
        const localRoom = state.roomTypes.find((local) => local.id === mapping?.roomTypeId)
        const outbound = rates.filter(
          (rate) => rateMappingState(state, room, rate) === 'outbound',
        ).length
        const locked = mapping?.targetLocked || mapping?.pauseRequested
        const complete =
          mapping?.active &&
          !mapping.pauseRequested &&
          rates.every((rate) => rateMappingState(state, room, rate) === 'outbound')
        return (
          <article className="cmb-card" key={room.id}>
            <header>
              <div>
                <h3>{room.name}</h3>
                <small>
                  {localRoom
                    ? `${labelUi('PMS')}: ${localRoom.name}`
                    : labelUi('Chưa ghép với hạng phòng PMS')}
                </small>
                <small>
                  {outbound}/{rates.length} {labelUi('gói giá đã cấu hình gửi')}
                  {rates.length > outbound &&
                    ` · ${rates.length - outbound} ${labelUi('gói cần kiểm tra')}`}
                </small>
              </div>
              <div className="cmb-actions">
                <span className={`cmb-status ${complete ? 'is-complete' : ''}`}>
                  {labelUi(
                    mapping?.pauseRequested
                      ? 'Đang đóng bán'
                      : complete
                        ? 'Đã ghép đủ gói'
                        : 'Cần cấu hình',
                  )}
                </span>
                {changed.includes(room.id) && (
                  <small className="cmb-unsaved">{labelUi('Chưa lưu')}</small>
                )}
                <button
                  type="button"
                  className="ota-button"
                  disabled={busy}
                  aria-haspopup="dialog"
                  aria-label={`${canWrite ? 'Cấu hình' : 'Xem cấu hình'} ${room.name}`}
                  onClick={() => {
                    setError('')
                    setEditorId(room.id)
                  }}
                >
                  <Settings2 size={15} aria-hidden="true" />
                  {labelUi(canWrite ? 'Cấu hình' : 'Xem cấu hình')}
                </button>
              </div>
            </header>
            {editorId === room.id && (
              <FormDialog
                title={`${labelUi(canWrite ? 'Cấu hình' : 'Xem cấu hình')} · ${room.name}`}
                busy={busy}
                error={error}
                onClose={() => setEditorId(null)}
              >
                <div className="cmb-room-editor" ref={editorElement}>
                  <p className="cmb-help">
                    {labelUi('Mã hạng phòng Channex')}: <code>{room.id}</code>
                  </p>
                  <div className="cmb-card-body">
                    <fieldset disabled={!canWrite || busy || mapping?.pauseRequested}>
                      <label className="cmb-active">
                        <input
                          type="checkbox"
                          checked={draft.active}
                          onChange={(event) => update(room.id, { active: event.target.checked })}
                        />
                        {labelUi('Bật gửi giá và tồn phòng cho hạng phòng này')}
                      </label>
                      {!draft.active && (
                        <p className="cmb-help">
                          {labelUi(
                            'Lưu để tạm dừng. Ghép nối đã có lịch sử sẽ đóng bán qua tác vụ tự động; theo dõi kết quả tại Tác vụ & lịch sử.',
                          )}
                        </p>
                      )}
                      <div className="cmb-room-fields">
                        <label>
                          {labelUi('Hạng phòng PMS')}
                          <select
                            value={draft.roomTypeId}
                            disabled={Boolean(locked)}
                            onChange={(event) =>
                              update(room.id, {
                                roomTypeId: event.target.value,
                                ratePlans: draft.ratePlans.map((rate) => ({
                                  ...rate,
                                  localRatePlanId: '',
                                })),
                              })
                            }
                          >
                            <option value="">{labelUi('Chọn hạng phòng PMS')}</option>
                            {state.roomTypes.map((local) => (
                              <option
                                key={local.id}
                                value={local.id}
                                disabled={Object.values(drafts).some(
                                  (other) =>
                                    other.remoteRoomId !== room.id && other.roomTypeId === local.id,
                                )}
                              >
                                {local.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {labelUi('Tỷ lệ bán phòng')}
                          <span className="cmb-percent">
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="0.01"
                              aria-label={`Tỷ lệ bán ${room.name}`}
                              value={draft.allocationPercent}
                              onChange={(event) =>
                                update(room.id, { allocationPercent: event.target.value })
                              }
                            />
                            %
                          </span>
                        </label>
                        {/* <label>
                          {labelUi('Gói gửi giá chính')}
                          <select
                            value={draft.primaryRatePlanId}
                            disabled={Boolean(locked)}
                            onChange={(event) =>
                              update(room.id, { primaryRatePlanId: event.target.value })
                            }
                          >
                            <option value="">{labelUi('Chọn gói chính')}</option>
                            {rates.map((rate) => (
                              <option key={rate.id} value={rate.id} disabled={!rate.supported}>
                                {rate.name}
                              </option>
                            ))}
                          </select>
                        </label> */}
                      </div>
                      {locked && (
                        <p className="cmb-help">
                          {labelUi(
                            'Mã phòng và gói chính được bảo vệ do đã có lịch sử đồng bộ. Các gói đã liên kết cần đối soát trước khi đổi.',
                          )}
                        </p>
                      )}
                      <div
                        className="cmb-rate-table"
                        role="table"
                        aria-label={`Gói giá ${room.name}`}
                      >
                        <div className="cmb-rate-header" role="row">
                          <span role="columnheader">{labelUi('Gói giá Channel Manager')}</span>
                          <span role="columnheader">{labelUi('Gói giá PMS')}</span>
                          <span role="columnheader">{labelUi('Điều chỉnh giá')}</span>
                          <span role="columnheader">{labelUi('Trạng thái đã lưu')}</span>
                        </div>
                        {rates.map((rate) => {
                          const value = draft.ratePlans.find(
                            (item) => item.remoteRatePlanId === rate.id,
                          )
                          const linked = state.ratePlans.find(
                            (plan) => plan.id === value.localRatePlanId && plan.remoteRatePlanId,
                          )
                          const status = rateMappingState(state, room, rate),
                            isPrimary = draft.primaryRatePlanId === rate.id
                          const source =
                            state.ratePlans.find((plan) => plan.id === value.localRatePlanId) ||
                            (isPrimary || value.useCatalogRate
                              ? state.roomTypes.find((local) => local.id === draft.roomTypeId)
                              : null)
                          const percent = value.adjustmentPercent
                          const preview = source ? previewPrice(source.price, percent) : null
                          return (
                            <div className="cmb-rate-row" role="row" key={rate.id}>
                              <div role="cell">
                                <strong>{rate.name}</strong>
                                <details className="cmb-rate-reference">
                                  <summary>{labelUi('Mã Channex')}</summary>
                                  <code>{rate.id}</code>
                                </details>
                                {canWrite && status === 'outbound' && rate.supported && (
                                  <button
                                    type="button"
                                    className="ota-button cmb-price-button"
                                    aria-label={`Thiết lập giá gói ${rate.name}`}
                                    disabled={busy || changed.length > 0}
                                    onClick={() => setPricing(rate)}
                                  >
                                    <CalendarDays size={14} aria-hidden="true" />
                                    {labelUi('Thiết lập giá')}
                                  </button>
                                )}
                                {isPrimary && <small>{labelUi('Gói gửi chính')}</small>}
                                {!rate.supported && (
                                  <small>
                                    {labelUi(
                                      'Gói không hỗ trợ gửi giá trực tiếp; kiểm tra cấu hình Channex.',
                                    )}
                                  </small>
                                )}
                              </div>
                              <div role="cell">
                                <select
                                  aria-label={`Gói PMS cho ${rate.name} · ${room.name}`}
                                  value={
                                    value.useCatalogRate ? '__catalog__' : value.localRatePlanId
                                  }
                                  disabled={!rate.supported || !draft.roomTypeId || Boolean(linked)}
                                  onChange={(event) =>
                                    updateRate(room.id, rate.id, {
                                      localRatePlanId:
                                        event.target.value === '__catalog__'
                                          ? ''
                                          : event.target.value,
                                      useCatalogRate: event.target.value === '__catalog__',
                                    })
                                  }
                                >
                                  <option value="">
                                    {labelUi(
                                      isPrimary
                                        ? 'Giá cơ bản hạng phòng PMS'
                                        : 'Chưa chọn gói giá PMS',
                                    )}
                                  </option>
                                  <option value="__catalog__">
                                    {labelUi('Dùng gói hiện có')} · {rate.name}
                                  </option>
                                  {state.ratePlans
                                    .filter(
                                      (plan) =>
                                        plan.roomTypeId === draft.roomTypeId &&
                                        !['Direct', 'Hotel'].includes(plan.channel),
                                    )
                                    .map((plan) => (
                                      <option
                                        key={plan.id}
                                        value={plan.id}
                                        disabled={
                                          Boolean(
                                            plan.remoteRatePlanId &&
                                            plan.remoteRatePlanId !== rate.id,
                                          ) ||
                                          Object.values(drafts).some((other) =>
                                            other.ratePlans.some(
                                              (item) =>
                                                item.remoteRatePlanId !== rate.id &&
                                                item.localRatePlanId === plan.id,
                                            ),
                                          )
                                        }
                                      >
                                        {plan.name}
                                      </option>
                                    ))}
                                </select>
                                {preview !== null && (
                                  <small className="cmb-preview">
                                    {money(Number(source.price))} × (1{' '}
                                    {Number(percent) < 0 ? '−' : '+'} {Math.abs(Number(percent))}%)
                                    = <strong>{money(preview)}</strong> ·{' '}
                                    {labelUi('giá cơ bản dự kiến gửi')}
                                  </small>
                                )}
                              </div>
                              <div role="cell" className="cmb-percent">
                                <input
                                  type="number"
                                  min="-99"
                                  max="1000"
                                  step="0.01"
                                  aria-label={`Điều chỉnh ${rate.name} · ${room.name}`}
                                  value={percent}
                                  disabled={
                                    !value.localRatePlanId && !value.useCatalogRate && !isPrimary
                                  }
                                  onChange={(event) =>
                                    updateRate(room.id, rate.id, {
                                      adjustmentPercent: event.target.value,
                                    })
                                  }
                                />
                                %
                              </div>
                              <span
                                role="cell"
                                className={`cmb-status ${status === 'outbound' ? 'is-complete' : ''}`}
                              >
                                {labelUi(
                                  status === 'outbound'
                                    ? 'Đã mapping gửi giá'
                                    : status === 'inbound'
                                      ? 'Chỉ nhận booking'
                                      : 'Chưa cấu hình',
                                )}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                      {!state.ratePlans.some(
                        (plan) =>
                          plan.roomTypeId === draft.roomTypeId &&
                          !['Direct', 'Hotel'].includes(plan.channel),
                      ) &&
                        draft.roomTypeId && (
                          <p className="cmb-help">
                            {labelUi(
                              'Chọn Dùng gói hiện có để sử dụng đúng gói Channex của hạng phòng này. Giá khởi tạo từ hạng phòng PMS; không tạo tên gói hoặc mã OTA mới.',
                            )}
                          </p>
                        )}
                    </fieldset>
                  </div>
                  <div className="cmb-editor-footer">
                    <p className="cmb-help">
                      {labelUi(
                        'Đóng cửa sổ vẫn giữ các thay đổi chưa lưu. Chỉ lưu khi đã kiểm tra đúng phòng và gói giá.',
                      )}
                    </p>
                    <div className="cmb-actions">
                      <button
                        type="button"
                        className="ota-button"
                        disabled={busy}
                        onClick={() => setEditorId(null)}
                      >
                        {labelUi('Đóng')}
                      </button>
                      <button
                        type="button"
                        className="ota-button"
                        disabled={busy || !changed.includes(room.id)}
                        onClick={() => {
                          update(room.id, baseline[room.id])
                          setError('')
                        }}
                      >
                        {labelUi('Hoàn tác')}
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          className="ota-button ota-button--primary"
                          disabled={
                            busy ||
                            !draft.roomTypeId ||
                            !draft.primaryRatePlanId ||
                            !changed.includes(room.id) ||
                            mapping?.pauseRequested
                          }
                          onClick={() => save([room.id])}
                        >
                          <Save size={15} aria-hidden="true" />
                          {labelUi(busy ? 'Đang lưu…' : 'Lưu hạng phòng')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </FormDialog>
            )}
          </article>
        )
      })}
      {!rooms.length && (
        <p role="status">
          {labelUi(
            catalog.roomTypes.length
              ? 'Không có hạng phòng phù hợp bộ lọc.'
              : 'Channex chưa có hạng phòng. Tạo phòng và gói giá trên Channex rồi tải lại CMS.',
          )}
        </p>
      )}
      {canWrite && pricing && (
        <RatePlanPricing
          account={{ environment: state.environment }}
          property={{
            id: state.propertyId,
            timezone: pms.settings?.timezone || 'Asia/Ho_Chi_Minh',
          }}
          plan={pricing}
          requestPricing={pms.requestTenant}
          onClose={() => setPricing(null)}
          onSaved={() => {
            setPricing(null)
            onSaved?.()
          }}
        />
      )}
    </section>
  )
}
