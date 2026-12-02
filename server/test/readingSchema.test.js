const test = require('node:test')
const assert = require('node:assert/strict')
const Reading = require('../models/Reading')

function makeReading(overrides = {}) {
  return new Reading({
    deviceId: 'device-1',
    waterBodyId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    temperature: 22,
    tds: 350,
    pH: 7,
    ...overrides
  })
}

async function assertValidationError(reading, path, kind) {
  await assert.rejects(reading.validate(), (error) => {
    assert.ok(error.errors[path])
    assert.equal(error.errors[path].kind, kind)
    return true
  })
}

test('accepts each supported water level value', async () => {
  for (const waterLevel of ['normal', 'low', 'unknown']) {
    await makeReading({ waterLevel }).validate()
  }
})

test('defaults an omitted water level to unknown', async () => {
  const reading = makeReading()

  assert.equal(reading.waterLevel, 'unknown')
  await reading.validate()
})

test('rejects unsupported water level strings', async () => {
  await assertValidationError(makeReading({ waterLevel: 'high' }), 'waterLevel', 'enum')
})

test('explicit null remains null and passes optional water level validation', async () => {
  const reading = makeReading({ waterLevel: null })

  assert.equal(reading.waterLevel, null)
  await reading.validate()
})

test('number and boolean water levels are cast to strings and fail enum validation', async () => {
  const numericReading = makeReading({ waterLevel: 1 })
  const booleanReading = makeReading({ waterLevel: true })

  assert.equal(numericReading.waterLevel, '1')
  await assertValidationError(numericReading, 'waterLevel', 'enum')
  assert.equal(booleanReading.waterLevel, 'true')
  await assertValidationError(booleanReading, 'waterLevel', 'enum')
})

test('existing TDS and pH numeric validation remains in effect', async () => {
  await assertValidationError(makeReading({ tds: -1 }), 'tds', 'min')
  await assertValidationError(makeReading({ pH: -1 }), 'pH', 'min')
  await assertValidationError(makeReading({ pH: 15 }), 'pH', 'max')
})
