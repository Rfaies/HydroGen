import test from 'node:test'
import assert from 'node:assert/strict'
import { ALERT_LABELS, describeAlert, stamp, alertParams, alertPageInfo, updateAlertFilter, alertRequestKey, currentAlertResult } from '../src/utils/alerts.js'

const water = { parameter:'waterLevel', observedState:'low', violationDirection:'low_water', status:'active' }
test('categorical alert label, observed state and direction are explicit', () => {
  assert.equal(ALERT_LABELS.waterLevel,'Water Level')
  const view = describeAlert(water)
  assert.equal(view.observed,'Low')
  assert.equal(view.observedLabel,'Last confirmed violation')
  assert.equal(view.direction,'Below float switch threshold')
  assert.equal(view.thresholdLabel,'Detection method')
  assert.equal(view.threshold,'Float switch')
  assert.equal(view.reason,null)
})
test('water alerts ignore spurious numeric measurements and limits', () => {
  const view = describeAlert({...water, observedValue:0, thresholdSnapshot:{min:0,max:1}})
  assert.equal(view.observed,'Low')
  assert.equal(view.threshold,'Float switch')
})
test('resolved water alert retains last violation and explains normal recovery', () => {
  const view = describeAlert({...water,status:'resolved',resolutionReason:'water_level_normal',resolvedAt:'2026-11-29T00:00:00Z'})
  assert.equal(view.observed,'Low')
  assert.equal(view.reason,'Water level returned to normal')
  assert.notEqual(view.resolved,'—')
})
test('malformed water alert never invents normal or numeric observation', () => {
  const view = describeAlert({...water,observedState:'normal',violationDirection:'above_maximum'})
  assert.equal(view.observed,'Unknown')
  assert.equal(view.direction,'Unknown')
})
test('source and simulation session are isolated in presentation', () => {
  assert.equal(describeAlert(water).source,'Device reading')
  assert.equal(describeAlert({...water,simulationSessionId:'a'}).session,null)
  assert.equal(describeAlert({...water,dataSource:'simulation',simulationSessionId:'a'}).source,'Simulation')
  assert.equal(describeAlert({...water,dataSource:'simulation',simulationSessionId:'a'}).session,'a')
  assert.equal(describeAlert({...water,dataSource:'simulation'}).session,null)
})
for (const [parameter,unit] of [['temperature',' °C'],['pH',''],['tds',' ppm']]) {
  test(parameter + ' numeric alert preserves units, range and direction', () => {
    const view = describeAlert({parameter,observedValue:0,thresholdSnapshot:{min:1,max:2},violationDirection:'below_minimum'})
    assert.equal(view.observed,'0'+unit)
    assert.equal(view.threshold,'1 – 2'+unit)
    assert.equal(view.direction,'Below minimum')
    assert.equal(view.thresholdLabel,'Configured range')
  })
}
test('numeric legacy values and missing ranges are handled honestly', () => {
  const view = describeAlert({parameter:'tds',value:300,threshold:200,violationDirection:'above_maximum'})
  assert.equal(view.observed,'300 ppm')
  assert.equal(view.threshold,'— – 200 ppm')
  assert.equal(view.direction,'Above maximum')
  assert.equal(describeAlert({parameter:'pH'}).threshold,'—')
  assert.equal(describeAlert({parameter:'pH',observedValue:NaN}).observed,'—')
})
test('resolution reasons and unknown reason fallback', () => {
  for (const reason of ['within_range','limits_changed','monitoring_disabled','violation_changed']) {
    assert.notEqual(describeAlert({status:'resolved',resolutionReason:reason}).reason,'Resolution reason unavailable')
  }
  assert.equal(describeAlert({status:'resolved'}).reason,'Resolution reason unavailable')
})
test('invalid or absent timestamps are safe and valid dates render', () => {
  for (const value of [undefined,null,'','not a date',NaN]) assert.equal(stamp(value),'—')
  assert.notEqual(stamp('2026-11-29T00:00:00Z'),'—')
  assert.equal(describeAlert(water).resolved,null)
})
test('alert request preserves all filters and explicit page size', () => {
  assert.deepEqual(alertParams({status:'active',source:'simulation',waterBodyId:'a',parameter:'waterLevel',page:2}),
    {status:'active',dataSource:'simulation',waterBodyId:'a',parameter:'waterLevel',page:2,limit:20})
  assert.deepEqual(alertParams({status:'',source:'real',waterBodyId:'',parameter:'',page:1}),{dataSource:'real',page:1,limit:20})
})
test('pagination correctly handles empty, full, final and deleted pages', () => {
  assert.deepEqual(alertPageInfo({total:0},1),{total:0,pages:0,page:1,previous:false,next:false,outOfRange:false})
  assert.equal(alertPageInfo({total:20},1).next,false)
  assert.equal(alertPageInfo({total:21},1).next,true)
  assert.equal(alertPageInfo({total:21},2).previous,true)
  assert.equal(alertPageInfo({total:20},2).outOfRange,true)
  assert.equal(alertPageInfo({total:0},2).outOfRange,true)
})

test('changing filters resets page and preserves other selections', () => {
  const filters = {status:'active',source:'real',parameter:'tds',waterBodyId:'a',page:3}
  assert.deepEqual(updateAlertFilter(filters,'parameter','waterLevel'),{...filters,parameter:'waterLevel',page:1})
  assert.equal(filters.page,3)
})
test('old responses and errors are not displayed for new or repeated filter requests', () => {
  const filters={status:'active',source:'real',page:1}
  const key=alertRequestKey(filters,1)
  const success={key,alerts:[{_id:'a'}]}, failure={key,error:'old error'}
  assert.equal(currentAlertResult(success,key),success)
  assert.equal(currentAlertResult(failure,key),failure)
  assert.equal(currentAlertResult(success,alertRequestKey({...filters,source:'simulation'},2)),null)
  assert.equal(currentAlertResult(failure,alertRequestKey(filters,3)),null)
  assert.equal(currentAlertResult(null,key),null)
})
