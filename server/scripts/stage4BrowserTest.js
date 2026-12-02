// Local-only browser test launcher. Never modifies .env or the existing database.
require('dotenv').config()
const assert = require('node:assert/strict')
const { randomBytes, createHash } = require('node:crypto')
const net = require('node:net')
const mongoose = require('mongoose')
const uri = process.env.MONGODB_URI
const marker = 'stage4_browser_marker'
const validName = name => /^hydrogen_it_[a-f0-9]{16}$/.test(name || '')
function isolatedUri(name) {
  assert.ok(validName(name), 'Invalid isolated database name')
  assert.ok(uri && /^mongodb(?:\+srv)?:\/\//.test(uri), 'MONGODB_URI missing or invalid')
  const match = uri.match(/^(mongodb(?:\+srv)?:\/\/[^/?#]+)(?:\/[^?#]*)?(\?[^#]*)?$/)
  assert.ok(match, 'Unsupported MongoDB URI format; refusing to start')
  return match[1] + '/' + name + (match[2] || '')
}
async function checkPort() {
  await new Promise((resolve,reject) => {
    const probe = net.createServer()
    probe.once('error', () => reject(new Error('Port 5000 is occupied; stop the existing backend first')))
    probe.listen(5000, () => probe.close(resolve))
  })
}
async function start() {
  await checkPort()
  const name = 'hydrogen_it_' + randomBytes(8).toString('hex')
  const target = isolatedUri(name)
  const client = new mongoose.mongo.MongoClient(target)
  try {
    await client.connect()
    assert.equal(client.db().databaseName, name, 'Isolated URI default database mismatch')
    const db = client.db(name)
    assert.equal((await db.listCollections({}, {nameOnly:true}).toArray()).length,0)
    await db.collection(marker).insertOne({ kind:'stage4-browser', database:name, createdAt:new Date() })
  } finally { await client.close() }
  process.env.MONGODB_URI = target
  process.env.PORT = '5000'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  console.log('ISOLATED BROWSER DATABASE: ' + name)
  console.log('Use a private browser window; log in normally with Google. Do not start the ordinary backend in parallel.')
  require('../server')
}
async function seed(name) {
  const target = isolatedUri(name)
  const client = new mongoose.mongo.MongoClient(target)
  try {
    await client.connect()
    assert.equal(client.db().databaseName, name, 'Isolated URI default database mismatch')
    const db = client.db(name)
    assert.ok(await db.collection(marker).findOne({kind:'stage4-browser',database:name}), 'Browser-test marker missing')
    const users = await db.collection('users').find({}, {projection:{_id:1}}).limit(2).toArray()
    assert.equal(users.length,1,'Log in to isolated website with exactly one account first')
    const userId = users[0]._id
    assert.equal(await db.collection('waterbodies').countDocuments({}),0,'Seed requires empty water bodies; do not rerun')
    const now = new Date()
    const bodyId = new mongoose.Types.ObjectId(), otherId = new mongoose.Types.ObjectId()
    const deviceId = 'stage4-glob-' + name.slice(-16)
    const credential = randomBytes(32).toString('hex')
    const credentialHash = createHash('sha256').update(credential).digest('hex')
    await db.collection('waterbodies').insertMany([
      {_id:bodyId,userId,name:'Stage 4 Test Pond',waterType:'Pond',monitoringLimits:{temperature:{enabled:true,min:20,max:30},pH:{enabled:true,min:6,max:8},tds:{enabled:true,min:200,max:500}},monitoringLimitsVersion:0,createdAt:now,updatedAt:now},
      {_id:otherId,userId,name:'Stage 4 Empty Pond',waterType:'Pond',createdAt:now,updatedAt:now}
    ])
    await db.collection('devices').insertOne({deviceId,credentialHash,waterBodyId:bodyId,status:'offline',createdAt:now,updatedAt:now})
    await db.collection('readings').insertOne({deviceId,waterBodyId:bodyId,temperature:24,pH:7,tds:350,recordedAt:now,createdAt:now,updatedAt:now})
    // History-only synthetic resolved alerts support browser pagination checks.
    const rows = Array.from({length:21},(_,i)=>{
      const at = new Date(now.getTime()-(i+1)*60000)
      return {userId,waterBodyId:bodyId,deviceId,parameter:'waterLevel',observedState:'low',violationDirection:'low_water',status:'resolved',resolutionReason:'water_level_normal',triggeredAt:at,lastObservedAt:at,resolvedAt:new Date(at.getTime()+1000),dataSource:'real',simulationSessionId:null,createdAt:at,updatedAt:at}
    })
    await db.collection('alerts').insertMany(rows)
    console.log('Seeded isolated browser test: two ponds, one device, one legacy reading, 21 resolved historical water alerts.')
    console.log('Synthetic device ID: ' + deviceId)
    console.log('One-time synthetic device key (keep local; do not share): ' + credential)
  } finally { await client.close() }
}
async function run() {
  assert.notEqual(process.env.NODE_ENV,'production','Do not run in production')
  const [command,name] = process.argv.slice(2)
  if(command==='start') return start()
  if(command==='seed') return seed(name)
  throw new Error('Usage: node scripts/stage4BrowserTest.js start OR seed <isolated database name>')
}
run().catch(error=>{
  console.error('Browser test setup failed: '+String(error.message || error).replace(/mongodb(?:\+srv)?:\/\/\S+/gi,'[REDACTED URI]'))
  process.exitCode=1
})
