const test = require('node:test')
const assert = require('node:assert/strict')
const SimulationSession = require('../models/SimulationSession')
const Reading = require('../models/Reading')
const Alert = require('../models/Alert')
const AlertEvaluationState = require('../models/AlertEvaluationState')
const { deleteSimulation, startSimulation } = require('../services/simulationService')
const { generateSample } = require('../services/simulationService')
const { validateTelemetry } = require('../services/telemetryIngestion')
const { createSimulation } = require('../controllers/simulationController')

const configuredBody = {
  monitoringLimits: {
    temperature: { enabled: true, min: 10, max: 30 },
    pH: { enabled: true, min: 6, max: 8 },
    tds: { enabled: true, min: 200, max: 500 }
  }
}
const seeds = { temperature: 20, pH: 7, tds: 350 }

test('simulation readings vary deterministically from the session baseline', () => {
  const session = { _id: 'session-alpha', scenario: 'normal', sampleCount: 8, seedValues: seeds }
  const samples = Array.from({ length: 5 }, (_, index) => generateSample(session, configuredBody, index))
  assert.ok(samples.every((sample) => !('ammonia' in sample)))
  for (const field of Object.keys(seeds)) {
    assert.equal(new Set(samples.map((sample) => sample[field])).size, samples.length, `${field} should vary every sample`)
    for (const sample of samples) assert.ok(sample[field] >= configuredBody.monitoringLimits[field].min && sample[field] <= configuredBody.monitoringLimits[field].max)
  }
  assert.deepEqual(samples, Array.from({ length: 5 }, (_, index) => generateSample(session, configuredBody, index)))
})

test('above, below, recovery and invalid scenarios have distinct validated patterns', () => {
  const makeSession = (scenario) => ({ _id: 'session-scenarios', scenario, sampleCount: 4, seedValues: seeds })
  const above = generateSample(makeSession('above'), configuredBody, 1)
  const below = generateSample(makeSession('below'), configuredBody, 1)
  const recoveryViolation = generateSample(makeSession('recovery'), configuredBody, 0)
  const recovered = generateSample(makeSession('recovery'), configuredBody, 2)
  const invalid = generateSample(makeSession('invalid'), configuredBody, 1)

  for (const field of Object.keys(seeds)) {
    assert.ok(above[field] > configuredBody.monitoringLimits[field].max)
    assert.ok(below[field] < configuredBody.monitoringLimits[field].min)
    assert.notEqual(above[field], generateSample(makeSession('above'), configuredBody, 2)[field])
    assert.ok(recovered[field] >= configuredBody.monitoringLimits[field].min && recovered[field] <= configuredBody.monitoringLimits[field].max)
  }
  assert.ok(recoveryViolation.pH < configuredBody.monitoringLimits.pH.min)
  assert.equal(validateTelemetry(recoveryViolation).errors.length, 0)
  assert.ok(validateTelemetry(invalid).errors.some((error) => error.field === 'pH'))
})

test('invalid simulation samples are rejected by shared ingestion without storage', async (t) => {
  const { ingestTelemetry } = require('../services/telemetryIngestion')
  const createReading = t.mock.method(Reading, 'create', async (reading) => reading)
  const invalidBody = generateSample({ _id: 'invalid-session', scenario: 'invalid', sampleCount: 3, seedValues: seeds }, configuredBody, 0)
  const result = await ingestTelemetry({
    body: invalidBody,
    device: { deviceId: 'glob-1' },
    dataSource: 'simulation',
    simulationSessionId: 'dddddddddddddddddddddddd',
    userId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
    waterBody: { ...configuredBody, _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }
  })
  assert.equal(result.ok, false)
  assert.ok(result.validationErrors.some((error) => error.field === 'pH'))
  assert.equal(createReading.mock.callCount(), 0)
})

test('unconfigured parameters fluctuate around seeds and session IDs produce independent sequences', () => {
  const body = { monitoringLimits: { pH: { enabled: true, min: 6, max: 8 } } }
  const first = { _id: 'session-alpha', scenario: 'normal', sampleCount: 5, seedValues: seeds }
  const second = { _id: 'session-beta', scenario: 'normal', sampleCount: 5, seedValues: seeds }
  const samples = Array.from({ length: 5 }, (_, index) => generateSample(first, body, index))
  for (const field of ['temperature', 'tds']) {
    assert.equal(new Set(samples.map((sample) => sample[field])).size, 5)
    assert.ok(samples.every((sample) => Number.isFinite(sample[field])))
  }
  assert.notDeepEqual(generateSample(first, body, 0), generateSample(second, body, 0))
})

test('simulation creation is disabled in production unless explicitly enabled', async () => {
  const original = process.env.NODE_ENV
  const enabled = process.env.HYDROGEN_ENABLE_SIMULATION
  process.env.NODE_ENV = 'production'
  delete process.env.HYDROGEN_ENABLE_SIMULATION
  try {
    const result = await startSimulation({})
    assert.equal(result.status, 404)
  } finally {
    if (original === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = original
    if (enabled === undefined) delete process.env.HYDROGEN_ENABLE_SIMULATION
    else process.env.HYDROGEN_ENABLE_SIMULATION = enabled
  }
})

test('simulation seed validation rejects negative TDS and unsupported salinity seeds', async () => {
  const responseRecorder = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  })
  const base = {
    waterBodyId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    scenario: 'normal',
    intervalMs: 5000,
    sampleCount: 12
  }

  const negative = responseRecorder()
  await createSimulation({
    body: { ...base, seedValues: { temperature: 20, pH: 7, tds: -1 } },
    userId: 'bbbbbbbbbbbbbbbbbbbbbbbb'
  }, negative)
  assert.equal(negative.statusCode, 400)

  const salinity = responseRecorder()
  await createSimulation({
    body: { ...base, seedValues: { temperature: 20, pH: 7, salinity: 350 } },
    userId: 'bbbbbbbbbbbbbbbbbbbbbbbb'
  }, salinity)
  assert.equal(salinity.statusCode, 400)
})

test('simulation deletion scopes cleanup to that owner and simulation session', async (t) => {
  const session = {
    _id: 'cccccccccccccccccccccccc', userId: 'bbbbbbbbbbbbbbbbbbbbbbbb', status: 'running',
    async save() { return this }
  }
  const latest = { ...session, status: 'stopping', async save() { return this } }
  t.mock.method(SimulationSession, 'findOne', async () => latest)
  const readingDelete = t.mock.method(Reading, 'deleteMany', async () => ({ deletedCount: 2 }))
  const alertDelete = t.mock.method(Alert, 'deleteMany', async () => ({ deletedCount: 1 }))
  const stateDelete = t.mock.method(AlertEvaluationState, 'deleteMany', async () => ({ deletedCount: 4 }))
  const sessionDelete = t.mock.method(SimulationSession, 'deleteOne', async () => ({ deletedCount: 1 }))

  await deleteSimulation(session)
  const expected = { userId: session.userId, simulationSessionId: session._id, dataSource: 'simulation' }
  assert.deepEqual(readingDelete.mock.calls[0].arguments[0], expected)
  assert.deepEqual(alertDelete.mock.calls[0].arguments[0], expected)
  assert.deepEqual(stateDelete.mock.calls[0].arguments[0], { userId: session.userId, simulationSessionId: session._id })
  assert.deepEqual(sessionDelete.mock.calls[0].arguments[0], { _id: session._id, userId: session.userId })
})

test('water level modes generate deterministic categorical sequences independent of numeric scenarios', () => {
  const patterns = {
    normal: ['normal', 'normal', 'normal', 'normal', 'normal'],
    low: ['low', 'low', 'low', 'low', 'low'],
    unknown: ['unknown', 'unknown', 'unknown', 'unknown', 'unknown'],
    recovery: ['low', 'low', 'low', 'normal', 'normal'],
    intermittent: ['low', 'unknown', 'low', 'normal', 'normal']
  }
  const base = { _id: 'switch-simulation', scenario: 'above', sampleCount: 5, seedValues: seeds }
  for (const [waterLevelMode, expected] of Object.entries(patterns)) {
    const session = { ...base, waterLevelMode }
    const samples = expected.map((_, index) => generateSample(session, configuredBody, index))
    assert.deepEqual(samples.map(sample => sample.waterLevel), expected)
    for (const [index, sample] of samples.entries()) {
      assert.equal(validateTelemetry(sample).errors.length, 0)
      const legacy = generateSample(base, configuredBody, index)
      for (const field of Object.keys(seeds)) assert.equal(sample[field], legacy[field])
      assert.equal(legacy.waterLevel, 'unknown')
    }
  }
  const invalid = generateSample({ ...base, scenario: 'invalid', waterLevelMode: 'low' }, configuredBody, 0)
  assert.equal(invalid.waterLevel, 'low')
  assert.ok(validateTelemetry(invalid).errors.some(error => error.field === 'pH'))
})

test('water level recovery works with even and minimum sample counts', () => {
  for (const count of [2, 4, 6]) {
    const session = { scenario: 'normal', sampleCount: count, waterLevelMode: 'recovery', seedValues: seeds }
    const values = Array.from({ length: count }, (_, i) => generateSample(session, configuredBody, i).waterLevel)
    assert.deepEqual(values, [...Array(count / 2).fill('low'), ...Array(count / 2).fill('normal')])
  }
})

test('simulation request validates water level mode and forwards default and selected mode', async (t) => {
  const service = require('../services/simulationService')
  const start = t.mock.method(service, 'startSimulation', async (input) => ({ session: input }))
  const base = { waterBodyId: 'aaaaaaaaaaaaaaaaaaaaaaaa', scenario: 'normal' }
  const request = async (body) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(value) { this.body = value; return this } }
    await createSimulation({ body, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, res)
    return res
  }
  for (const waterLevelMode of [null, 1, true, [], {}, 'LOW', 'low ', 'invalid']) {
    assert.equal((await request({ ...base, waterLevelMode })).statusCode, 400)
  }
  assert.equal(start.mock.callCount(), 0)
  const legacy = await request(base)
  assert.equal(legacy.statusCode, 201)
  assert.equal(legacy.body.session.waterLevelMode, 'unknown')
  const selected = await request({ ...base, waterLevelMode: 'intermittent' })
  assert.equal(selected.statusCode, 201)
  assert.equal(selected.body.session.waterLevelMode, 'intermittent')
})

test('water level scenario sample minimums are checked before querying water bodies', async (t) => {
  const WaterBody = require('../models/WaterBody')
  const lookup = t.mock.method(WaterBody, 'findOne', async () => null)
  const base = { scenario: 'normal', intervalMs: 1000, seedValues: seeds }
  for (const [waterLevelMode, sampleCount] of [['recovery', 1], ['intermittent', 3], ['unsupported', 5]]) {
    const result = await startSimulation({ ...base, waterLevelMode, sampleCount })
    assert.equal(result.status, 400)
  }
  assert.equal(lookup.mock.callCount(), 0)
})

test('simulation session schema defaults and validates the categorical mode', async () => {
  const base = { userId: 'bbbbbbbbbbbbbbbbbbbbbbbb', waterBodyId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    deviceId: 'glob-1', scenario: 'normal', intervalMs: 1000, sampleCount: 4 }
  const legacy = new SimulationSession(base)
  await legacy.validate()
  assert.equal(legacy.waterLevelMode, 'unknown')
  for (const waterLevelMode of ['normal', 'low', 'unknown', 'recovery', 'intermittent']) {
    await new SimulationSession({ ...base, waterLevelMode }).validate()
  }
  await assert.rejects(new SimulationSession({ ...base, waterLevelMode: 'unsupported' }).validate())
})
