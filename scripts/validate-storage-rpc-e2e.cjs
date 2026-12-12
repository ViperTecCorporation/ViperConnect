/* Public RPC wrapper + real broker + owner handler + real SQLite/Valkey fixtures.
 * Only the configuration reader is injected, to avoid app bootstrap/subscriber
 * maintenance or credentials. No socket, SDK connection or real session exists. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {randomUUID}=require('node:crypto'),{tmpdir}=require('node:os')
const root=fs.mkdtempSync(path.join(tmpdir(),'viper-rpc-owner-'))
const namespace='rpc_e2e_'+randomUUID().replace(/-/g,'')
Object.assign(process.env,{AMQP_URL:'amqp://rpc_lab:synthetic-test-only@127.0.0.1:5675',REDIS_URL:'redis://127.0.0.1:16385',UNOAPI_QUEUE_NAME:namespace,UNOAPI_EXCHANGE_NAME:namespace,UNOAPI_SERVER_NAME:'rpc_lab_owner',UNOAPI_STORAGE_WORKER_ID:'rpc_lab_owner',UNOAPI_PROCESS_ROLE:'worker',UNOAPI_STORAGE_SYNTHETIC_ONLY:'true',SESSION_STORAGE_ROOT:root,BASE_STORE:root,CONSUMER_TIMEOUT_MS:'500',UNO_LOG_LEVEL:'fatal',NODE_ENV:'test'})
const {createClient}=require('@redis/client'),{connect}=require('amqplib')
const database=require('../dist/src/services/session_storage/database')
const redis=createClient({url:process.env.REDIS_URL})
const configModule=require('../dist/src/services/config_redis')
let configReads=0
configModule.getConfigRedis=async phone=>{configReads++;const value=await redis.get(namespace+':'+phone);assert.ok(value);return JSON.parse(value)}
const amqp=require('../dist/src/amqp')
const {sessionStorageRpc,handleSessionStorageRequest}=require('../dist/src/services/session_storage/rpc')
const {StorageRpcOutcomeUnknown}=require('../dist/src/services/session_storage/rpc_outcome_unknown')
let worker,channel,rootConnection;const queues=[],tags=[],redisKeys=[]
const phone='999123456789',other='999123456788',owner='rpc_lab_owner'
const fixture=p=>({server:owner,provider:'zapo',useRedis:true,baseStore:root,sessionStorage:{backend:'sqlite',storageId:randomUUID(),owner,generation:1,state:'active',fixture:true}})
const configs=new Map([[phone,fixture(phone)],[other,fixture(other)]])
const exchange=namespace+'.brigde'
async function main(){
 await redis.connect();worker=await connect(process.env.AMQP_URL);worker.on('error',()=>{});channel=await worker.createChannel();await channel.prefetch(1)
 for(const [p,c]of configs){const key=namespace+':'+p;redisKeys.push(key);await redis.set(key,JSON.stringify(c));database.openSessionDatabase(p,c,{create:true})}
 for(const identity of [false,true]){
  const q=namespace+'.session-storage.'+owner+(identity?'.identity':'')
  await amqp.amqpGetQueue(exchange,q,'',{type:'direct',prefetch:1});queues.push(q,q+'.dead',q+'.delayed')
  await channel.bindQueue(q,exchange,q)
  const consumer=await channel.consume(q,async message=>{
   if(!message)return
   try{
    const data=JSON.parse(message.content.toString())
    if(data.operation==='data.setKey'&&data.args[0]==='uncertain')await new Promise(r=>setTimeout(r,1000))
    const result=await handleSessionStorageRequest(data)
    channel.sendToQueue(message.properties.replyTo,Buffer.from(JSON.stringify({ok:true,result})),{correlationId:message.properties.correlationId});channel.ack(message)
   }catch(error){console.error(error);process.exitCode=1;channel.nack(message,false,false)}
  });tags.push(consumer.consumerTag)
 }
 rootConnection=await amqp.amqpConnect()
 const c=configs.get(phone),d=configs.get(other)
 for(let i=0;i<50;i++){
  await sessionStorageRpc(phone,c,'data.setUnoId',['provider-'+i,'public-'+i])
  assert.equal(await sessionStorageRpc(phone,c,'data.loadUnoId',['provider-'+i]),'public-'+i)
 }
 assert.equal(await sessionStorageRpc(other,d,'data.loadUnoId',['provider-1']),undefined)
 const pending=await Promise.all(Array.from({length:50},()=>sessionStorageRpc(phone,c,'data.loadUnoId',['provider-1'])))
 assert.ok(pending.every(x=>x==='public-1'))
 await redis.set(namespace+':'+phone,JSON.stringify({...c,sessionStorage:{...c.sessionStorage,generation:2}}))
 await assert.rejects(sessionStorageRpc(phone,c,'data.loadUnoId',['provider-1']),e=>e.title==='session_storage_generation_changed')
 await redis.set(namespace+':'+phone,JSON.stringify({...c,sessionStorage:{...c.sessionStorage,owner:'foreign'}}))
 await assert.rejects(sessionStorageRpc(phone,c,'data.loadUnoId',['provider-1']),e=>e.title==='session_storage_wrong_owner')
 await redis.set(namespace+':'+phone,JSON.stringify(c))
 const before=configReads
 const expired=await amqp.amqpRpc(exchange,namespace+'.session-storage.'+owner,'',{phone,generation:1,operation:'data.loadUnoId',args:[],requestedAt:1,deadlineAt:15001},{type:'direct',timeoutMs:1000,maxRetries:0})
 assert.equal(expired.storageError,'session_storage_request_expired');assert.equal(configReads,before)
 await assert.rejects(sessionStorageRpc(phone,c,'data.setKey',['uncertain',{id:'accepted-once'}]),e=>e instanceof StorageRpcOutcomeUnknown&&e.resultUncertain)
 await new Promise(r=>setTimeout(r,1200))
 assert.deepEqual(await sessionStorageRpc(phone,c,'data.loadKey',['uncertain']),{id:'accepted-once'})
 const diagnostics=amqp.amqpRpcDiagnostics()
 assert.equal(diagnostics.pending,0);assert.equal(diagnostics.replyQueuesCreated,1)
 const {ProcessResourceSampler}=require('../dist/src/services/resource_metrics/sampler')
 const {ResourceMetricsStore}=require('../dist/src/services/resource_metrics/store')
 const sample=await new ProcessResourceSampler('worker',[root],'synthetic-worker').sample()
 const metricStore=new ResourceMetricsStore(redis,namespace);await metricStore.save(sample)
 assert.equal((await metricStore.samples())[0].workload.rpc.replyQueuesCreated,1)
 assert.equal((await metricStore.buffer(sample.id))[0].workload,undefined)
 redisKeys.push(metricStore.prefix+'latest:'+sample.id,metricStore.prefix+'nodes',metricStore.prefix+'buffer:'+sample.id)
 console.log(JSON.stringify({integration:'passed',actualPublicRpc:true,actualOwnerHandler:true,realSqlite:true,realValkeyFixtureConfig:true,scopedConfigInjection:true,realSessions:false,orderedWrites:50,coalescedConcurrentReads:50,scopeGenerationOwnerDeadlines:'passed',uncertainWriteReconciled:true,resourceBufferWithoutDiagnosticCopies:true,diagnostics}))
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
 for(const tag of tags)await channel?.cancel(tag).catch(()=>{})
 for(const q of queues)await channel?.deleteQueue(q).catch(()=>{})
 for(const x of [exchange,exchange+'.dead',exchange+'.delayed'])await channel?.deleteExchange(x).catch(()=>{})
 await amqp.closeAmqpRpc().catch(()=>{});await rootConnection?.close().catch(()=>{});await worker?.close().catch(()=>{})
 if(redis.isOpen){if(redisKeys.length)await redis.del(redisKeys);await redis.quit()}
 database.closeAllSessionDatabases();assert.equal(path.dirname(root),path.resolve(tmpdir()));fs.rmSync(root,{recursive:true,force:true})
})
