/* Isolated local RabbitMQ + real SQLite only. No app bootstrap or real sessions. */
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { performance, monitorEventLoopDelay } = require('node:perf_hooks')
const { execFileSync } = require('node:child_process')
const { connect } = require('amqplib')
const { AmqpRpcClient } = require('../dist/src/services/amqp_rpc_client')
const { SessionDatabase } = require('../dist/src/services/session_storage/database')

const url = new URL(process.env.RPC_LAB_URL || 'amqp://rpc_lab:synthetic-test-only@127.0.0.1:5675')
assert.equal(url.hostname, '127.0.0.1', 'Only an isolated loopback lab is supported')
assert.equal(url.port, '5675', 'Do not target the DEV/production broker accidentally')
assert.equal(url.username, 'rpc_lab')
const seconds = Math.max(2, Math.min(60, Number(process.env.RPC_LAB_SECONDS || 20)))
// For an RPC-only A/B, hold the SQL implementation constant in both variants.
const cacheMode = process.env.RPC_LAB_CACHE_MODE || 'paired'
assert.ok(['paired', 'legacy', 'shared'].includes(cacheMode))
const root = mkdtempSync(join(tmpdir(), 'viper-rpc-synthetic-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const percentile = (values, q) => [...values].sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length*q)-1)] || 0
const round = n => Math.round(n*100)/100
const label = `viper-rpc-lab-${randomUUID()}`
let clientConnection, workerConnection, workerChannel, clientChannel, shared
const databases = [], counts = { legacyQueues: 0, prepares: 0, committed: 0 }
const cpu = () => {
  try {
    const out = execFileSync('docker', ['exec','viper-rpc-dev-rabbit-20261212','sh','-c','cat /sys/fs/cgroup/cpu.stat'], { encoding: 'utf8' })
    return Number(/^usage_usec\s+(\d+)/m.exec(out)?.[1]) || 0
  } catch { return undefined }
}
const rpcProperties = { persistent: true, priority: 5 }

async function legacy(content) {
  const { queue } = await clientChannel.assertQueue('', { exclusive: true, autoDelete: true })
  counts.legacyQueues++
  const id = randomUUID()
  return new Promise(async (resolve, reject) => {
    let tag = ''
    const timer = setTimeout(() => reject(new Error('legacy_timeout')), 15000)
    try {
      tag = (await clientChannel.consume(queue, async message => {
        if (!message || message.properties.correlationId !== id) return
        clearTimeout(timer)
        await clientChannel.cancel(tag); await clientChannel.deleteQueue(queue)
        const reply = JSON.parse(message.content.toString())
        if (reply.ok) resolve(reply.result); else reject(new Error('legacy_remote_error'))
      }, { noAck: true })).consumerTag
      clientChannel.publish('', label, content, { ...rpcProperties, correlationId: id, replyTo: queue })
    } catch (error) { clearTimeout(timer); reject(error) }
  })
}

async function main() {
  for (let i=0;i<4;i++) {
    const db = new SessionDatabase(join(root, `synthetic-${i}.sqlite`))
    const prepare = db.native.prepare.bind(db.native)
    db.native.prepare = sql => { counts.prepares++; return prepare(sql) }
    db.transaction(() => {
      for (let k=0;k<15000;k++) db.run('INSERT INTO uno_kv(key,value,encoding) VALUES(?,?,?)', ['fixture-'+k,Buffer.alloc(512,k%255),'raw'])
    })
    databases.push(db)
  }
  clientConnection = await connect(url.toString())
  workerConnection = await connect(url.toString())
  clientConnection.on('error', () => {})
  workerConnection.on('error', () => {})
  clientChannel = await clientConnection.createConfirmChannel()
  workerChannel = await workerConnection.createChannel()
  await workerChannel.assertQueue(label, { durable: true, autoDelete: true })
  await workerChannel.prefetch(1)
  await workerChannel.consume(label, async message => {
    if (!message) return
    try {
      const data = JSON.parse(message.content.toString())
      const db = databases[data.session]
      if (data.delay) await sleep(data.delay)
      assert.equal(data.generation, 1)
      if (data.write) {
        db.putValue('written-'+data.id, 'accepted')
        counts.committed++
      } else {
        const sql = 'SELECT value FROM uno_kv WHERE key=? AND (expires_at IS NULL OR expires_at>?)'
        const value = (cacheMode === 'paired' ? data.variant : cacheMode) === 'legacy'
          ? db.native.prepare(sql).get(data.key, Date.now())?.value
          : db.getValue(data.key)
        assert.ok(value?.length === 512)
      }
      workerChannel.sendToQueue(message.properties.replyTo, Buffer.from(JSON.stringify({ ok: true, result: { id: data.id, waitMs: Date.now()-data.at } })), { correlationId: message.properties.correlationId })
      workerChannel.ack(message)
    } catch {
      workerChannel.sendToQueue(message.properties.replyTo, Buffer.from('{"ok":false,"error":{"message":"synthetic_failure"}}'), { correlationId: message.properties.correlationId })
      workerChannel.ack(message)
    }
  })
  shared = new AmqpRpcClient(async () => clientConnection)
  const request = (variant, data) => {
    const content = Buffer.from(JSON.stringify({ generation: 1, at: Date.now(), variant, ...data }))
    return variant === 'legacy' ? legacy(content) : shared.request({ exchange: '', routingKey: label, content, properties: rpcProperties, timeoutMs: 15000, scope: 'synthetic-'+data.session })
  }
  for (const variant of ['legacy','shared']) {
    for (let warm=0;warm<20;warm++) await request(variant,{ id:'warm-'+warm,session:warm%4,key:'fixture-'+warm })
    for (const rate of [10,25,50,100]) {
      const rabbitBefore = cpu(), before = process.cpuUsage(), preparedBefore=counts.prepares, createdBefore=counts.legacyQueues
      const loop=monitorEventLoopDelay({ resolution: 10 });loop.enable()
      const started=performance.now(), latencies=[], waits=[], faults={}, tasks=[]
      const n=rate*seconds, writesBefore=counts.committed
      let writes=0
      for (let i=0;i<n;i++) {
        const write=i%5===0, at=performance.now(); if (write) writes++
        const task=request(variant,{id:`${variant}-${rate}-${i}`,session:i%4,key:'fixture-'+(i*97%15000),write})
          .then(value=>{assert.equal(value.id,`${variant}-${rate}-${i}`);latencies.push(performance.now()-at);waits.push(value.waitMs)},error=>{const key=error.reason||error.name;faults[key]=(faults[key]||0)+1})
        tasks.push(task)
        const next=started+(i+1)*1000/rate; if (next>performance.now()) await sleep(next-performance.now())
      }
      await Promise.all(tasks)
      loop.disable(); const duration=performance.now()-started, node=process.cpuUsage(before), rabbitAfter=cpu()
      const q=await workerChannel.checkQueue(label)
      assert.equal(counts.committed-writesBefore,writes,'all accepted synthetic writes must be present exactly once')
      assert.equal(q.messageCount,0,'backlog must drain')
      assert.equal(Object.keys(faults).length,0,'no faults in the defined sustained load')
      if (variant==='shared' && rate===25) assert.ok(percentile(waits,.95)<500,'25 RPC/s simple work must have p95 wait <500ms')
      console.log(JSON.stringify({variant,cacheMode,rate,seconds,completed:latencies.length,faults,queueReady:q.messageCount,p95Ms:round(percentile(latencies,.95)),waitP95Ms:round(percentile(waits,.95)),nodeCpuPercent:round((node.user+node.system)/duration/10),rabbitCpuPercent:rabbitBefore===undefined||rabbitAfter===undefined?null:round((rabbitAfter-rabbitBefore)/duration/10),sqlPrepares:counts.prepares-preparedBefore,replyQueues:variant==='legacy'?counts.legacyQueues-createdBefore:shared.snapshot().replyQueuesCreated,pending:variant==='shared'?shared.snapshot().pending:0,rssMiB:round(process.memoryUsage().rss/1048576),eventLoopP99Ms:round(loop.percentile(99)/1e6)}))
    }
  }
  // Broker stays real; a slow owner causes admission pressure, not unlimited RAM.
  const burst=Array.from({length:80},(_,i)=>request('shared',{id:'burst-'+i,session:0,key:'fixture-'+i,delay:20}).then(()=>true,e=>{assert.equal(e.reason,'busy');assert.equal(e.published,false);return false}))
  const admitted=(await Promise.all(burst)).filter(Boolean).length
  assert.equal(admitted,8)
  assert.equal(shared.snapshot().pending,0)
  // Reply timeout does not replay a write which the owner can still commit.
  const before=counts.committed
  const content=Buffer.from(JSON.stringify({generation:1,session:0,id:'uncertain',variant:'shared',at:Date.now(),write:true,delay:200}))
  await assert.rejects(shared.request({exchange:'',routingKey:label,content,properties:rpcProperties,timeoutMs:50,scope:'uncertain'}),e=>e.reason==='timeout'&&e.published)
  await sleep(350)
  assert.equal(counts.committed,before+1)
  assert.equal(shared.snapshot().pending,0)
  assert.equal(shared.snapshot().replyQueuesCreated,1)
  console.log(JSON.stringify({faultChecks:'passed',hotSessionAdmitted:admitted,uncertainWriteCommittedOnce:true,shared:shared.snapshot(),cache:databases.map(db=>db.statementStats()),datasetMiB:round(4*15000*512/1048576)}))
}

main().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
  await shared?.close().catch(()=>{})
  await clientConnection?.close().catch(()=>{})
  await workerConnection?.close().catch(()=>{})
  for(const db of databases)db.close()
  assert.equal(require('node:path').dirname(root),require('node:path').resolve(tmpdir()))
  rmSync(root,{recursive:true,force:true})
})
