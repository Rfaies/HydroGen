export const WATER_LEVEL_STATES = Object.freeze(['normal', 'low', 'unknown'])

export function normalizeWaterLevel(value) {
  return WATER_LEVEL_STATES.includes(value) ? value : 'unknown'
}

export function waterLevelLabel(value) {
  const state = normalizeWaterLevel(value)
  return state[0].toUpperCase() + state.slice(1)
}

// Numeric positions are only internal plot coordinates for discrete categories.
export function waterLevelPosition(value) {
  return { unknown: 0, low: 1, normal: 2 }[normalizeWaterLevel(value)]
}

export function waterLevelTick(position) {
  return ['Unknown', 'Low', 'Normal'][position] || ''
}

export function buildWaterLevelHistory(readings) {
  return readings.filter(reading => Number.isFinite(reading.timestamp)).map(reading => {
    const state = normalizeWaterLevel(reading.waterLevel)
    return { timestamp: reading.timestamp, waterLevel: state, position: waterLevelPosition(state),
      dataSource: reading.dataSource === 'simulation' ? 'simulation' : 'real',
      simulationSessionId: reading.simulationSessionId || null }
  }).sort((a, b) => a.timestamp - b.timestamp)
}

export function countWaterLevelSamples(samples) {
  const counts = { normal: 0, low: 0, unknown: 0 }
  for (const sample of samples) counts[normalizeWaterLevel(sample.waterLevel)] += 1
  return counts
}

// Null/missing timestamps are not the Unix epoch. Keep invalid samples out of plots.
export function readingTimestamp(value) {
  if (value == null || value === '') return NaN
  return new Date(value).getTime()
}
export function waterLevelTimeDomain(samples) {
  if (!samples.length) return [0, 1]
  const first = samples[0].timestamp, last = samples[samples.length - 1].timestamp
  return first === last ? [first - 1000, last + 1000] : [first, last]
}
