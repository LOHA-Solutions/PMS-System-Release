import { decimalInput } from '../../../../shared/lib/number.js'

export function catalogNumericInput(key, value) {
  if (key === 'adults' || key === 'children')
    return Number(decimalInput(value, { precision: 0, min: key === 'adults' ? '1' : '0', max: key === 'adults' ? '50' : '49' }))
  if (key === 'capacity') return Number(decimalInput(value, { precision: 0, min: '1', max: '50' }))
  return decimalInput(value, { max: ['commission', 'tax'].includes(key) ? '100' : undefined })
}
