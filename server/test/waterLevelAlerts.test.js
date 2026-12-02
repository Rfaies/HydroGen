const test = require('node:test')
const assert = require('node:assert/strict')
const Reading = require('../models/Reading')
const Alert = require('../models/Alert')
const State = require('../models/AlertEvaluationState')
const { ingestTelemetry } = require('../services/telemetryIngestion')

const owner = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const bodyId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const simA = 'cccccccccccccccccccccccc'
const simB = 'dddddddddddddddddddddddd'
const makeBody = () => ({ _id: bodyId, userId: owner, monitoringLimits: {}, monitoringLimitsVersion: 1 })

function fixture(t) {
  const states = new Map()
  const alerts = new Map()
  const key = (o) => [o.userId, o.waterBodyId, o.parameter, o.dataSource, o.simulationSessionId || ''].map(String).join(':')
  const scope = (o, q) => key(o) === key(q)
  t.mock.method(Reading, 'create', async (o) => o)
  t.mock.method(State, 'findOne', async (q) => states.get(key(q)) || null)
  t.mock.method(State, 'updateOne', async (q, u) => {
    const s = [...states.values()].find((o) => String(o._id) === String(q._id))
    if (!s || s.lastEvaluatedAt?.getTime() !== q.lastEvaluatedAt?.getTime()) return { modifiedCount: 0 }
    s.lastEvaluatedAt = u.$set.lastEvaluatedAt
    return { modifiedCount: 1 }
  })
  t.mock.method(State.prototype, 'save', async function () { states.set(key(this), this); return this })
  t.mock.method(Alert, 'findById', async (id) => alerts.get(String(id)) || null)
  t.mock.method(Alert, 'findOne', async (q) => [...alerts.values()].find((o) =>
    scope(o, q) && o.status === q.status && (!q.violationDirection || o.violationDirection === q.violationDirection)) || null)
  t.mock.method(Alert, 'updateOne', async (q, u) => {
    const a = alerts.get(String(q._id))
    if (!a || (q.parameter && !scope(a, q)) || (q.status && a.status !== q.status)) return { modifiedCount: 0 }
    Object.assign(a, u.$set)
    return { modifiedCount: 1 }
  })
  t.mock.method(Alert.prototype, 'save', async function () {
    await this.validate()
    assert.ok(![...alerts.values()].some((a) => String(a._id) !== String(this._id) &&
      key(a) === key(this) && a.violationDirection === this.violationDirection && a.status === 'active'))
    alerts.set(String(this._id), this)
    return this
  })
  const body = makeBody()
  async function send(waterLevel, options = {}) {
    const result = await ingestTelemetry({
      body: { temperature: 20, pH: 7, tds: 350, waterLevel, ...options.sensors },
      device: { deviceId: 'glob-1' },
      waterBody: options.waterBody || body,
      dataSource: options.dataSource || 'real',
      simulationSessionId: options.session || null
    })
    assert.equal(result.ok, true)
    return result.reading
  }
  return { states, alerts, body, send, waterAlerts: () => [...alerts.values()].filter(a => a.parameter === 'waterLevel') }
}

test('water level lifecycle, unknown observations, recovery and config independence', async (t) => {
  const f = fixture(t)
  await f.send('normal')
  await f.send('unknown')
  assert.equal(f.waterAlerts().length, 0)
  await f.send('low')
  const first = f.waterAlerts()[0]
  assert.equal(first.observedState, 'low')
  assert.equal(first.status, 'active')
  assert.equal(first.violationDirection, 'low_water')
  assert.equal(first.observedValue, undefined)
  const last = first.lastObservedAt.getTime()
  f.body.monitoringLimitsVersion = 2
  await f.send('unknown')
  assert.equal(first.status, 'active')
  assert.equal(first.lastObservedAt.getTime(), last)
  await f.send('low')
  assert.equal(f.waterAlerts().length, 1)
  assert.equal(first.status, 'active')
  await f.send('normal')
  assert.equal(first.status, 'resolved')
  assert.equal(first.resolutionReason, 'water_level_normal')
  assert.ok(first.resolvedAt)
  await f.send('low')
  assert.equal(f.waterAlerts().length, 2)
  assert.equal(f.waterAlerts()[1].status, 'active')
})

test('water level evaluation reserves unknown timestamps and ignores older observations', async (t) => {
  const f = fixture(t)
  await f.send('low')
  const first = f.waterAlerts()[0]
  const state = [...f.states.values()].find(s => s.parameter === 'waterLevel')
  await f.send('unknown')
  assert.ok(state.lastEvaluatedAt >= first.lastObservedAt)
  state.lastEvaluatedAt = new Date(Date.now() + 60000)
  await f.send('normal')
  assert.equal(first.status, 'active')
  await f.send('low')
  assert.equal(f.waterAlerts().length, 1)
})

test('water level alerts isolate real, simulation sessions, bodies and owners', async (t) => {
  const f = fixture(t)
  const a = { dataSource: 'simulation', session: simA }
  const b = { dataSource: 'simulation', session: simB }
  const other = { waterBody: { ...makeBody(), _id: 'eeeeeeeeeeeeeeeeeeeeeeee', userId: 'ffffffffffffffffffffffff' } }
  await f.send('low')
  await f.send('low', a)
  await f.send('low', b)
  await f.send('low', other)
  assert.equal(f.waterAlerts().length, 4)
  await f.send('normal', a)
  assert.equal(f.waterAlerts().filter(x => x.status === 'active').length, 3)
  assert.equal(f.waterAlerts().find(x => String(x.simulationSessionId) === simA).status, 'resolved')
  await f.send('normal')
  assert.equal(f.waterAlerts().find(x => String(x.simulationSessionId) === simB).status, 'active')
  assert.equal(f.waterAlerts().find(x => String(x.waterBodyId) === other.waterBody._id).status, 'active')
})

test('categorical alert validation rejects numeric thresholds and preserves numeric requirements', async () => {
  const base = { userId: owner, waterBodyId: bodyId, deviceId: 'glob-1', triggeredAt: new Date(), lastObservedAt: new Date() }
  const categorical = { ...base, parameter: 'waterLevel', observedState: 'low', violationDirection: 'low_water' }
  await new Alert(categorical).validate()
  await assert.rejects(new Alert({ ...categorical, observedValue: 1 }).validate())
  await assert.rejects(new Alert({ ...categorical, thresholdSnapshot: { min: 0, max: 1 } }).validate())
  await assert.rejects(new Alert({ ...categorical, observedState: 'normal' }).validate())
  await assert.rejects(new Alert({ ...categorical, violationDirection: 'below_minimum' }).validate())
  const numeric = { ...base, parameter: 'pH', violationDirection: 'below_minimum' }
  await assert.rejects(new Alert(numeric).validate())
  await new Alert({ ...numeric, observedValue: 5, thresholdSnapshot: { min: 6, max: 8 } }).validate()
  await assert.rejects(new Alert({ ...numeric, observedValue: 5, thresholdSnapshot: { min: 6, max: 8 }, observedState: 'low' }).validate())
  await new State({ userId: owner, waterBodyId: bodyId, parameter: 'waterLevel', dataSource: 'real' }).validate()
  assert.ok(Alert.schema.indexes().some(([fields, opts]) => opts.unique && fields.parameter && fields.violationDirection && fields.simulationSessionId))
  assert.ok(State.schema.indexes().some(([fields, opts]) => opts.unique && fields.parameter && fields.simulationSessionId))
})

test('numeric and water level alerts coexist across configuration changes', async (t) => {
  const f = fixture(t)
  f.body.monitoringLimits = { pH: { enabled: true, min: 6, max: 8 } }
  await f.send('low', { sensors: { pH: 5 } })
  assert.equal(f.alerts.size, 2)
  f.body.monitoringLimitsVersion++
  f.body.monitoringLimits = {}
  await f.send('unknown')
  assert.equal(f.waterAlerts()[0].status, 'active')
  assert.equal([...f.alerts.values()].find(x => x.parameter === 'pH').status, 'resolved')
})
