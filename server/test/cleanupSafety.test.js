const test = require('node:test')
const assert = require('node:assert/strict')
const mongoose = require('mongoose')
const {
  parseArgs,
  runCleanup
} = require('../scripts/cleanup-salinity-era')

const BODY_A = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const BODY_B = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const OBSOLETE_SESSION = '111111111111111111111111'
const TDS_SESSION = '222222222222222222222222'
const AMBIGUOUS_SESSION = '333333333333333333333333'
const RUNNING_SESSION = '444444444444444444444444'
const OTHER_BODY_SESSION = '555555555555555555555555'
const STOPPING_SESSION = '777777777777777777777777'

function oid(value) {
  return new mongoose.Types.ObjectId(value)
}

function fixture() {
  const docs = {
    sessions: [
      { _id: oid(OBSOLETE_SESSION), waterBodyId: oid(BODY_A), deviceId: 'device-A', status: 'completed' },
      { _id: oid(TDS_SESSION), waterBodyId: oid(BODY_A), deviceId: 'device-A', status: 'completed' },
      { _id: oid(AMBIGUOUS_SESSION), waterBodyId: oid(BODY_A), deviceId: 'device-A', status: 'stopped' },
      { _id: oid(RUNNING_SESSION), waterBodyId: oid(BODY_A), deviceId: 'device-A', status: 'running' },
      { _id: oid(STOPPING_SESSION), waterBodyId: oid(BODY_A), deviceId: 'device-A', status: 'stopping' },
      { _id: oid(OTHER_BODY_SESSION), waterBodyId: oid(BODY_B), deviceId: 'device-B', status: 'completed' }
    ],
    readings: [
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa1'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(OBSOLETE_SESSION), temperature: 20, pH: 7, salinity: 250 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa2'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(OBSOLETE_SESSION), temperature: 21, pH: 7.1 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa3'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(TDS_SESSION), temperature: 20, pH: 7, tds: 350 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa4'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(AMBIGUOUS_SESSION), temperature: 20, pH: 7 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa5'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(RUNNING_SESSION), temperature: 20, pH: 7, salinity: 250 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa0'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(STOPPING_SESSION), temperature: 20, pH: 7, salinity: 250 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa6'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'simulation', simulationSessionId: oid(OTHER_BODY_SESSION), temperature: 20, pH: 7, salinity: 250 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa7'), waterBodyId: oid(BODY_A), deviceId: 'device-A', dataSource: 'real', temperature: 20, pH: 7, tds: 350, salinity: 250 },
      { _id: oid('aaaaaaaaaaaaaaaaaaaaaaa8'), waterBodyId: oid(BODY_A), deviceId: 'device-A', temperature: 20, pH: 7, salinity: 250 }
    ],
    alerts: [
      { _id: oid('bbbbbbbbbbbbbbbbbbbbbbb1'), simulationSessionId: oid(OBSOLETE_SESSION), parameter: 'temperature', dataSource: 'simulation' },
      { _id: oid('bbbbbbbbbbbbbbbbbbbbbbb2'), simulationSessionId: oid(OBSOLETE_SESSION), parameter: 'pH', dataSource: 'simulation' },
      { _id: oid('bbbbbbbbbbbbbbbbbbbbbbb3'), simulationSessionId: oid(TDS_SESSION), parameter: 'tds', dataSource: 'simulation' },
      { _id: oid('bbbbbbbbbbbbbbbbbbbbbbb4'), simulationSessionId: oid(AMBIGUOUS_SESSION), parameter: 'pH', dataSource: 'simulation' }
    ],
    states: [
      { _id: oid('ccccccccccccccccccccccc1'), simulationSessionId: oid(OBSOLETE_SESSION), parameter: 'temperature', dataSource: 'simulation' },
      { _id: oid('ccccccccccccccccccccccc2'), simulationSessionId: oid(OBSOLETE_SESSION), parameter: 'pH', dataSource: 'simulation' },
      { _id: oid('ccccccccccccccccccccccc3'), simulationSessionId: oid(TDS_SESSION), parameter: 'tds', dataSource: 'simulation' }
    ],
    waterBodies: [
      { _id: oid(BODY_A), monitoringLimits: { temperature: { min: 10, max: 30 }, pH: { min: 6, max: 8 }, tds: { min: 200, max: 500 }, salinity: { min: 1, max: 5 } } },
      { _id: oid(BODY_B), monitoringLimits: { temperature: { min: 11, max: 31 }, pH: { min: 6.1, max: 8.1 }, tds: { min: 210, max: 510 }, salinity: { min: 2, max: 6 } } }
    ],
    devices: [{ _id: oid('ddddddddddddddddddddddd1'), deviceId: 'device-A' }, { _id: oid('ddddddddddddddddddddddd2'), deviceId: 'device-B' }]
  }
  const writes = []
  const operations = []
  let closed = false
  let failCollection = null
  let transactionSupported = true
  let transactionSnapshot

  function getPath(document, path) {
    return path.split('.').reduce((value, part) => value?.[part], document)
  }
  function same(a, b) {
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      if (typeof a.toHexString === 'function' || typeof b.toHexString === 'function') return String(a) === String(b)
      return JSON.stringify(a) === JSON.stringify(b)
    }
    return String(a) === String(b)
  }
  function matches(document, filter) {
    if (!filter || !Object.keys(filter).length) return false
    return Object.entries(filter).every(([key, expected]) => {
      if (key === '$and') return expected.every((condition) => matches(document, condition))
      const actual = getPath(document, key)
      if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        if ('$exists' in expected) return expected.$exists ? actual !== undefined : actual === undefined
        if ('$in' in expected) return expected.$in.some((value) => same(actual, value))
        if ('$nin' in expected) return !expected.$nin.some((value) => same(actual, value))
      }
      return same(actual, expected)
    })
  }
  const collections = {}
  for (const [key, collectionDocs] of Object.entries(docs)) {
    collections[key] = {
      collectionName: `${key}_actual`,
      docs: collectionDocs,
      find(filter, options = {}) {
        operations.push({ kind: 'find', collection: key, filter, session: options.session })
        return { toArray: async () => collectionDocs.filter((document) => matches(document, filter)) }
      },
      async deleteMany(filter, options = {}) {
        if (failCollection === key) throw new Error(`injected ${key} failure`)
        if (!filter || !filter._id?.$in?.length) throw new Error(`unbounded delete on ${key}`)
        const before = collectionDocs.length
        collections[key].docs = collectionDocs.filter((document) => !matches(document, filter))
        docs[key] = collections[key].docs
        writes.push({ kind: 'deleteMany', collection: key, filter, session: options.session })
        return { deletedCount: before - collections[key].docs.length }
      },
      async updateMany(filter, update, options = {}) {
        if (!filter || !filter._id?.$in?.length) throw new Error('unbounded update')
        let modifiedCount = 0
        collectionDocs.filter((document) => matches(document, filter)).forEach((document) => {
          if (update.$set) Object.assign(document, update.$set)
          if (update.$unset?.['monitoringLimits.salinity']) delete document.monitoringLimits.salinity
          modifiedCount += 1
        })
        writes.push({ kind: 'updateMany', collection: key, filter, session: options.session })
        return { modifiedCount }
      },
      async updateOne(filter, update, options = {}) {
        if (!filter?._id) throw new Error('unbounded update')
        const document = collectionDocs.find((entry) => matches(entry, filter))
        if (!document) return { modifiedCount: 0 }
        if (update.$unset?.['monitoringLimits.salinity']) delete document.monitoringLimits.salinity
        writes.push({ kind: 'updateOne', collection: key, filter, session: options.session })
        return { modifiedCount: 1 }
      }
    }
  }
  let lastSession
  const connection = {
    collections,
    databaseName: 'isolated_cleanup_test',
    db: { admin: () => ({ command: async () => transactionSupported ? { setName: 'replica-test' } : {} }) },
    async startSession() {
      lastSession = {
        active: false,
        startTransaction() {
          this.active = true
          transactionSnapshot = Object.fromEntries(Object.entries(docs).map(([key, list]) => [key, list.map((doc) => ({
            ...doc,
            monitoringLimits: doc.monitoringLimits ? { ...doc.monitoringLimits } : undefined
          }))]))
        },
        inTransaction() { return this.active },
        async commitTransaction() { this.active = false },
        async abortTransaction() {
          Object.keys(docs).forEach((key) => {
            docs[key].splice(0, docs[key].length, ...transactionSnapshot[key])
            collections[key].docs = docs[key]
          })
          this.active = false
        },
        async endSession() {}
      }
      return lastSession
    },
    async close() { closed = true }
  }
  return {
    docs,
    writes,
    operations,
    collections,
    connection,
    closed: () => closed,
    setFailure: (collection) => { failCollection = collection },
    setTransactionSupported: (supported) => { transactionSupported = supported },
    lastSession: () => lastSession,
    connect: async () => connection,
    output: []
  }
}

function baseScope() {
  return ['--waterBodyId=' + BODY_A, '--deviceId=device-A']
}

function capture(f) {
  return async (...args) => {
    try { await f(...args); assert.fail('Expected operation to reject') } catch (error) {
      if (error.code === 'ERR_ASSERTION') throw error
      return error
    }
  }
}

test('argument validation defaults to dry-run and rejects missing, malformed, unknown, and conflicting input', () => {
  assert.equal(parseArgs(baseScope()).dryRun, true)
  for (const args of [
    [],
    ['--waterBodyId='],
    ['--waterBodyId=not-an-id'],
    ['--deviceId='],
    [...baseScope(), '--mystery=value'],
    [...baseScope(), '--dry-run', '--execute', '--confirm'],
    [...baseScope(), '--confirm'],
    [...baseScope(), '--execute'],
    [...baseScope(), '--removeSalinityLimitsFor=' + BODY_B]
  ]) assert.throws(() => parseArgs(args))
})

test('dry-run reports exact candidate sessions and counts without writes', async () => {
  const state = fixture()
  const report = await runCleanup({
    argv: baseScope(),
    connect: state.connect,
    write: (line) => state.output.push(line)
  })
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.database, 'isolated_cleanup_test')
  assert.deepEqual(report.candidateSessionIds, [OBSOLETE_SESSION])
  assert.deepEqual(report.affectedRecordCounts, {
    simulationSessions: 1,
    simulationReadings: 2,
    associatedAlerts: 2,
    associatedAlertEvaluationStates: 2,
    waterBodiesWithApprovedSalinityConfig: 0
  })
  assert.equal(state.writes.length, 0)
  assert.ok(report.excludedSessions.some((entry) => entry.sessionId === TDS_SESSION && entry.reason.includes('TDS')))
  assert.ok(report.excludedSessions.some((entry) => entry.sessionId === AMBIGUOUS_SESSION && entry.reason.includes('ambiguous')))
  assert.ok(report.excludedSessions.some((entry) => entry.sessionId === RUNNING_SESSION && entry.reason.includes('running')))
  assert.ok(report.excludedSessions.some((entry) => entry.sessionId === STOPPING_SESSION && entry.reason.includes('stopping')))
  assert.equal(state.closed(), true)
})

test('destructive execution requires reviewed exact candidate IDs and token, and only removes complete obsolete simulation data', async () => {
  const state = fixture()
  const dryRun = await runCleanup({ argv: baseScope(), connect: state.connect, write: () => {} })
  const args = [
    ...baseScope(),
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + dryRun.approvalToken,
    '--confirm',
    '--execute'
  ]
  const result = await runCleanup({ argv: args, connect: state.connect, write: () => {} })
  assert.equal(result.mode, 'destructive')
  assert.deepEqual(state.docs.sessions.map((session) => String(session._id)).sort(), [
    TDS_SESSION, AMBIGUOUS_SESSION, RUNNING_SESSION, STOPPING_SESSION, OTHER_BODY_SESSION
  ].sort())
  assert.equal(state.docs.readings.length, 7)
  assert.ok(state.docs.readings.some((reading) => reading.dataSource === 'real' && reading.tds === 350))
  assert.ok(state.docs.readings.some((reading) => reading.dataSource === undefined))
  assert.ok(state.docs.readings.some((reading) => reading.dataSource === 'simulation' && reading.tds === 350))
  assert.equal(state.docs.devices.length, 2)
  assert.equal(state.docs.alerts.some((alert) => String(alert.simulationSessionId) === OBSOLETE_SESSION), false)
  assert.equal(state.docs.states.some((entry) => String(entry.simulationSessionId) === OBSOLETE_SESSION), false)
  assert.ok(state.docs.alerts.some((alert) => String(alert.simulationSessionId) === TDS_SESSION))
  assert.ok(state.docs.waterBodies.find((body) => String(body._id) === BODY_A).monitoringLimits.salinity)

  const transaction = state.lastSession()
  const transactionReads = state.operations.filter((operation) => operation.kind === 'find' && operation.session === transaction)
  assert.deepEqual([...new Set(transactionReads.map((operation) => operation.collection))].sort(), [
    'alerts', 'readings', 'sessions', 'states'
  ])
  assert.ok(state.writes.every((operation) => operation.session === transaction))
  assert.ok(state.writes.find((operation) => operation.collection === 'alerts').filter.dataSource === 'simulation')
  assert.ok(state.writes.find((operation) => operation.collection === 'states').filter.dataSource === 'simulation')
})

test('candidate sessions with non-simulation or missing-source alerts or states are excluded', async () => {
  for (const [collection, source, expected] of [
    ['alerts', 'real', 'associated alert has missing or non-simulation source metadata'],
    ['alerts', undefined, 'associated alert has missing or non-simulation source metadata'],
    ['states', 'real', 'associated alert evaluation state has missing or non-simulation source metadata'],
    ['states', undefined, 'associated alert evaluation state has missing or non-simulation source metadata']
  ]) {
    const state = fixture()
    const association = {
      _id: oid(collection === 'alerts' ? 'bbbbbbbbbbbbbbbbbbbbbbb5' : 'ccccccccccccccccccccccc4'),
      simulationSessionId: oid(OBSOLETE_SESSION),
      parameter: 'pH'
    }
    if (source !== undefined) association.dataSource = source
    state.docs[collection].push(association)

    const report = await runCleanup({ argv: baseScope(), connect: state.connect, write: () => {} })
    assert.deepEqual(report.candidateSessionIds, [])
    assert.ok(report.excludedSessions.some((entry) => entry.sessionId === OBSOLETE_SESSION && entry.reason === expected))
    assert.equal(report.affectedRecordCounts.simulationReadings, 0)
    assert.equal(state.writes.length, 0)
  }
})

test('approval tokens are bound to database and collection identities', async () => {
  for (const changeTarget of [
    (connection) => { connection.databaseName = 'different_database' },
    (connection) => { connection.collections.readings.collectionName = 'different_readings' }
  ]) {
    const state = fixture()
    const reviewed = await runCleanup({ argv: baseScope(), connect: state.connect, write: () => {} })
    changeTarget(state.connection)
    const executionArgs = [
      ...baseScope(),
      '--approveSession=' + OBSOLETE_SESSION,
      '--approval=' + reviewed.approvalToken,
      '--confirm',
      '--execute'
    ]
    await capture(() => runCleanup({ argv: executionArgs, connect: state.connect, write: () => {} }))()
    assert.equal(state.writes.length, 0)
  }
})

test('explicitly selected salinity configuration removal preserves temperature, pH, and TDS', async () => {
  const state = fixture()
  const args = [...baseScope(), '--removeSalinityLimitsFor=' + BODY_A]
  const dryRun = await runCleanup({ argv: args, connect: state.connect, write: () => {} })
  const approved = [
    ...args,
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + dryRun.approvalToken,
    '--confirm',
    '--execute'
  ]
  await runCleanup({ argv: approved, connect: state.connect, write: () => {} })
  const updated = state.docs.waterBodies.find((body) => String(body._id) === BODY_A)
  assert.equal(updated.monitoringLimits.salinity, undefined)
  assert.deepEqual(updated.monitoringLimits.temperature, { min: 10, max: 30 })
  assert.deepEqual(updated.monitoringLimits.pH, { min: 6, max: 8 })
  assert.deepEqual(updated.monitoringLimits.tds, { min: 200, max: 500 })
  assert.ok(state.docs.waterBodies.find((body) => String(body._id) === BODY_B).monitoringLimits.salinity)
  const transaction = state.lastSession()
  const transactionalReads = state.operations.filter((operation) => operation.kind === 'find' && operation.session === transaction)
  assert.deepEqual([...new Set(transactionalReads.map((operation) => operation.collection))].sort(), [
    'alerts', 'readings', 'sessions', 'states', 'waterBodies'
  ])
  assert.ok(state.writes.every((operation) => operation.session === transaction))
})

test('changed or unapproved candidate deletion sets are rejected before writes', async () => {
  const changed = fixture()
  const reviewed = await runCleanup({ argv: baseScope(), connect: changed.connect, write: () => {} })
  changed.docs.sessions.push({
    _id: oid('666666666666666666666666'),
    waterBodyId: oid(BODY_A),
    deviceId: 'device-A',
    status: 'completed'
  })
  changed.docs.readings.push({
    _id: oid('aaaaaaaaaaaaaaaaaaaaaaa9'),
    waterBodyId: oid(BODY_A),
    deviceId: 'device-A',
    simulationSessionId: oid('666666666666666666666666'),
    dataSource: 'simulation',
    salinity: 300
  })
  const changedArgs = [
    ...baseScope(),
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + reviewed.approvalToken,
    '--confirm',
    '--execute'
  ]
  await capture(() => runCleanup({ argv: changedArgs, connect: changed.connect, write: () => {} }))()
  assert.equal(changed.writes.length, 0)

  const unapproved = fixture()
  const report = await runCleanup({ argv: baseScope(), connect: unapproved.connect, write: () => {} })
  const unapprovedArgs = [
    ...baseScope(),
    '--approval=' + report.approvalToken,
    '--confirm',
    '--execute'
  ]
  await capture(() => runCleanup({ argv: unapprovedArgs, connect: unapproved.connect, write: () => {} }))()
  assert.equal(unapproved.writes.length, 0)
})

test('changed salinity configuration cannot reuse an old approval token', async () => {
  const state = fixture()
  const args = [...baseScope(), '--removeSalinityLimitsFor=' + BODY_A]
  const report = await runCleanup({ argv: args, connect: state.connect, write: () => {} })
  state.docs.waterBodies[0].monitoringLimits.salinity.max = 999
  const executionArgs = [
    ...args,
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + report.approvalToken,
    '--confirm',
    '--execute'
  ]
  await capture(() => runCleanup({ argv: executionArgs, connect: state.connect, write: () => {} }))()
  assert.equal(state.writes.length, 0)
})

test('transaction unavailability prevents writes and closes the connection', async () => {
  const state = fixture()
  state.setTransactionSupported(false)
  const dryRun = await runCleanup({ argv: baseScope(), connect: state.connect, write: () => {} })
  const args = [
    ...baseScope(),
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + dryRun.approvalToken,
    '--confirm',
    '--execute'
  ]
  await capture(() => runCleanup({ argv: args, connect: state.connect, write: () => {} }))()
  assert.equal(state.writes.length, 0)
  assert.equal(state.closed(), true)
})

test('failed destructive operation rolls back prior writes and closes the connection', async () => {
  const state = fixture()
  const args = [...baseScope(), '--removeSalinityLimitsFor=' + BODY_A]
  const before = JSON.stringify(state.docs, (key, value) =>
    value && typeof value.toHexString === 'function' ? value.toHexString() : value)
  const dryRun = await runCleanup({ argv: args, connect: state.connect, write: () => {} })
  state.setFailure('alerts')
  const executionArgs = [
    ...args,
    '--approveSession=' + OBSOLETE_SESSION,
    '--approval=' + dryRun.approvalToken,
    '--confirm',
    '--execute'
  ]
  await capture(() => runCleanup({ argv: executionArgs, connect: state.connect, write: () => {} }))()
  const after = JSON.stringify(state.docs, (key, value) =>
    value && typeof value.toHexString === 'function' ? value.toHexString() : value)
  assert.equal(after, before)
  assert.equal(state.closed(), true)
})
