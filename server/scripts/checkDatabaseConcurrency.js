// Run explicitly: node scripts/checkDatabaseConcurrency.js
// Reads index metadata from the existing application database, writes only to a
// newly named disposable database. Never changes .env or drops a database.
require('dotenv').config()
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const mongoose = require('mongoose')
const Reading = require('../models/Reading')
const Alert = require('../models/Alert')
const State = require('../models/AlertEvaluationState')
const { ingestTelemetry } = require('../services/telemetryIngestion')

const uri = process.env.MONGODB_URI
const dbName = 'hydrogen_it_' + randomBytes(8).toString('hex')
const models = [Reading, Alert, State]
const id = () => new mongoose.Types.ObjectId()
const fresh = () => ({ _id: id(), userId: id(), monitoringLimits: {}, monitoringLimitsVersion: 0 })
const scope = (body) => ({ userId: body.userId, waterBodyId: body._id, parameter: 'waterLevel', dataSource: 'real', simulationSessionId: null })
const send = (body, waterLevel) => ingestTelemetry({
  body: { temperature: 24, pH: 7, tds: 350, waterLevel },
  device: { deviceId: 'integration-only-' + body._id },
  waterBody: body
})
const pass = (message) => console.log('PASS: ' + message)

function verifyIndex(indexes, keys, partial) {
  const index = indexes.find(i => JSON.stringify(Object.entries(i.key)) === JSON.stringify(Object.entries(keys)))
  assert.ok(index, 'Expected compound index missing')
  assert.equal(index.unique, true, 'Expected unique index')
  if (partial) {
    assert.deepEqual(index.partialFilterExpression, partial, 'Partial filter mismatch')
  } else {
    assert.equal(index.partialFilterExpression, undefined, 'Unexpected partial filter')
  }
}
async function verifyIndexes(db) {
  const a = await db.collection('alerts').indexes()
  const s = await db.collection('alertevaluationstates').indexes()
  verifyIndex(a, { userId: 1, waterBodyId: 1, parameter: 1, violationDirection: 1, dataSource: 1, simulationSessionId: 1 },
    { status: 'active', violationDirection: { $exists: true } })
  verifyIndex(s, { userId: 1, waterBodyId: 1, parameter: 1, dataSource: 1, simulationSessionId: 1 })
}
async function run() {
  assert.ok(uri, 'MONGODB_URI missing; run from server directory')
  assert.notEqual(process.env.NODE_ENV, 'production', 'Do not run in production mode')
  // The separate native client performs read-only checks before model initialization.
  const client = new mongoose.mongo.MongoClient(uri)
  try {
    await client.connect()
    const existing = await client.db(dbName).listCollections({}, { nameOnly: true }).toArray()
    assert.equal(existing.length, 0, 'Test database already contains collections; aborting')
    await verifyIndexes(client.db('test'))
    pass('Existing application database critical index keys, uniqueness and partial filter')
  } finally { await client.close() }

  await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false })
  assert.equal(mongoose.connection.name, dbName)
  console.log('Isolated database: ' + dbName)
  for (const model of models) {
    await model.createCollection()
    await model.createIndexes()
  }
  await verifyIndexes(mongoose.connection.db)
  pass('Isolated database indexes created and verified')

  const body = fresh()
  const filter = scope(body)
  const results = await Promise.all(Array.from({ length: 6 }, () => send(body, 'low')))
  assert.ok(results.every(r => r.ok), 'At least one concurrent submission failed')
  assert.equal(await Reading.countDocuments({ waterBodyId: body._id }), 6)
  assert.equal(await Reading.countDocuments({ waterBodyId: body._id, waterLevel: 'low' }), 6)
  assert.equal(await Alert.countDocuments(filter), 1)
  const first = await Alert.findOne({ ...filter, status: 'active' })
  assert.ok(first)
  assert.equal(first.observedState, 'low')
  assert.equal(first.violationDirection, 'low_water')
  assert.equal(await State.countDocuments({ waterBodyId: body._id }), 4)
  const state = await State.findOne(filter)
  assert.equal(String(state.activeAlertId), String(first._id))
  pass('Six concurrent submissions: six readings, one active alert, four parameter states')

  assert.equal((await send(body, 'low')).ok, true)
  assert.equal(await Alert.countDocuments(filter), 1)
  const beforeUnknown = await Alert.findById(first._id)
  assert.equal((await send(body, 'unknown')).ok, true)
  const afterUnknown = await Alert.findById(first._id)
  assert.equal(afterUnknown.status, 'active')
  assert.equal(+afterUnknown.lastObservedAt, +beforeUnknown.lastObservedAt)
  assert.equal((await send(body, 'normal')).ok, true)
  const resolved = await Alert.findById(first._id)
  assert.equal(resolved.status, 'resolved')
  assert.equal(resolved.resolutionReason, 'water_level_normal')
  assert.equal((await send(body, 'low')).ok, true)
  assert.equal(await Alert.countDocuments(filter), 2)
  assert.equal(await Alert.countDocuments({ ...filter, status: 'active' }), 1)
  assert.equal(await Reading.countDocuments({ waterBodyId: body._id }), 10)
  pass('Repeated low, unknown, normal recovery and new low episode')

  // Force a non-retryable error AFTER a real alert save inside the transaction.
  const failureBody = fresh()
  const originalSave = Alert.prototype.save
  let injected = false
  Alert.prototype.save = async function (...args) {
    const result = await originalSave.apply(this, args)
    if (String(this.waterBodyId) === String(failureBody._id) && this.parameter === 'waterLevel') {
      injected = true
      throw new Error('Intentional integration rollback probe')
    }
    return result
  }
  try {
    const result = await send(failureBody, 'low')
    assert.equal(injected, true, 'Failure was not injected after real alert write')
    assert.equal(result.ok, false)
    assert.equal(result.status, 500)
  } finally { Alert.prototype.save = originalSave }
  assert.equal(await Reading.countDocuments({ waterBodyId: failureBody._id }), 0)
  assert.equal(await Alert.countDocuments({ waterBodyId: failureBody._id }), 0)
  assert.equal(await State.countDocuments({ waterBodyId: failureBody._id }), 0)
  pass('Forced failure rolled back reading, alert and all evaluation state writes')
  assert.equal((await send(failureBody, 'low')).ok, true)
  assert.equal(await Reading.countDocuments({ waterBodyId: failureBody._id }), 1)
  assert.equal(await Alert.countDocuments({ ...scope(failureBody), status: 'active' }), 1)
  assert.equal(await State.countDocuments({ waterBodyId: failureBody._id }), 4)
  pass('Retry after forced failure succeeds cleanly')
  console.log('CONCURRENCY CHECK PASSED')
  console.log('Evidence retained in ' + dbName + '; no database was dropped.')
}

run().catch(error => {
  const message = String(error.message || error).replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED URI]')
  console.error('CONCURRENCY CHECK FAILED: ' + message)
  console.error('Possible isolated database: ' + dbName)
  process.exitCode = 1
}).finally(async () => { await mongoose.disconnect() })
