import { decimalInput } from '../../../../shared/lib/number.js'

// The API sends four decimals; people read and type 15, not 15.0000.
export const plainNumber = (value) =>
  String(value ?? '')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')

export function catalogNumericInput(key, value) {
  if (key === 'capacity') return Number(decimalInput(value, { precision: 0, min: '1', max: '50' }))
  return decimalInput(value, { max: ['commission', 'tax'].includes(key) ? '100' : undefined })
}
