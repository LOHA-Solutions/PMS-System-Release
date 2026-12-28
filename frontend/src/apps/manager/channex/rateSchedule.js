import { parseIsoDate } from '../../../shared/lib/date.js'
import { decimalInput } from '../../../shared/lib/number.js'
import { addDays } from '../../pms/data/model.js'

export const scheduleWeekdays = [
  [1, 'Thứ Hai'],
  [2, 'Thứ Ba'],
  [3, 'Thứ Tư'],
  [4, 'Thứ Năm'],
  [5, 'Thứ Sáu'],
  [6, 'Thứ Bảy'],
  [7, 'Chủ nhật'],
]

export function rateScheduleRangeError(range, today) {
  const first = parseIsoDate(range.start),
    last = parseIsoDate(range.end)
  if (!Number.isFinite(first) || !Number.isFinite(last) || first >= last)
    return 'Chọn khoảng ngày hợp lệ; ngày kết thúc không nằm trong khoảng áp dụng.'
  if (range.start < today || range.end > addDays(today, 730))
    return 'Khoảng áp dụng phải nằm trong 730 ngày tới theo múi giờ khách sạn.'
  return ''
}

export function rateScheduleChanges(mode, daily, weekly, rows) {
  const prices =
    mode === 'daily'
      ? rows
          .filter((row) => Object.hasOwn(daily, row.date) && String(daily[row.date]).trim() !== '')
          .map((row) => ({ date: row.date, price: daily[row.date] }))
      : scheduleWeekdays
          .filter(([day]) => String(weekly[day] ?? '').trim() !== '')
          .map(([day]) => ({ weekday: day, price: weekly[day] }))
  if (!prices.length) throw new Error('Nhập ít nhất một giá cần áp dụng.')
  const normalized = prices.map((row) => ({
    ...row,
    price: decimalInput(row.price, { min: '0.0001' }),
  }))
  const targets = rows.flatMap((row) => {
    const weekday = ((new Date(`${row.date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
    const change = normalized.find((entry) =>
      mode === 'daily' ? entry.date === row.date : entry.weekday === weekday,
    )
    return change ? [{ ...row, nextPrice: change.price }] : []
  })
  if (!targets.length) throw new Error('Không có ngày nào khớp các thứ đã chọn.')
  return { prices: normalized, targets }
}
