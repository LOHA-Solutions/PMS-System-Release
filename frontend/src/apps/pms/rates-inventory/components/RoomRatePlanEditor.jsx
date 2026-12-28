import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Pencil, Save, Tag, X } from 'lucide-react'
import LegacyOverlay from '../../components/LegacyOverlay.jsx'
import { decimalInput } from '../../../../shared/lib/number.js'
import { money } from '../../data/model.js'
import './MatrixRatePricing.css'
import './RoomRatePlanEditor.css'

export default function RoomRatePlanEditor({ rooms, plans, currency = 'VND', onClose, onSave }) {
  const roomIds = new Set(rooms.map((room) => room.id))
  const existing = plans.filter((plan) => plan.active !== false && roomIds.has(plan.roomTypeId))
  const [roomFilter, setRoomFilter] = useState(rooms.length === 1 ? rooms[0].id : '')
  const scoped = existing.filter((plan) => !roomFilter || plan.roomTypeId === roomFilter)
  const [draft, setDraft] = useState({ id: scoped[0]?.id || '', price: scoped[0]?.price || '' })
  const selected = scoped.find((plan) => plan.id === draft.id)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const working = useRef(false)
  const close = () => {
    if (!working.current) onClose()
  }
  function choose(plan) {
    setDraft({ id: plan?.id || '', price: plan?.price || '' })
    setError('')
    setNotice('')
  }
  function filter(value) {
    setRoomFilter(value)
    choose(existing.find((plan) => !value || plan.roomTypeId === value))
  }
  async function save(event) {
    event.preventDefault()
    if (working.current) return
    try {
      if (!selected) throw Error('Chọn gói giá hiện có của loại phòng cần cập nhật.')
      const price = decimalInput(draft.price, { min: '0.0001' })
      working.current = true
      setBusy(true)
      setError('')
      setNotice('')
      await onSave({
        id: selected.id,
        roomTypeId: selected.roomTypeId,
        name: selected.name,
        channel: selected.channel === 'Hotel' ? 'Direct' : selected.channel,
        remoteRatePlanId: selected.remoteRatePlanId || '',
        price,
      })
      setNotice('Đã cập nhật giá mặc định của gói đã chọn.')
    } catch (failure) {
      setError(failure.message)
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  return (
    <LegacyOverlay
      modal
      title="Quản lý rate plan"
      onClose={close}
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
        zIndex: 120,
        background: 'rgba(9,24,40,.55)',
      }}
    >
      <section className="matrix-quick-dialog room-rate-plan-editor">
        <header className="matrix-pricing-header">
          <div className="room-plan-heading">
            <span aria-hidden="true">
              <Tag size={20} />
            </span>
            <div>
              <h2>Rate plan theo loại phòng</h2>
              <p>Cập nhật các gói đã cấu hình tại Phòng & giá.</p>
            </div>
          </div>
          <button type="button" disabled={busy} aria-label="Đóng quản lý rate plan" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <form onSubmit={save}>
          <div className="matrix-pricing-body">
            <fieldset disabled={busy}>
              <div className="room-plan-form-grid">
                <label>
                  Loại phòng
                  <select
                    aria-label="Lọc loại phòng của gói"
                    value={roomFilter}
                    onChange={(event) => filter(event.target.value)}
                  >
                    <option value="">Tất cả loại phòng</option>
                    {rooms.map((room) => (
                      <option value={room.id} key={room.id}>
                        {room.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Gói giá hiện có
                  <select
                    aria-label="Chọn gói giá hiện có"
                    value={selected?.id || ''}
                    onChange={(event) =>
                      choose(scoped.find((plan) => plan.id === event.target.value))
                    }
                  >
                    <option value="" disabled>
                      Chọn gói giá
                    </option>
                    {scoped.map((plan) => (
                      <option value={plan.id} key={plan.id}>
                        {plan.name}
                        {!roomFilter
                          ? ' · ' + rooms.find((room) => room.id === plan.roomTypeId)?.name
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {selected && (
                  <>
                    <label>
                      Tên gói giá
                      <input aria-label="Tên rate plan" value={selected.name} readOnly />
                    </label>
                    <label>
                      Kênh / nguồn giá
                      <input
                        aria-label="Kênh bán của gói"
                        value={
                          ['Direct', 'Hotel'].includes(selected.channel)
                            ? 'Khách sạn · Đặt trực tiếp'
                            : selected.channel
                        }
                        readOnly
                      />
                    </label>
                    <label>
                      Giá mặc định / đêm · {currency}
                      <input
                        required
                        aria-label="Giá mặc định rate plan"
                        inputMode="decimal"
                        value={draft.price}
                        onChange={(event) => {
                          setDraft((old) => ({ ...old, price: event.target.value }))
                          setNotice('')
                        }}
                      />
                    </label>
                  </>
                )}
              </div>
              <p className="room-plan-hint">
                Mỗi gói dùng chung tồn phòng của hạng và có lịch giá riêng. Ghép phòng, chọn gói có
                sẵn và quản lý liên kết tại{' '}
                <Link to="/id/settings?section=channels">Phòng & giá</Link>.
              </p>
              <div className="room-plan-list-heading">
                <h3>Danh sách gói giá</h3>
                <span>{scoped.length} gói</span>
              </div>
              <div
                className="room-plan-table-scroll"
                role="region"
                aria-label="Danh sách rate plan, có thể cuộn ngang"
                tabIndex={0}
              >
                <table className="room-plan-table">
                  <thead>
                    <tr>
                      <th scope="col">Gói giá / loại phòng</th>
                      <th scope="col">Kênh bán</th>
                      <th scope="col">Giá mặc định</th>
                      <th scope="col">Liên kết</th>
                      <th scope="col">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scoped.map((plan) => (
                      <tr key={plan.id} className={selected?.id === plan.id ? 'is-selected' : ''}>
                        <td>
                          <strong>{plan.name}</strong>
                          <small>
                            {rooms.find((room) => room.id === plan.roomTypeId)?.name || '—'}
                          </small>
                        </td>
                        <td>
                          {['Direct', 'Hotel'].includes(plan.channel)
                            ? 'Đặt trực tiếp'
                            : plan.channel}
                        </td>
                        <td>{money(plan.price, currency)}</td>
                        <td>
                          <span
                            className={
                              'room-plan-link-status' + (plan.remoteRatePlanId ? ' is-linked' : '')
                            }
                          >
                            {plan.remoteRatePlanId
                              ? 'Đã liên kết OTA'
                              : ['Direct', 'Hotel'].includes(plan.channel)
                                ? 'Gói khách sạn'
                                : 'Chưa liên kết OTA'}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            aria-label={'Chỉnh sửa ' + plan.name}
                            aria-pressed={selected?.id === plan.id}
                            onClick={() => choose(plan)}
                          >
                            <Pencil size={14} aria-hidden="true" />
                            Chỉnh sửa
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!scoped.length && (
                  <p className="room-plan-empty">
                    Chưa có gói giá đã cấu hình cho loại phòng này. Chọn gói đang có tại Phòng & giá
                    trước khi cập nhật.
                  </p>
                )}
              </div>
            </fieldset>
            {error && (
              <p className="matrix-pricing-error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="room-plan-hint" role="status">
                {notice}
              </p>
            )}
          </div>
          <footer className="matrix-pricing-footer">
            <button type="button" disabled={busy} onClick={close}>
              Đóng
            </button>
            <button type="submit" className="primary" disabled={busy || !selected}>
              <Save size={16} aria-hidden="true" />
              {busy ? 'Đang lưu…' : 'Cập nhật gói giá'}
            </button>
          </footer>
        </form>
      </section>
    </LegacyOverlay>
  )
}
