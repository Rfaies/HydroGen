const test = require('node:test')
const assert = require('node:assert/strict')
const { applySampleResult } = require('../services/simulationOutcome')
const now = new Date('2026-11-29T00:00:00Z')
const session = (overrides={}) => ({scenario:'normal',status:'running',samplesAttempted:1,sampleCount:2,samplesGenerated:0,lastError:null,...overrides})
test('invalid scenario rejection continues and completes with no accepted samples',()=>{
  const s=session({scenario:'invalid'})
  const result={ok:false,validationErrors:[{field:'pH'}]}
  applySampleResult(s,result,now)
  assert.equal(s.status,'running'); assert.equal(s.samplesGenerated,0)
  s.samplesAttempted=2
  applySampleResult(s,result,now)
  assert.equal(s.status,'completed'); assert.equal(s.samplesGenerated,0); assert.equal(s.lastError,null)
})
test('last-sample persistence failure remains interrupted instead of completed',()=>{
  for(const scenario of ['normal','invalid']){
    const s=session({scenario,samplesAttempted:2})
    applySampleResult(s,{ok:false,status:500},now)
    assert.equal(s.status,'interrupted'); assert.equal(s.lastError,'Sample could not be stored')
    assert.equal(s.stoppedAt,now)
  }
})
test('unexpected validation rejection interrupts normal scenario',()=>{
  const s=session()
  applySampleResult(s,{ok:false,validationErrors:[{field:'pH'}]},now)
  assert.equal(s.status,'interrupted')
})
test('successful last sample completes and increments accepted count',()=>{
  const s=session({samplesAttempted:2,samplesGenerated:1})
  applySampleResult(s,{ok:true},now)
  assert.equal(s.samplesGenerated,2); assert.equal(s.status,'completed')
})
