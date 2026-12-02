export const ALERT_LABELS = Object.freeze({ temperature: 'Temperature', pH: 'pH', tds: 'TDS', waterLevel: 'Water Level' })
const units = { temperature: ' °C', pH: '', tds: ' ppm' }
const directions = { below_minimum: 'Below minimum', above_maximum: 'Above maximum', low_water: 'Below float switch threshold' }
const reasons = { within_range: 'Reading returned within range', limits_changed: 'Monitoring limits changed', monitoring_disabled: 'Monitoring disabled', violation_changed: 'Violation direction changed', water_level_normal: 'Water level returned to normal' }
const numeric = (value, unit = '') => Number.isFinite(value) ? String(value) + unit : '—'
export function stamp(value) {
  if (value == null || value === '') return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—'
}
export function describeAlert(alert) {
  const water = alert.parameter === 'waterLevel'
  const unit = units[alert.parameter] || ''
  const source = alert.dataSource === 'simulation' ? 'Simulation' : 'Device reading'
  const range = alert.thresholdSnapshot
  const observed = alert.observedValue ?? alert.value
  const min = range?.min, max = range?.max ?? (range ? undefined : alert.threshold)
  return {
    label: ALERT_LABELS[alert.parameter] || alert.parameter || 'Unknown parameter',
    water, source,
    session: source === 'Simulation' && alert.simulationSessionId ? String(alert.simulationSessionId) : null,
    observedLabel: water ? 'Last confirmed violation' : 'Observed',
    observed: water ? (alert.observedState === 'low' ? 'Low' : 'Unknown') : numeric(observed, unit),
    thresholdLabel: water ? 'Detection method' : 'Configured range',
    threshold: water ? 'Float switch' : Number.isFinite(min) || Number.isFinite(max) ? numeric(min) + ' – ' + numeric(max) + unit : '—',
    direction: water ? (alert.violationDirection === 'low_water' ? directions.low_water : 'Unknown') : (['below_minimum','above_maximum'].includes(alert.violationDirection) ? directions[alert.violationDirection] : 'Unknown'),
    reason: alert.status === 'resolved' ? reasons[alert.resolutionReason] || 'Resolution reason unavailable' : null,
    triggered: stamp(alert.triggeredAt), lastObserved: stamp(alert.lastObservedAt), resolved: alert.status === 'resolved' ? stamp(alert.resolvedAt) : null
  }
}
export const ALERT_PAGE_SIZE = 20
export function alertParams({ status, source, waterBodyId, parameter, page }) {
  return { ...(status ? {status} : {}), dataSource: source, ...(waterBodyId ? {waterBodyId} : {}), ...(parameter ? {parameter} : {}), page, limit: ALERT_PAGE_SIZE }
}
export function alertPageInfo(data, page) {
  const total = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : 0
  const pages = Math.ceil(total / ALERT_PAGE_SIZE)
  return { total, pages, page, previous: page > 1, next: page < pages, outOfRange: page > Math.max(1,pages) }
}

export function updateAlertFilter(filters, field, value) {
  return { ...filters, [field]: value, page: 1 }
}
export function alertRequestKey(filters, revision) { return JSON.stringify([filters, revision]) }
export function currentAlertResult(result, key) { return result?.key === key ? result : null }
