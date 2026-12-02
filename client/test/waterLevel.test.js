import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeWaterLevel, waterLevelLabel, waterLevelPosition, waterLevelTick, buildWaterLevelHistory, countWaterLevelSamples, readingTimestamp, waterLevelTimeDomain } from '../src/utils/waterLevel.js'

test('water level labels distinguish all states and defensively handle legacy values', () => {
  for (const state of ['normal', 'low', 'unknown']) assert.equal(normalizeWaterLevel(state), state)
  for (const value of [undefined, null, 0, true, 'LOW', 'invalid', {}, []]) {
    assert.equal(normalizeWaterLevel(value), 'unknown')
    assert.equal(waterLevelLabel(value), 'Unknown')
  }
  assert.equal(waterLevelLabel('normal'), 'Normal')
  assert.equal(waterLevelLabel('low'), 'Low')
})

test('water level plot coordinates have categorical labels only', () => {
  for (const state of ['normal', 'low', 'unknown']) {
    assert.equal(waterLevelTick(waterLevelPosition(state)), waterLevelLabel(state))
  }
  assert.equal(waterLevelTick(1.5), '')
})

test('history sorts observed samples, preserves source metadata and excludes invalid times', () => {
  const input = [
    { timestamp: 30, waterLevel: 'low', dataSource: 'simulation', simulationSessionId: 'session-a' },
    { timestamp: 10, waterLevel: 'normal', dataSource: 'real' },
    { timestamp: 20 },
    { timestamp: NaN, waterLevel: 'low' }
  ]
  const samples = buildWaterLevelHistory(input)
  assert.deepEqual(samples.map(s => [s.timestamp, s.waterLevel]), [[10, 'normal'], [20, 'unknown'], [30, 'low']])
  assert.equal(samples[2].dataSource, 'simulation')
  assert.equal(samples[2].simulationSessionId, 'session-a')
  assert.equal(input[0].timestamp, 30)
  assert.deepEqual(countWaterLevelSamples(samples), { normal: 1, low: 1, unknown: 1 })
})

test('empty and legacy-only history do not manufacture a normal state', () => {
  assert.deepEqual(buildWaterLevelHistory([]), [])
  assert.deepEqual(countWaterLevelSamples([]), { normal: 0, low: 0, unknown: 0 })
  assert.deepEqual(countWaterLevelSamples(buildWaterLevelHistory([{ timestamp: 1 }, { timestamp: 2, waterLevel: null }])), { normal: 0, low: 0, unknown: 2 })
})

test('missing or invalid reading timestamps never manufacture a 1970 observation', () => {
  for (const value of [null,undefined,'','invalid']) assert.ok(Number.isNaN(readingTimestamp(value)))
  assert.equal(readingTimestamp('1970-01-01T00:00:00Z'),0)
  assert.equal(readingTimestamp(0),0)
})
test('coincident categorical observations get a non-degenerate time domain', () => {
  assert.deepEqual(waterLevelTimeDomain([]),[0,1])
  assert.deepEqual(waterLevelTimeDomain([{timestamp:5000}]),[4000,6000])
  assert.deepEqual(waterLevelTimeDomain([{timestamp:5000},{timestamp:5000}]),[4000,6000])
  assert.deepEqual(waterLevelTimeDomain([{timestamp:5000},{timestamp:6000}]),[5000,6000])
})
