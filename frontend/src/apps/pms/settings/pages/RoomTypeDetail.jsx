import { useId, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowRightLeft, Info, Plus, Trash2 } from 'lucide-react'
import { tr as labelUi } from '../../../../shared/i18n/useI18n.js'
import { useDraftGuard } from '../../../../shared/drafts/DraftGuardProvider.jsx'
import { usePms } from '../../data/usePms.js'
import { money } from '../../data/model.js'
import FormDialog from '../../components/FormDialog.jsx'
import { catalogNumericInput } from './catalogForm.js'
import './RoomTypeDetail.css'

const tabs = {
  info: 'Thông tin phòng',
  rooms: 'Phòng ở',
  description: 'Mô tả & Tiện nghi',
  images: 'Hình ảnh',
}
const roomValue = (room) => ({ name: room.name || '', floor: room.floor || '' })
function initial(type, rooms) {
  return {
    info: {
      code: type.code || '',
      name: type.name,
      capacity: String(type.capacity),
      price: String(type.price),
    },
    rooms: Object.fromEntries(rooms.map((room) => [room.id, roomValue(room)])),
    description: type.description || '',
    amenities: (type.amenities || []).join('\n'),
    images: (type.images || []).map((image) => ({ ...image })),
  }
}

export default function RoomTypeDetail({ type, onBack }) {
  const pms = usePms(),
    id = useId()
  const [params] = useSearchParams()
  const [tab, setTab] = useState(() =>
    Object.hasOwn(tabs, params.get('roomTab')) ? params.get('roomTab') : 'info',
  )
  const rooms = pms.rooms
    .filter((room) => room.typeId === type.id)
    .toSorted((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
  const [draft, setDraft] = useState(() => initial(type, rooms))
  const [baseline, setBaseline] = useState(draft)
  const working = useRef(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [detail, setDetail] = useState(null),
    [transfer, setTransfer] = useState(null)
  const [targetType, setTargetType] = useState(''),
    [transferError, setTransferError] = useState('')
  const canWrite = pms.access('settings.write').allowed
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const discard = () => {
    const reset = initial(type, rooms)
    setBaseline(reset)
    setDraft(reset)
    setError('')
    setMessage('')
  }
  const { requestLeave } = useDraftGuard({
    dirty,
    pending: () => working.current,
    onDiscard: discard,
  })
  const updateInfo = (key, value) =>
    setDraft((current) => ({ ...current, info: { ...current.info, [key]: value } }))
  const updateRoom = (room, key, value) =>
    setDraft((current) => ({
      ...current,
      rooms: {
        ...current.rooms,
        [room.id]: { ...(current.rooms[room.id] || roomValue(room)), [key]: value },
      },
    }))
  async function save(event) {
    event.preventDefault()
    if (!canWrite || working.current || !dirty) return
    setError('')
    setMessage('')
    try {
      const values = { id: type.id }
      for (const key of ['code', 'name', 'capacity', 'price'])
        if (draft.info[key] !== baseline.info[key]) {
          if (key === 'capacity' || key === 'price')
            values[key] = catalogNumericInput(key, draft.info[key])
          else {
            if (!draft.info[key].trim())
              throw new Error(labelUi('Mã và tên loại phòng không được để trống.'))
            values[key] = draft.info[key].trim()
          }
        }
      if (draft.description !== baseline.description) values.description = draft.description
      if (draft.amenities !== baseline.amenities)
        values.amenities = [
          ...new Set(
            draft.amenities
              .split('\n')
              .map((value) => value.trim())
              .filter(Boolean),
          ),
        ]
      if (JSON.stringify(draft.images) !== JSON.stringify(baseline.images))
        values.images = draft.images
      const changed = rooms.flatMap((room) => {
        const value = draft.rooms[room.id] || roomValue(room),
          before = baseline.rooms[room.id] || roomValue(room)
        return JSON.stringify(value) === JSON.stringify(before)
          ? []
          : [{ id: room.id, ...value, expectedName: before.name, expectedFloor: before.floor }]
      })
      if (changed.length) values.roomDetails = changed
      working.current = true
      setBusy(true)
      await pms.saveMaster('roomTypes', values)
      const saved = {
        ...draft,
        info: {
          ...draft.info,
          code: draft.info.code.trim(),
          name: draft.info.name.trim(),
          capacity: String(values.capacity ?? draft.info.capacity),
          price: String(values.price ?? draft.info.price),
        },
        rooms: Object.fromEntries(
          Object.entries(draft.rooms).map(([key, room]) => [
            key,
            { name: room.name.trim(), floor: room.floor.trim() },
          ]),
        ),
        description: draft.description.trim(),
        amenities: [
          ...new Set(
            draft.amenities
              .split('\n')
              .map((value) => value.trim())
              .filter(Boolean),
          ),
        ].join('\n'),
        images: draft.images.map((image) => ({
          url: image.url.trim(),
          caption: image.caption.trim(),
        })),
      }
      setBaseline(saved)
      setDraft(saved)
      setMessage(labelUi('Đã lưu chi tiết loại phòng.'))
    } catch (failure) {
      setError(failure.message)
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  async function move(event) {
    event.preventDefault()
    if (!canWrite || working.current || !transfer || !targetType) return
    working.current = true
    setBusy(true)
    setTransferError('')
    try {
      await pms.saveMaster('rooms', { id: transfer.id, typeId: targetType })
      setTransfer(null)
      setTargetType('')
      setMessage(labelUi('Đã chuyển loại phòng.'))
    } catch (failure) {
      setTransferError(failure.message)
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  return (
    <section className="room-type-detail" aria-busy={busy}>
      <header>
        <h2>
          {labelUi('Cập nhật loại phòng')}: {type.name}
        </h2>
        <p>
          {labelUi('Số phòng đang sử dụng')}:{' '}
          <strong>{rooms.filter((room) => room.active !== false).length}</strong> ·{' '}
          {labelUi('Tổng phòng đã tạo')}: <strong>{rooms.length}</strong>
        </p>
      </header>
      <div
        className="room-type-detail-tabs"
        role="tablist"
        aria-label={labelUi('Chi tiết loại phòng')}
      >
        {Object.entries(tabs).map(([key, label]) => (
          <button
            type="button"
            role="tab"
            key={key}
            id={`${id}-${key}`}
            aria-controls={`${id}-${key}-panel`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const buttons = [...event.currentTarget.parentElement.querySelectorAll('[role=tab]')]
              const index = buttons.indexOf(event.currentTarget)
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) %
                      buttons.length
              buttons[next].focus()
              buttons[next].click()
            }}
          >
            {labelUi(label)}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="room-type-detail-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="room-type-detail-success">
          {message}
        </p>
      )}
      <form onSubmit={save}>
        <fieldset disabled={busy}>
          <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`}>
            {tab === 'info' && (
              <div className="room-type-info-fields">
                <label>
                  {labelUi('Mã loại phòng')}
                  <input
                    readOnly={!canWrite}
                    value={draft.info.code}
                    maxLength={40}
                    onChange={(e) => updateInfo('code', e.target.value)}
                  />
                </label>
                <label>
                  {labelUi('Tên loại phòng')}
                  <input
                    readOnly={!canWrite}
                    required
                    value={draft.info.name}
                    maxLength={120}
                    onChange={(e) => updateInfo('name', e.target.value)}
                  />
                </label>
                <label>
                  {labelUi('Sức chứa / phòng')}
                  <input
                    readOnly={!canWrite}
                    required
                    inputMode="numeric"
                    value={draft.info.capacity}
                    onChange={(e) => updateInfo('capacity', e.target.value)}
                  />
                </label>
                <label>
                  {labelUi('Giá niêm yết')}
                  <input
                    readOnly={!canWrite}
                    required
                    inputMode="decimal"
                    value={draft.info.price}
                    onChange={(e) => updateInfo('price', e.target.value)}
                  />
                  <small>{money(type.price, pms.settings.currency)}</small>
                </label>
              </div>
            )}
            {tab === 'rooms' && (
              <>
                <p className="room-type-detail-note">
                  <Info size={15} aria-hidden="true" />
                  {labelUi(
                    'Cập nhật tên và tầng cho từng phòng. Số phòng được giữ nguyên để bảo toàn đặt phòng hiện có.',
                  )}
                </p>
                <label className="room-type-inactive">
                  <input
                    readOnly={!canWrite}
                    type="checkbox"
                    checked={showInactive}
                    onChange={(e) => setShowInactive(e.target.checked)}
                  />
                  {labelUi('Hiển thị phòng đã ngừng sử dụng')}
                </label>
                <div className="room-type-room-scroll">
                  <table>
                    <thead>
                      <tr>
                        {['#', 'Tên phòng', 'Số phòng', 'Tầng', 'Thao tác', 'Nội dung'].map(
                          (label) => (
                            <th key={label} scope="col">
                              {labelUi(label)}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {rooms
                        .filter((room) => showInactive || room.active !== false)
                        .map((room, index) => (
                          <tr key={room.id}>
                            <td>{index + 1}</td>
                            <td>
                              <input
                                readOnly={!canWrite}
                                aria-label={`${labelUi('Tên phòng')} ${room.id}`}
                                value={draft.rooms[room.id]?.name ?? room.name ?? ''}
                                placeholder={`R - ${room.id}`}
                                maxLength={120}
                                onChange={(e) => updateRoom(room, 'name', e.target.value)}
                              />
                            </td>
                            <td>
                              <strong>{room.id}</strong>
                              {room.active === false && <small>{labelUi('Ngừng sử dụng')}</small>}
                            </td>
                            <td>
                              <input
                                readOnly={!canWrite}
                                aria-label={`${labelUi('Tầng của phòng')} ${room.id}`}
                                value={draft.rooms[room.id]?.floor ?? room.floor ?? ''}
                                maxLength={120}
                                onChange={(e) => updateRoom(room, 'floor', e.target.value)}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                className="room-type-icon-button"
                                title={
                                  dirty
                                    ? labelUi('Lưu thay đổi trước khi chuyển loại phòng')
                                    : labelUi('Chuyển loại phòng')
                                }
                                aria-label={`${labelUi('Chuyển loại phòng')} ${room.id}`}
                                disabled={!canWrite || dirty || room.active === false}
                                onClick={() => {
                                  setTransfer(room)
                                  setTargetType('')
                                  setTransferError('')
                                }}
                              >
                                <ArrowRightLeft size={16} aria-hidden="true" />
                              </button>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="room-type-text-button"
                                onClick={() => setDetail(room)}
                              >
                                {labelUi('Chi tiết')}
                              </button>
                            </td>
                          </tr>
                        ))}
                      {!rooms.some((room) => showInactive || room.active !== false) && (
                        <tr>
                          <td colSpan={6}>
                            {labelUi(
                              'Chưa có phòng thuộc loại này. Thêm số phòng từ danh sách loại phòng.',
                            )}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {tab === 'description' && (
              <div className="room-type-content-fields">
                <label>
                  {labelUi('Mô tả loại phòng')}
                  <textarea
                    readOnly={!canWrite}
                    rows={5}
                    maxLength={5000}
                    value={draft.description}
                    onChange={(e) =>
                      setDraft((current) => ({ ...current, description: e.target.value }))
                    }
                  />
                </label>
                <label>
                  {labelUi('Tiện nghi (mỗi dòng một mục)')}
                  <textarea
                    readOnly={!canWrite}
                    rows={5}
                    value={draft.amenities}
                    onChange={(e) =>
                      setDraft((current) => ({ ...current, amenities: e.target.value }))
                    }
                  />
                </label>
              </div>
            )}
            {tab === 'images' && (
              <div className="room-type-images">
                {!draft.images.length && <p>{labelUi('Chưa có hình ảnh cho loại phòng này.')}</p>}
                {draft.images.map((image, index) => (
                  <div className="room-type-image" key={index}>
                    {image.url.startsWith('https://') && (
                      <img
                        src={image.url}
                        alt={image.caption || type.name}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    )}
                    <label>
                      {labelUi('Đường dẫn ảnh HTTPS')}
                      <input
                        readOnly={!canWrite}
                        type="url"
                        required
                        maxLength={2000}
                        value={image.url}
                        onChange={(e) =>
                          setDraft((current) => ({
                            ...current,
                            images: current.images.map((row, i) =>
                              i === index ? { ...row, url: e.target.value } : row,
                            ),
                          }))
                        }
                      />
                    </label>
                    <label>
                      {labelUi('Chú thích ảnh')}
                      <input
                        readOnly={!canWrite}
                        maxLength={200}
                        value={image.caption}
                        onChange={(e) =>
                          setDraft((current) => ({
                            ...current,
                            images: current.images.map((row, i) =>
                              i === index ? { ...row, caption: e.target.value } : row,
                            ),
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      aria-label={`${labelUi('Xóa ảnh')} ${index + 1}`}
                      disabled={!canWrite}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          images: current.images.filter((_, i) => i !== index),
                        }))
                      }
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  disabled={!canWrite || draft.images.length >= 12}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      images: [...current.images, { url: '', caption: '' }],
                    }))
                  }
                >
                  <Plus size={15} aria-hidden="true" />
                  {labelUi('Thêm ảnh')}
                </button>
              </div>
            )}
          </div>
        </fieldset>
        <footer>
          {canWrite && (
            <button type="submit" className="is-primary" disabled={busy || !dirty}>
              {labelUi(busy ? 'Đang lưu…' : 'Lưu')}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => requestLeave(onBack)}>
            {labelUi('Quay lại')}
          </button>
          {dirty && (
            <button type="button" disabled={busy} onClick={() => requestLeave(discard)}>
              {labelUi('Bỏ thay đổi')}
            </button>
          )}
        </footer>
      </form>
      {detail && (
        <FormDialog
          title={`${labelUi('Chi tiết phòng')} ${detail.id}`}
          onClose={() => setDetail(null)}
        >
          <dl className="room-type-room-facts">
            <dt>{labelUi('Tên phòng')}</dt>
            <dd>{detail.name || `R - ${detail.id}`}</dd>
            <dt>{labelUi('Loại phòng')}</dt>
            <dd>{type.name}</dd>
            <dt>{labelUi('Tầng')}</dt>
            <dd>{detail.floor || labelUi('Chưa khai báo')}</dd>
            <dt>{labelUi('Trạng thái')}</dt>
            <dd>
              {labelUi(
                {
                  clean: 'Sạch',
                  dirty: 'Chưa dọn',
                  inspection: 'Đang kiểm tra',
                  maintenance: 'Bảo trì',
                }[detail.condition] ||
                  detail.condition ||
                  '',
              )}
            </dd>
          </dl>
        </FormDialog>
      )}
      {transfer && (
        <FormDialog
          title={`${labelUi('Chuyển loại phòng')} ${transfer.id}`}
          busy={busy}
          error={transferError}
          onClose={() => {
            setTransfer(null)
            setTransferError('')
          }}
        >
          <form onSubmit={move} className="room-type-transfer">
            <label>
              {labelUi('Loại phòng mới')}
              <select
                required
                value={targetType}
                disabled={busy}
                onChange={(e) => setTargetType(e.target.value)}
              >
                <option value="">{labelUi('Chọn loại phòng')}</option>
                {pms.roomTypes
                  .filter((row) => row.id !== type.id && row.active !== false)
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
              </select>
            </label>
            <p>
              {labelUi(
                'Phòng có đặt chỗ đang hoạt động cần được xử lý trước khi chuyển loại phòng.',
              )}
            </p>
            <button type="submit" disabled={busy || !targetType}>
              {labelUi('Chuyển phòng')}
            </button>
          </form>
        </FormDialog>
      )}
    </section>
  )
}
