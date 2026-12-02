// Explicit live integration probe: node scripts/checkSimulationWorker.js
// Never writes to the application database or drops a database.
require('dotenv').config()
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const mongoose = require('mongoose')
const Reading = require('../models/Reading')
const Alert = require('../models/Alert')
const State = require('../models/AlertEvaluationState')
const Session = require('../models/SimulationSession')
const WaterBody = require('../models/WaterBody')
const Device = require('../models/Device')
const { startSimulation, stopSimulation, deleteSimulation } = require('../services/simulationService')
const { ingestTelemetry } = require('../services/telemetryIngestion')
const { getReadings } = require('../controllers/readingController')
const { getAlerts } = require('../controllers/alertController')

const uri = process.env.MONGODB_URI
const dbName = 'hydrogen_it_' + randomBytes(8).toString('hex')
const id = () => new mongoose.Types.ObjectId()
const models = [Reading, Alert, State, Session, WaterBody, Device]
const started = []
const pass = message => console.log('PASS: ' + message)
const sensor = { temperature: 24, pH: 7, tds: 350 }

async function callController(fn, userId, query) {
  let status = 200, payload
  const res = { status(code) { status = code; return this }, json(value) { payload = value; return this } }
  await fn({ userId: String(userId), query }, res)
  return { status, payload }
}
async function fixture(owner, label) {
  const body = await WaterBody.create({ userId: owner, name: 'Integration ' + label, waterType: 'Pond' })
  const device = await Device.create({ waterBodyId: body._id, deviceId: 'integration-' + body._id })
  return { body, device }
}
async function real(f, waterLevel) {
  const result = await ingestTelemetry({ body: { ...sensor, waterLevel }, device: f.device, waterBody: f.body })
  assert.equal(result.ok, true)
  return result.reading
}
async function start(f, mode, count, scenario = 'normal') {
  const result = await startSimulation({ userId: f.body.userId, waterBodyId: f.body._id,
    scenario, waterLevelMode: mode, intervalMs: 1000, sampleCount: count, seedValues: sensor })
  assert.ok(result.session, result.message || 'Session not created')
  started.push(result.session._id)
  return result.session
}
async function completed(session, count, accepted = count) {
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    const current = await Session.findById(session._id).lean()
    assert.ok(current)
    if (current.status === 'completed') {
      assert.equal(current.samplesAttempted, count)
      assert.equal(current.samplesGenerated, accepted)
      assert.equal(current.lastError, null)
      assert.ok(current.stoppedAt)
      return current
    }
    assert.equal(current.status, 'running', current.lastError || 'Unexpected session status')
    await delay(300)
  }
  throw new Error('Simulation worker timed out')
}
function scoped(session) {
  return { userId: session.userId, simulationSessionId: session._id, dataSource: 'simulation' }
}
async function verifySession(session, sequence, status) {
  const filter = scoped(session)
  const rows = await Reading.find(filter).sort({ recordedAt: 1, _id: 1 }).lean()
  assert.deepEqual(rows.map(x => x.waterLevel), sequence)
  assert.ok(rows.every(x => String(x.waterBodyId) === String(session.waterBodyId)))
  const alerts = await Alert.find(filter).lean()
  assert.equal(alerts.length, 1)
  const alert = alerts[0]
  assert.equal(alert.parameter, 'waterLevel')
  assert.equal(alert.observedState, 'low')
  assert.equal(alert.violationDirection, 'low_water')
  assert.equal(alert.status, status)
  assert.equal(alert.observedValue, undefined)
  if (status === 'resolved') assert.equal(alert.resolutionReason, 'water_level_normal')
  const states = await State.find(filter).lean()
  assert.equal(states.length, 4)
  const water = states.find(x => x.parameter === 'waterLevel')
  assert.ok(water)
  assert.equal(String(water.activeAlertId), status === 'active' ? String(alert._id) : 'null')
}

async function run() {
  assert.ok(uri, 'MONGODB_URI missing; run from server directory')
  assert.notEqual(process.env.NODE_ENV, 'production', 'Do not run in production mode')
  const client = new mongoose.mongo.MongoClient(uri)
  try {
    await client.connect()
    assert.equal((await client.db(dbName).listCollections({}, { nameOnly: true }).toArray()).length, 0)
  } finally { await client.close() }
  await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false })
  assert.equal(mongoose.connection.name, dbName)
  console.log('Isolated database: ' + dbName)
  for (const model of models) {
    await model.createCollection()
    await model.createIndexes()
  }
  const owner = id(), otherOwner = id()
  const a = await fixture(owner, 'A'), b = await fixture(otherOwner, 'B')
  await real(a, 'low')
  await real(a, 'normal')
  await real(a, 'unknown')
  await real(a, 'low')
  await real(b, 'low')
  // Bypass the schema deliberately for historical fixtures, isolated DB only.
  const legacy = await Reading.collection.insertOne({ ...sensor, deviceId: a.device.deviceId,
    waterBodyId: a.body._id, recordedAt: new Date('2020-01-01T00:00:00Z') })
  const invalid = await Reading.collection.insertOne({ ...sensor, deviceId: a.device.deviceId,
    waterBodyId: a.body._id, recordedAt: new Date('2020-01-02T00:00:00Z'), dataSource: 'real', waterLevel: 'invalid' })
  const first = await start(a, 'intermittent', 4)
  const second = await start(a, 'low', 3)
  const third = await start(b, 'recovery', 4)
  await Promise.all([completed(first, 4), completed(second, 3), completed(third, 4)])
  const invalidSession = await start(a, 'low', 2, 'invalid')
  await completed(invalidSession, 2, 0)
  for (const model of [Reading, Alert, State]) assert.equal(await model.countDocuments({ simulationSessionId: invalidSession._id }), 0)
  await deleteSimulation(await Session.findById(invalidSession._id))
  assert.equal(await Session.countDocuments({ _id: invalidSession._id }), 0)
  pass('Actual invalid worker: two rejected samples, completed, no generated records')
  await verifySession(first, ['low','unknown','low','normal'], 'resolved')
  pass('Actual intermittent worker: four samples, one resolved alert')
  await verifySession(second, ['low','low','low'], 'active')
  pass('Actual low worker: three samples, one active alert')
  await verifySession(third, ['low','low','normal','normal'], 'resolved')
  pass('Actual recovery worker on second owner: four samples, one resolved alert')

  const read = async (f, source, caller = f.body.userId) => callController(getReadings, caller,
    { waterBodyId: String(f.body._id), dataSource: source, limit: '100' })
  const alerts = async (f, source, caller = f.body.userId) => callController(getAlerts, caller,
    { waterBodyId: String(f.body._id), dataSource: source, parameter: 'waterLevel', limit: '100' })
  const aReal = await read(a, 'real'), aSim = await read(a, 'simulation'), bSim = await read(b, 'simulation')
  for (const result of [aReal, aSim, bSim]) { assert.equal(result.status, 200); assert.equal(result.payload.success, true) }
  assert.equal(aReal.payload.total, 6)
  assert.equal(aSim.payload.total, 7)
  assert.equal(bSim.payload.total, 4)
  assert.ok(aReal.payload.readings.every(x => x.dataSource === 'real'))
  assert.ok(aSim.payload.readings.every(x => x.dataSource === 'simulation'))
  assert.deepEqual(new Set(aSim.payload.readings.map(x => String(x.simulationSessionId))), new Set([String(first._id), String(second._id)]))
  assert.deepEqual(new Set(aReal.payload.readings.map(x => x.waterLevel)), new Set(['normal','low','unknown']))
  for (const key of [legacy.insertedId, invalid.insertedId]) {
    const row = aReal.payload.readings.find(x => String(x._id) === String(key))
    assert.ok(row); assert.equal(row.waterLevel, 'unknown')
  }
  assert.equal((await read(a, 'real', otherOwner)).status, 404)
  assert.equal((await read(b, 'simulation', owner)).status, 404)
  pass('Live reading controller: categorical values, legacy normalization, source and ownership filters')

  const ar = await alerts(a, 'real'), as = await alerts(a, 'simulation'), bs = await alerts(b, 'simulation')
  for (const result of [ar, as, bs]) { assert.equal(result.status, 200); assert.equal(result.payload.success, true) }
  assert.equal(ar.payload.total, 2); assert.equal(as.payload.total, 2); assert.equal(bs.payload.total, 1)
  assert.equal(ar.payload.alerts.filter(x => x.status === 'active').length, 1)
  assert.equal(as.payload.alerts.filter(x => x.status === 'active').length, 1)
  assert.ok(as.payload.alerts.every(x => x.dataSource === 'simulation' && x.observedState === 'low' && x.observedValue === undefined))
  assert.equal((await alerts(a, 'simulation', otherOwner)).status, 404)
  assert.equal((await alerts(b, 'real', owner)).status, 404)
  pass('Live alert controller: real, simulation, session and owner isolation')

  // Delete only the completed intermittent session via actual application service.
  const doomed = await Session.findById(first._id)
  await deleteSimulation(doomed)
  assert.equal(await Session.countDocuments({ _id: first._id }), 0)
  for (const model of [Reading, Alert, State]) assert.equal(await model.countDocuments({ simulationSessionId: first._id }), 0)
  await verifySession(second, ['low','low','low'], 'active')
  await verifySession(third, ['low','low','normal','normal'], 'resolved')
  assert.equal((await read(a, 'real')).payload.total, 6)
  assert.equal((await read(b, 'real')).payload.total, 1)
  assert.equal((await alerts(a, 'real')).payload.total, 2)
  assert.equal((await alerts(b, 'real')).payload.total, 1)
  assert.equal(await State.countDocuments({ dataSource: 'real' }), 8)
  assert.equal(await Session.countDocuments(), 2)
  assert.equal(await Reading.countDocuments(), 14)
  assert.equal(await Alert.countDocuments(), 5)
  assert.equal(await State.countDocuments(), 16)
  pass('Scoped application cleanup preserves other sessions and real records')
  console.log('SIMULATION WORKER CHECK PASSED')
  console.log('Evidence retained in ' + dbName + '; no database was dropped.')
}
run().catch(error => {
  console.error('SIMULATION WORKER CHECK FAILED: ' + String(error.message || error).replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED URI]'))
  console.error('Possible isolated database: ' + dbName)
  process.exitCode = 1
}).finally(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) {
    for (const sessionId of started) {
      const session = await Session.findById(sessionId)
      if (session && ['running','stopping'].includes(session.status)) await stopSimulation(session)
    }
  }
  await mongoose.disconnect()
}).catch(() => { console.error('Integration shutdown failed'); process.exitCode = 1 })
