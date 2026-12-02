#!/usr/bin/env node

/*
 * Back up MongoDB first. Example dry-run:
 *   node server/scripts/cleanup-salinity-era.js --waterBodyId=<id> --deviceId=<id>
 * Review the candidate IDs and token. Then re-run with every approved session ID:
 *   node server/scripts/cleanup-salinity-era.js --waterBodyId=<id> --deviceId=<id> \
 *     --approveSession=<session-id> --approval=<dry-run-token> --confirm --execute
 * To remove a legacy limit, also explicitly select the same body with
 *   --removeSalinityLimitsFor=<water-body-id>
 * This utility never converts legacy salinity values to TDS.
 */

const crypto = require('node:crypto')
const mongoose = require('mongoose')
const Reading = require('../models/Reading')
const Alert = require('../models/Alert')
const AlertEvaluationState = require('../models/AlertEvaluationState')
const WaterBody = require('../models/WaterBody')
const Device = require('../models/Device')
const SimulationSession = require('../models/SimulationSession')

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i
const DEVICE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/
const TERMINAL_SESSION_STATUSES = new Set(['completed', 'stopped', 'interrupted'])
const TERMINAL_SESSION_STATUS_LIST = [...TERMINAL_SESSION_STATUSES]
const SCOPE_OPTIONS = new Set(['waterBodyId', 'deviceId', 'simulationSessionId'])
const VALUE_OPTIONS = new Set(['removeSalinityLimitsFor', 'approveSession', 'approval'])

function parseArgs(argv) {
  const parsed = {
    waterBodies: [],
    devices: [],
    sessions: [],
    removeSalinityLimitsFor: [],
    approveSessions: [],
    approval: null,
    execute: false,
    confirm: false,
    dryRun: true,
    dryRunSpecified: false
  }
  const seenSingle = new Set()
  for (const arg of argv) {
    if (arg === '--dry-run') {
      parsed.dryRun = true
      parsed.dryRunSpecified = true
    }
    else if (arg === '--execute') parsed.execute = true
    else if (arg === '--confirm') parsed.confirm = true
    else {
      const match = /^--([^=]+)=(.*)$/.exec(arg)
      if (!match) throw new Error(`Unknown or malformed argument: ${arg}`)
      const [, name, value] = match
      if (!SCOPE_OPTIONS.has(name) && !VALUE_OPTIONS.has(name)) throw new Error(`Unknown argument: --${name}`)
      if (!value || value.trim() !== value) throw new Error(`--${name} must have a non-empty value without surrounding whitespace`)
      if (name === 'approval') {
        if (seenSingle.has(name)) throw new Error('--approval may be supplied only once')
        seenSingle.add(name)
        parsed.approval = value
      } else {
        const collection = name === 'waterBodyId' ? parsed.waterBodies
          : name === 'deviceId' ? parsed.devices
            : name === 'simulationSessionId' ? parsed.sessions
              : name === 'removeSalinityLimitsFor' ? parsed.removeSalinityLimitsFor
                : parsed.approveSessions
        if (collection.includes(value)) throw new Error(`Duplicate --${name} value`)
        collection.push(value)
      }
    }
  }

  if (parsed.dryRunSpecified && parsed.execute) throw new Error('--dry-run conflicts with --execute')
  if (parsed.confirm !== parsed.execute) throw new Error('Destructive execution requires both --confirm and --execute')
  if (!parsed.waterBodies.length && !parsed.devices.length && !parsed.sessions.length) {
    throw new Error('At least one explicit --waterBodyId, --deviceId, or --simulationSessionId scope is required')
  }
  for (const [option, ids] of [
    ['waterBodyId', parsed.waterBodies],
    ['simulationSessionId', parsed.sessions],
    ['removeSalinityLimitsFor', parsed.removeSalinityLimitsFor],
    ['approveSession', parsed.approveSessions]
  ]) {
    for (const id of ids) {
      if (!OBJECT_ID_PATTERN.test(id)) throw new Error(`--${option} must be a valid 24-character MongoDB ObjectId`)
    }
  }
  for (const id of parsed.devices) {
    if (!DEVICE_ID_PATTERN.test(id)) throw new Error('--deviceId contains invalid characters or length')
  }
  parsed.waterBodies = parsed.waterBodies.map((id) => id.toLowerCase())
  parsed.sessions = parsed.sessions.map((id) => id.toLowerCase())
  parsed.removeSalinityLimitsFor = parsed.removeSalinityLimitsFor.map((id) => id.toLowerCase())
  parsed.approveSessions = parsed.approveSessions.map((id) => id.toLowerCase())
  for (const [option, ids] of [
    ['waterBodyId', parsed.waterBodies],
    ['simulationSessionId', parsed.sessions],
    ['removeSalinityLimitsFor', parsed.removeSalinityLimitsFor],
    ['approveSession', parsed.approveSessions]
  ]) {
    if (new Set(ids).size !== ids.length) throw new Error(`Duplicate --${option} value`)
  }
  if (parsed.removeSalinityLimitsFor.some((id) => !parsed.waterBodies.includes(id))) {
    throw new Error('Each --removeSalinityLimitsFor ID must also be explicitly selected with --waterBodyId')
  }
  if (!parsed.execute && (parsed.approval || parsed.approveSessions.length)) {
    throw new Error('--approval and --approveSession are only valid with --confirm --execute')
  }
  if (parsed.execute && !parsed.approval) throw new Error('Destructive execution requires the dry-run --approval token')
  parsed.dryRun = !parsed.execute
  delete parsed.dryRunSpecified
  return parsed
}

function objectIds(values) {
  return values.map((value) => new mongoose.Types.ObjectId(value))
}

function makeScopeFilter(scope) {
  const conditions = []
  if (scope.waterBodies.length) conditions.push({ waterBodyId: { $in: objectIds(scope.waterBodies) } })
  if (scope.devices.length) conditions.push({ deviceId: { $in: scope.devices } })
  if (scope.sessions.length) conditions.push({ _id: { $in: objectIds(scope.sessions) } })
  if (!conditions.length) throw new Error('Refusing to build an empty or unbounded scope')
  return conditions.length === 1 ? conditions[0] : { $and: conditions }
}

function idString(id) {
  return String(id)
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function makeIdFilter(ids) {
  if (!ids.length) return null
  return { _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } }
}

async function findAll(collection, filter, projection, session) {
  const options = projection ? { projection } : {}
  if (session) options.session = session
  return collection.find(filter, options).toArray()
}

function sortedIds(records) {
  return records.map((record) => idString(record._id)).sort()
}

function makeApprovalSnapshot(plan, target) {
  return {
    databaseName: target.databaseName,
    collections: target.collections,
    scope: plan.scope,
    candidateSessionIds: plan.candidateSessionIds,
    obsoleteReadingIds: sortedIds(plan.readings),
    associatedAlertIds: sortedIds(plan.alerts),
    associatedEvaluationStateIds: sortedIds(plan.states),
    selectedWaterBodyConfigs: plan.waterBodies
      .map((body) => ({
        id: idString(body._id),
        salinity: body.monitoringLimits?.salinity
      }))
      .sort((left, right) => left.id.localeCompare(right.id))
  }
}

function approvalToken(snapshot) {
  return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

async function discoverCandidates(collections, scope, session) {
  const scopedSessions = await findAll(
    collections.sessions,
    makeScopeFilter(scope),
    { _id: 1, waterBodyId: 1, deviceId: 1, status: 1 },
    session
  )
  const readings = scopedSessions.length
    ? await findAll(collections.readings, {
        simulationSessionId: { $in: scopedSessions.map((session) => session._id) }
      }, undefined, session)
    : []
  const readingsBySession = new Map()
  for (const reading of readings) {
    const key = idString(reading.simulationSessionId)
    if (!readingsBySession.has(key)) readingsBySession.set(key, [])
    readingsBySession.get(key).push(reading)
  }

  const candidates = []
  const excludedSessions = []
  for (const session of scopedSessions) {
    const sessionId = idString(session._id)
    const associated = readingsBySession.get(sessionId) || []
    let reason
    if (!TERMINAL_SESSION_STATUSES.has(session.status)) {
      reason = `session is not in a recognized terminal status (${session.status || 'missing status'})`
    }
    else if (associated.some((reading) => hasOwn(reading, 'tds'))) reason = 'associated session contains a TDS measurement'
    else if (associated.some((reading) => reading.dataSource !== 'simulation')) {
      reason = 'associated reading has no verified simulation source'
    } else if (!associated.some((reading) =>
      typeof reading.salinity === 'number' && Number.isFinite(reading.salinity))) {
      reason = associated.length ? 'salinity-era status is ambiguous; no positive legacy reading evidence' : 'no associated readings; obsolete status is ambiguous'
    }

    if (reason) excludedSessions.push({ sessionId, reason })
    else candidates.push(session)
  }

  const provisionalIds = candidates.map((session) => session._id)
  const provisionalAlerts = candidates.length
    ? await findAll(collections.alerts, { simulationSessionId: { $in: provisionalIds } }, undefined, session)
    : []
  const provisionalStates = candidates.length
    ? await findAll(collections.states, { simulationSessionId: { $in: provisionalIds } }, undefined, session)
    : []
  const alertsBySession = new Map()
  const statesBySession = new Map()
  for (const alert of provisionalAlerts) {
    const key = idString(alert.simulationSessionId)
    if (!alertsBySession.has(key)) alertsBySession.set(key, [])
    alertsBySession.get(key).push(alert)
  }
  for (const state of provisionalStates) {
    const key = idString(state.simulationSessionId)
    if (!statesBySession.has(key)) statesBySession.set(key, [])
    statesBySession.get(key).push(state)
  }
  const candidatesWithSourceSafeAlerts = []
  for (const candidate of candidates) {
    const sessionId = idString(candidate._id)
    if ((alertsBySession.get(sessionId) || []).some((alert) => alert.dataSource !== 'simulation')) {
      excludedSessions.push({ sessionId, reason: 'associated alert has missing or non-simulation source metadata' })
    } else if ((statesBySession.get(sessionId) || []).some((state) => state.dataSource !== 'simulation')) {
      excludedSessions.push({ sessionId, reason: 'associated alert evaluation state has missing or non-simulation source metadata' })
    } else {
      candidatesWithSourceSafeAlerts.push(candidate)
    }
  }

  const candidateIds = candidatesWithSourceSafeAlerts.map((session) => idString(session._id)).sort()
  const candidateObjectIds = candidatesWithSourceSafeAlerts.map((session) => session._id)
  const candidateSet = new Set(candidateIds)
  const obsoleteReadings = readings.filter((reading) =>
    candidateSet.has(idString(reading.simulationSessionId)) &&
    reading.dataSource === 'simulation' &&
    !hasOwn(reading, 'tds'))

  const alerts = provisionalAlerts.filter((alert) =>
    candidateSet.has(idString(alert.simulationSessionId)) && alert.dataSource === 'simulation')
  const states = provisionalStates.filter((state) =>
    candidateSet.has(idString(state.simulationSessionId)) && state.dataSource === 'simulation')

  const waterBodies = scope.removeSalinityLimitsFor.length
    ? await findAll(collections.waterBodies, {
        _id: { $in: objectIds(scope.removeSalinityLimitsFor) },
        'monitoringLimits.salinity': { $exists: true }
      }, { _id: 1, 'monitoringLimits.salinity': 1 }, session)
    : []
  return {
    scope: {
      waterBodies: [...scope.waterBodies].sort(),
      devices: [...scope.devices].sort(),
      sessions: [...scope.sessions].sort(),
      removeSalinityLimitsFor: [...scope.removeSalinityLimitsFor].sort()
    },
    candidateSessionIds: candidateIds,
    excludedSessions,
    readings: obsoleteReadings,
    alerts,
    states,
    waterBodies
  }
}

function assertApprovedSet(scope, plan, target) {
  const currentIds = plan.candidateSessionIds
  const approvedIds = [...scope.approveSessions].sort()
  if (JSON.stringify(currentIds) !== JSON.stringify(approvedIds)) {
    throw new Error('Current obsolete session candidates do not exactly match --approveSession IDs')
  }
  const token = approvalToken(makeApprovalSnapshot(plan, target))
  if (scope.approval !== token) throw new Error('Reviewed deletion set changed; rerun dry-run and review the new approval token')
}

function getCounts(plan) {
  return {
    simulationSessions: plan.candidateSessionIds.length,
    simulationReadings: plan.readings.length,
    associatedAlerts: plan.alerts.length,
    associatedAlertEvaluationStates: plan.states.length,
    waterBodiesWithApprovedSalinityConfig: plan.waterBodies.length
  }
}

async function deleteExact(collection, ids, session, label, constraints = {}) {
  if (!ids.length) return
  const filter = { ...makeIdFilter(ids), ...constraints }
  if (!filter || !filter._id.$in.length) throw new Error(`Refusing unbounded ${label} deletion`)
  const result = await collection.deleteMany(filter, { session })
  if (result.deletedCount !== ids.length) {
    throw new Error(`${label} deletion count changed during execution; transaction will be aborted`)
  }
}

async function executePlan({ scope, plan, collections, session }) {
  const candidateIds = plan.candidateSessionIds
  const candidateObjectIds = candidateIds.map((id) => new mongoose.Types.ObjectId(id))
  if (candidateIds.length) {
    const claim = await collections.sessions.updateMany(
      { _id: { $in: candidateObjectIds }, status: { $in: TERMINAL_SESSION_STATUS_LIST } },
      { $set: { status: 'deleting' } },
      { session }
    )
    if (claim.modifiedCount !== candidateIds.length) {
      throw new Error('A simulation session changed status during execution; transaction will be aborted')
    }
  }
  if (plan.waterBodies.length) {
    for (const body of plan.waterBodies) {
      const update = await collections.waterBodies.updateOne(
        { _id: body._id, 'monitoringLimits.salinity': body.monitoringLimits.salinity },
        { $unset: { 'monitoringLimits.salinity': 1 } },
        { session }
      )
      if (update.modifiedCount !== 1) {
        throw new Error('Water-body configuration changed during execution; transaction will be aborted')
      }
    }
  }
  await deleteExact(collections.states, sortedIds(plan.states), session, 'alert evaluation state', {
    simulationSessionId: { $in: candidateObjectIds },
    dataSource: 'simulation'
  })
  await deleteExact(collections.alerts, sortedIds(plan.alerts), session, 'alert', {
    simulationSessionId: { $in: candidateObjectIds },
    dataSource: 'simulation'
  })
  await deleteExact(collections.readings, sortedIds(plan.readings), session, 'simulation reading', {
    simulationSessionId: { $in: candidateObjectIds },
    dataSource: 'simulation',
    tds: { $exists: false }
  })
  await deleteExact(collections.sessions, candidateIds, session, 'simulation session', { status: 'deleting' })
}

async function runCleanup({ argv = process.argv.slice(2), connect, write = console.log } = {}) {
  const scope = parseArgs(argv)
  if (typeof connect !== 'function') throw new Error('A database connector is required')
  const connection = await connect()
  try {
    const collections = connection.collections
    const names = Object.fromEntries(Object.entries(collections).map(([key, collection]) => [key, collection.collectionName || collection.name]))
    const target = { databaseName: connection.databaseName, collections: names }
    const plan = await discoverCandidates(collections, scope)
    const snapshot = makeApprovalSnapshot(plan, target)
    const token = approvalToken(snapshot)
    const report = {
      mode: scope.dryRun ? 'dry-run' : 'destructive',
      database: connection.databaseName,
      collections: names,
      scope: plan.scope,
      candidateSessionIds: plan.candidateSessionIds,
      excludedSessions: plan.excludedSessions,
      affectedRecordCounts: getCounts(plan),
      approvalToken: token
    }
    write(JSON.stringify(report, null, 2))
    if (scope.dryRun) {
      write('Dry-run only: no writes were performed. Review candidate IDs, then approve this exact set to execute.')
      return report
    }

    assertApprovedSet(scope, plan, target)
    if (!plan.candidateSessionIds.length && !plan.waterBodies.length) {
      throw new Error('No approved obsolete records or explicitly approved salinity configurations were found')
    }
    const hello = await connection.db.admin().command({ hello: 1 })
    if (!hello.setName && hello.msg !== 'isdbgrid') {
      throw new Error('MongoDB transaction support is unavailable; no writes were performed')
    }
    const session = await connection.startSession()
    try {
      session.startTransaction()
      const transactionalPlan = await discoverCandidates(collections, scope, session)
      assertApprovedSet(scope, transactionalPlan, target)
      await executePlan({ scope, plan: transactionalPlan, collections, session })
      await session.commitTransaction()
      write('Approved obsolete simulation data and explicitly selected salinity configurations removed.')
    } catch (error) {
      if (session.inTransaction()) await session.abortTransaction()
      throw error
    } finally {
      await session.endSession()
    }
    return report
  } finally {
    await connection.close()
  }
}

async function connectToMongo() {
  const uri = process.env.MONGODB_URI
  if (!uri) throw new Error('MONGODB_URI is required in the process environment')
  try {
    await mongoose.connect(uri, {
  autoIndex: false,
  autoCreate: false
})
  } catch {
    try {
      await mongoose.disconnect()
    } catch {
      throw new Error('MongoDB connection failed and the partial connection could not be closed; no cleanup was performed')
    }
    throw new Error('MongoDB connection failed; no cleanup was performed')
  }
  const db = mongoose.connection.db
  const collections = {
    sessions: SimulationSession.collection,
    readings: Reading.collection,
    alerts: Alert.collection,
    states: AlertEvaluationState.collection,
    waterBodies: WaterBody.collection,
    devices: Device.collection
  }
  return {
    collections,
    databaseName: db.databaseName,
    db,
    startSession: () => mongoose.startSession(),
    close: () => mongoose.disconnect()
  }
}

if (require.main === module) {
  runCleanup({ connect: connectToMongo }).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

module.exports = {
  parseArgs,
  makeScopeFilter,
  discoverCandidates,
  makeApprovalSnapshot,
  approvalToken,
  assertApprovedSet,
  executePlan,
  runCleanup
}
