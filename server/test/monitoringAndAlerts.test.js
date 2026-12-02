const test = require('node:test')
const assert = require('node:assert/strict')
const WaterBody = require('../models/WaterBody')
const Alert = require('../models/Alert')
const { validateMonitoringLimits } = require('../services/monitoringLimits')
const { getAlerts } = require('../controllers/alertController')

test('monitoring limits require finite complete ranges and enforce telemetry domains', () => {
  const good = validateMonitoringLimits({ temperature: { enabled: true, min: -20, max: 80 }, pH: { enabled: true, min: 2, max: 12 } })
  assert.deepEqual(good.errors, [])
  assert.equal(good.value.temperature.min, -20)

  for (const input of [
    { pH: { enabled: true, min: 0, max: 15 } },
    { tds: { enabled: true, min: -1, max: 2 } },
    { tds: { enabled: true, min: 0 } },
    { temperature: { enabled: true, min: 4, max: 4 } },
    { tds: { enabled: true, min: 0, max: Infinity } },
    { ammonia: { enabled: true, min: 0, max: 2 } },
    { salinity: { enabled: true, min: 200, max: 500 } }
  ]) assert.ok(validateMonitoringLimits(input).errors.length > 0)
})

test('alerts retrieval limits results to authenticated user water bodies and returns source metadata', async (t) => {
  const ownBodyId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  let alertFilter
  t.mock.method(WaterBody, 'find', () => ({ select: async () => [{ _id: ownBodyId }] }))
  t.mock.method(Alert, 'find', (filter) => {
    alertFilter = filter
    return {
      populate() { return this }, sort() { return this }, skip() { return this }, limit() { return this },
      lean: async () => [{ _id: 'alert-1', waterBodyId: { _id: ownBodyId, name: 'Pond' }, parameter: 'pH', value: 8, threshold: 7, createdAt: new Date('2026-01-01T00:00:00Z') }]
    }
  })
  t.mock.method(Alert, 'countDocuments', async () => 1)
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
  await getAlerts({ userId: 'user-private', query: {} }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(alertFilter.waterBodyId, { $in: [ownBodyId] })
  assert.equal(alertFilter.$or[0].userId, 'user-private')
  assert.deepEqual(alertFilter.$and, [
  {
    $or: [
      { dataSource: 'real' },
      { dataSource: { $exists: false } }
    ]
  }
])
  assert.deepEqual(alertFilter.parameter, { $in: ['temperature', 'pH', 'tds', 'waterLevel'] })
  assert.equal(response.body.alerts[0].observedValue, 8)
  assert.equal(response.body.alerts[0].dataSource, 'real')
  assert.equal(response.body.alerts[0].waterBodyId.name, 'Pond')
})

test('water level alert retrieval preserves categorical fields and source filter', async (t) => {
  const ownBodyId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  const userId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
  let filter
  t.mock.method(WaterBody, 'find', () => ({ select: async () => [{ _id: ownBodyId }] }))
  t.mock.method(Alert, 'find', (query) => {
    filter = query
    return {
      populate() { return this }, sort() { return this }, skip() { return this }, limit() { return this },
      lean: async () => [{ parameter: 'waterLevel', observedState: 'low', violationDirection: 'low_water',
        status: 'active', dataSource: 'simulation', simulationSessionId: 'cccccccccccccccccccccccc' }]
    }
  })
  t.mock.method(Alert, 'countDocuments', async () => 1)
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
  await getAlerts({ userId, query: { parameter: 'waterLevel', dataSource: 'simulation', status: 'active' } }, response)
  assert.equal(response.statusCode, 200)
  assert.equal(filter.parameter, 'waterLevel')
  assert.equal(filter.dataSource, 'simulation')
  assert.equal(filter.status, 'active')
  assert.deepEqual(filter.waterBodyId, { $in: [ownBodyId] })
  const alert = response.body.alerts[0]
  assert.equal(alert.observedState, 'low')
  assert.equal(alert.violationDirection, 'low_water')
  assert.equal('observedValue' in alert, false)
  assert.equal('thresholdSnapshot' in alert, false)
})

test('alert pagination uses deterministic ordering and exact offset with filters', async (t) => {
  const owner = 'bbbbbbbbbbbbbbbbbbbbbbbb', body = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  const seen = {}
  t.mock.method(WaterBody, 'find', () => ({select: async () => [{_id: body}]}))
  t.mock.method(Alert, 'find', filter => {
    seen.filter = filter
    return { populate(){return this}, sort(value){seen.sort=value;return this}, skip(value){seen.skip=value;return this}, limit(value){seen.limit=value;return this}, lean:async()=>[] }
  })
  t.mock.method(Alert, 'countDocuments', async () => 21)
  const res = { statusCode:200, status(code){this.statusCode=code;return this}, json(value){this.body=value;return this} }
  await getAlerts({userId:owner,query:{page:'2',limit:'20',parameter:'waterLevel',dataSource:'simulation',waterBodyId:body,status:'resolved'}},res)
  assert.equal(res.statusCode,200)
  assert.equal(seen.skip,20); assert.equal(seen.limit,20)
  assert.deepEqual(seen.sort,{triggeredAt:-1,createdAt:-1,_id:-1})
  assert.equal(seen.filter.waterBodyId,body); assert.equal(seen.filter.parameter,'waterLevel')
  assert.equal(seen.filter.dataSource,'simulation'); assert.equal(seen.filter.status,'resolved')
  assert.equal(res.body.total,21); assert.equal(res.body.totalPages,2)
})
test('alert retrieval rejects unsafe pagination offset before database access', async (t) => {
  t.mock.method(WaterBody, 'find', () => { throw new Error('must not query') })
  const res = {statusCode:200,status(code){this.statusCode=code;return this},json(value){this.body=value;return this}}
  await getAlerts({userId:'bbbbbbbbbbbbbbbbbbbbbbbb',query:{page:String(Number.MAX_SAFE_INTEGER),limit:'100'}},res)
  assert.equal(res.statusCode,400)
  assert.equal(res.body.message,'page is too large')
})
