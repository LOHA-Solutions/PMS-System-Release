import { usePms } from '../../data/usePms.js'
import { useSearchParams } from 'react-router-dom'
import { t, tr as labelUi, useI18n } from '../../../../shared/i18n/useI18n.js'
import { MasterGrid } from './SettingsCatalogs.jsx'
import RoomTypeDetail from './RoomTypeDetail.jsx'

export default function RoomTypesGrid() {
  useI18n()
  const { roomTypes, rooms } = usePms()
  const [params, setParams] = useSearchParams()
  const selected = params.get('roomType')
  const open = (row, field) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      next.set('roomType', row.id)
      next.set('roomTab', field === 'roomNumbers' ? 'rooms' : 'info')
      return next
    })
  const close = () =>
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      next.delete('roomType')
      next.delete('roomTab')
      return next
    })
  const rows = roomTypes.map((type) => ({
    ...type,
    adults: type.adults ?? type.capacity - (type.children ?? 0),
    children: type.children ?? 0,
    quantity: rooms.filter((room) => room.typeId === type.id && room.active !== false).length,
    roomNumbers: rooms
      .filter((room) => room.typeId === type.id && room.active !== false)
      .map((room) => room.id)
      .join(', '),
  }))
  const fields = [
    { key: 'code', label: 'Mã' },
    { key: 'name', label: 'Tên Loại Phòng', openDetails: true },
    { key: 'roomNumbers', label: 'Danh sách số phòng', openDetails: true },
    { key: 'quantity', label: 'Số lượng', type: 'number', readOnly: true },
    { key: 'adults', label: 'Người lớn', type: 'number', default: 2 },
    { key: 'children', label: 'Trẻ em', type: 'number', default: 0 },
    { key: 'price', label: 'Giá niêm yết', type: 'number' },
  ]
  const transform = (item) => {
    if (item.adults + item.children > 50) throw new Error(labelUi('Tổng sức chứa tối đa 50 người.'))
    const result = {
      ...Object.fromEntries(
        Object.entries(item).filter(([key]) =>
          ['id', 'code', 'name', 'adults', 'children', 'price'].includes(key),
        ),
      ),
      roomNumbers: item.roomNumbers
        .split(',')
        .map((number) => number.trim().replace(/^R(?=\d)/i, ''))
        .filter(Boolean),
    }
    // Only fields owned by this editor are written; detailed content stays untouched.
    return result
  }
  if (selected) {
    const type = roomTypes.find((type) => type.id === selected)
    return type ? (
      <RoomTypeDetail key={selected} type={type} onBack={close} />
    ) : (
      <section role="alert">
        <p>{labelUi('Không tìm thấy loại phòng trong khách sạn đang chọn.')}</p>
        <button type="button" onClick={close}>
          {labelUi('Quay lại danh sách')}
        </button>
      </section>
    )
  }
  return (
    <MasterGrid
      catalog="roomTypes"
      title={t('settings.roomTypes')}
      description={t('settingsUi.roomCount', {
        count: rooms.filter((room) => room.active !== false).length,
      })}
      rows={rows}
      fields={fields}
      transform={transform}
      onRowOpen={open}
    />
  )
}
