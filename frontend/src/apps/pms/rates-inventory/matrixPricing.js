import { decimalInput } from '../../../shared/lib/number.js'
import { addDays } from '../data/model.js'

export const matrixWeekdays = [
  [1, 'Thứ Hai'],
  [2, 'Thứ Ba'],
  [3, 'Thứ Tư'],
  [4, 'Thứ Năm'],
  [5, 'Thứ Sáu'],
  [6, 'Thứ Bảy'],
  [7, 'Chủ nhật'],
]

export const matrixWeekday = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1

// Only selected, visible cells may be changed. Blank inputs preserve the current rate.
export function matrixPriceTargets({ types, days, selected, mode, values }) {
  if (!['daily', 'weekly'].includes(mode)) throw new Error('Chọn cách thiết lập giá hợp lệ.')
  const targets = []
  for (const type of types) {
    if (type.active === false) continue
    let current = null
    for (const date of days) {
      const key = `${type.id}:${mode === 'daily' ? date : matrixWeekday(date)}`
      const value = String(values[key] ?? '').trim()
      if (!selected.has(`${type.id}:${date}`) || !value) {
        current = null
        continue
      }
      const price = decimalInput(value, { min: '0.0001' })
      if (current?.end === date && current.price === price) current.end = addDays(date, 1)
      else {
        current = { roomTypeId: type.id, start: date, end: addDays(date, 1), price }
        targets.push(current)
      }
    }
  }
  if (!targets.length) throw new Error('Nhập ít nhất một giá cho các ô đã chọn.')
  return targets
}
