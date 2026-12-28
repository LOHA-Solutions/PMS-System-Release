import { tr as labelUi } from '../../../shared/i18n/useI18n.js'

const stages = {
  close_inventory: 'Đóng tồn phòng để cập nhật',
  rates: 'Giá và hạn chế bán',
  open_inventory: 'Phòng trống mở bán',
}

export default function ProviderTasks({ tasks = [] }) {
  if (!tasks.length) return null
  return (
    <div aria-label={labelUi('Mã tác vụ Channex')}>
      <strong>{labelUi('Mã tác vụ Channex đã tiếp nhận')}</strong>
      <ul>
        {tasks.map((item) => (
          <li key={`${item.attempt}:${item.stage}:${item.taskId}`}>
            {labelUi(stages[item.stage] || 'Phản hồi Channex')}:{' '}
            <code style={{ wordBreak: 'break-all' }}>{item.taskId}</code>
          </li>
        ))}
      </ul>
      <small>
        {labelUi(
          'Các mã này xác nhận Channex tiếp nhận từng bước; trạng thái giao nhận OTA được theo dõi riêng.',
        )}
      </small>
    </div>
  )
}
