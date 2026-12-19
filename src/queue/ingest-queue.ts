/**
 * 工单 05（上）：Redis Stream 异步文档入库队列 + Idempotency-Key 幂等防重 + 崩溃自愈（XAUTOCLAIM）
 *
 * 【在整条系统数据流中的位置（上游 -> 下游自然顺序）】
 *   用户上传大文档 -> POST /v1/documents/async（带可选请求头 Idempotency-Key）
 *   -> 本文件 queue.enqueue(payload, idempotencyKey)
 *        ① 若带 idempotencyKey，用 Redis SET NX EX 原子抢锁防重复提交；
 *        ② 写入任务初始状态 JSON（status: 'queued'）并 XADD 推入 Redis Stream；
 *        ③ 10ms 内立刻返回 { jobId, status: 'queued', deduplicated }（接口返 HTTP 202 Accepted！）
 *   -> 后台 Worker 调 queue.processOnce(consumerName, handler) 消费新任务，完成后更新状态并 XACK；
 *   -> 另一个健康 Worker 定时调 queue.reclaimStale(consumerName, minIdleMs, handler) 用 XAUTOCLAIM 抢回崩溃 Worker 留下的 PEL 僵尸任务！
 *
 * 【完整真实入参 / 出参 JSON 示例（先看清数据结构，再思考逻辑）】
 * - 入队入参 enqueue(payload, idempotencyKey)：
 *   payload        = { "docId": "hr-2026", "content": "报销超过5000元须VP审批...", "metadata": { "source": "hr.md" } }
 *   idempotencyKey = "req-uuid-001"
 *
 * - 第 1 次入队出参（首次抢锁成功）：
 *   { "jobId": "b7c1...", "status": "queued", "deduplicated": false }
 *
 * - 第 2 次相同 idempotencyKey 连点出参（拦截重复入队，直接返回旧任务！）：
 *   { "jobId": "b7c1...", "status": "queued", "deduplicated": true }
 *
 * - getJob(jobId) 查到的任务状态记录（存在 Redis key `${keyPrefix}:job:${jobId}` 里）：
 *   { "jobId": "b7c1...", "status": "completed", "docId": "hr-2026", "chunkCount": 12, "updatedAt": "2026-12-13T04:30:00.000Z" }
 *
 * - Redis XREADGROUP / XAUTOCLAIM 返回的一条原始消息长相：
 *   ["1734060000000-0", ["jobId", "b7c1...", "payload", "{\"docId\":\"hr-2026\",...}"]]
 *   （提示：右侧是扁平数组 [键0, 值0, 键1, 值1]，步长 i += 2 就能转成普通对象 Record<string, string>！）
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，绝不换名，严禁使用 any）】
 * 1. 导出类型 IngestJobPayload：
 *    {
 *      docId: string;
 *      content: string;
 *      metadata?: Record<string, unknown>;
 *    }
 *
 * 2. 导出类型 JobRecord：
 *    {
 *      jobId: string;
 *      status: 'queued' | 'processing' | 'completed' | 'failed';
 *      docId: string;
 *      chunkCount?: number;
 *      error?: string;
 *      updatedAt: string;
 *    }
 *
 * 3. 导出类型 EnqueueResult：
 *    {
 *      jobId: string;
 *      status: JobRecord['status'];
 *      deduplicated: boolean;
 *    }
 *
 * 4. 导出类型 IngestJobHandler = (payload: IngestJobPayload) => Promise<{ chunkCount: number }>;
 *
 * 5. 导出类型 IngestQueueOptions：
 *    {
 *      streamKey?: string;    // Stream 键名，默认 'rag:ingest:stream'
 *      groupName?: string;    // 消费组名，默认 'rag-workers'
 *      keyPrefix?: string;    // 状态键/幂等键前缀，默认 'rag:ingest'
 *      jobTtlSec?: number;    // 任务状态保存秒数，默认 86400（24小时）
 *      idempTtlSec?: number;  // 幂等键保存秒数，默认 86400（24小时）
 *    }
 *
 * 6. 导出类型 IngestQueue：
 *    {
 *      ensureGroup: () => Promise<void>;
 *      enqueue: (payload: IngestJobPayload, idempotencyKey?: string) => Promise<EnqueueResult>;
 *      getJob: (jobId: string) => Promise<JobRecord | null>;
 *      processOnce: (consumerName: string, handler: IngestJobHandler, opts?: { blockMs?: number; count?: number }) => Promise<number>;
 *      reclaimStale: (consumerName: string, minIdleMs: number, handler: IngestJobHandler, count?: number) => Promise<number>;
 *    }
 *
 * 7. 导出工厂函数：
 *    createIngestQueue(redis: Redis, opts?: IngestQueueOptions): IngestQueue
 *    （导入 Redis 类型：import type { Redis } from 'ioredis'；生成 jobId 可用 node:crypto 的 randomUUID()：Node 内置生成标准 UUID v4 字符串的方法）
 *
 * 【产品需求与边界要求】
 * - ensureGroup()：
 *   - 执行 redis.xgroup('CREATE', streamKey, groupName, '0', 'MKSTREAM')；
 *   - 若报错信息包含 'BUSYGROUP'（消费组已存在），静默忽略，否则继续抛出。
 * - enqueue(payload, idempotencyKey?)：                  
 *   - 校验 payload.docId 非空、payload.content 非空，否则抛 RangeError；
 *   - 生成新的 jobId = randomUUID()；
 *   - 若传入非空 idempotencyKey：先执行原子抢锁 redis.set(`${keyPrefix}:idemp:${idempotencyKey}`, jobId, 'EX', idempTtlSec, 'NX')；
 *     - 若返回 null（说明已有同 key 请求）：用 redis.get(...) 查出已存的 oldJobId，再用 getJob(oldJobId) 拿到当前状态（查不到则兜底 'queued'），直接返回 { jobId: oldJobId, status, deduplicated: true }，绝不重复 XADD！
 *   - 首次入队：
 *     - 保存初始 JobRecord（status: 'queued', docId: payload.docId, updatedAt: new Date().toISOString()）到 `${keyPrefix}:job:${jobId}`（带 EX jobTtlSec）；
 *     - 调 redis.xadd(streamKey, 'MAXLEN', '~', 10000, '*', 'jobId', jobId, 'payload', JSON.stringify(payload))；
 *     - 返回 { jobId, status: 'queued', deduplicated: false }。
 * - getJob(jobId)：
 *   - 从 `${keyPrefix}:job:${jobId}` 读取 JSON 字符串，不存在返回 null，存在则返回 JSON.parse 后的 JobRecord。
 * - processOnce(consumerName, handler, opts = {})：
 *   - blockMs 默认 100，count 默认 1；
 *   - 调 redis.xreadgroup('GROUP', groupName, consumerName, 'COUNT', count, 'BLOCK', blockMs, 'STREAMS', streamKey, '>') 拉新消息；
 *   - 若无消息返回 0；若有消息，逐条执行通用单条处理逻辑并返回本次处理的条数：
 *     - 先更新 JobRecord 为 status: 'processing'；
 *     - 调用 await handler(payload)：
 *       - 成功 -> 更新状态为 'completed'（带上 chunkCount）并执行 redis.xack(streamKey, groupName, msgId)；
 *       - 失败 -> 更新状态为 'failed'（带上 error: err instanceof Error ? err.message : String(err)）并执行 redis.xack(streamKey, groupName, msgId)（防止毒丸消息无限阻塞队列）。
 * - reclaimStale(consumerName, minIdleMs, handler, count = 10)：
 *   - 调 redis.xautoclaim(streamKey, groupName, consumerName, minIdleMs, '0-0', 'COUNT', count)；
 *   - 返回值第 2 项（下标 1）是抢回来的消息数组 entries（过滤掉可能为 null 的已删除占位条目），复用上面的单条处理逻辑逐条执行并 XACK，返回实际处理条数。
 */

// TODO: 先用 4 句纯中文白话把你的实现思路发给导师审核，通过后再在这里开始编码

import { randomUUID } from 'crypto';
import type {Redis} from 'ioredis' ;
import Stream from 'stream';

//输入消息的格式 ，需要处理的任务
export type IngestJobPayload = {
     docId : string ;
     content : string ;
     metadata ?: Record<string, unknown> ;
};


//任务记录 用于用户查询 
export type JobRecord = {
     jobId : string ;
     status : 'queued' | 'processing' | 'completed' | 'failed' ;
     docId :  string ;
     chunkCount ?: number ;
     error ?: string ;
     updatedAt : string ;
};

//放入任务队列的返回格式
export type EnqueueResult = {
     jobId : string ;
     status : JobRecord['status'] ;
     deduplicated : boolean ;
};


// 处理函数的插座格式 （函数能随意更换业务）
export type IngestJobHandler =  (payload : IngestJobPayload) => Promise<{ chunkCount: number}> ;

//消费组配置
export type IngestQueueOptions = {
     streamKey ?: string  ;
     groupName ?: string  ;
     keyPrefix ?:  string ;
     jobTtlSec ?: number ;
     idempTtlSec ?: number ;
}

// 工厂函数需要返回的函数 
export type IngestQueue = {
     ensureGroup : () => Promise<void> ;
     enqueue : (payload: IngestJobPayload, idempotencyKey ?: string) => Promise<EnqueueResult> ;
     getJob : (jobId : string) => Promise<JobRecord | null> ;
     processOnce : (consumerName : string , handler : IngestJobHandler,opts ?: { blockMs ?: number; count ?: number}) => Promise<number> ;
     reclaimStale : (consumerName : string, minIdleMs : number , handler : IngestJobHandler,count ?: number) => Promise<number> ;
};

export function  createIngestQueue(redis : Redis , opts ?: IngestQueueOptions ) : IngestQueue {


//  * - ensureGroup()：
//  *   - 执行 redis.xgroup('CREATE', streamKey, groupName, '0', 'MKSTREAM')；
//  *   - 若报错信息包含 'BUSYGROUP'（消费组已存在），静默忽略，否则继续抛出。

//1.创造消费组
        async function ensureGroup() : Promise<void> {

            const streamKey = opts?.streamKey ?? 'rag:ingest:stream';
            const groupName = opts?.groupName ?? 'rag-workers';
            try {
               await redis.xgroup( 'CREATE',streamKey ,groupName ,'0','MKSTREAM') ;
            }catch(err ){
                if( !(err instanceof Error&& err.message.includes('BUSYGROUP'))){
                        throw err ;
                }
            }
            
             
        
        } ;


//  * - enqueue(payload, idempotencyKey?)：                  
//  *   - 校验 payload.docId 非空、payload.content 非空，否则抛 RangeError；
//  *   - 生成新的 jobId = randomUUID()；
//  *   - 若传入非空 idempotencyKey：先执行原子抢锁 redis.set(`${keyPrefix}:idemp:${idempotencyKey}`, jobId, 'EX', idempTtlSec, 'NX')；
//  *     - 若返回 null（说明已有同 key 请求）：用 redis.get(...) 查出已存的 oldJobId，再用 getJob(oldJobId) 拿到当前状态（查不到则兜底 'queued'），直接返回 { jobId: oldJobId, status, deduplicated: true }，绝不重复 XADD！
//  *   - 首次入队：
//  *     - 保存初始 JobRecord（status: 'queued', docId: payload.docId, updatedAt: new Date().toISOString()）到 `${keyPrefix}:job:${jobId}`（带 EX jobTtlSec）；
//  *     - 调 redis.xadd(streamKey, 'MAXLEN', '~', 10000, '*', 'jobId', jobId, 'payload', JSON.stringify(payload))；
//  *     - 返回 { jobId, status: 'queued', deduplicated: false }。


//2.注册任务，并放到stream里并标记为PEL未完成任务，返回的消息为消息状态和id，完成情况

        async function enqueue(payload: IngestJobPayload, idempotencyKey ?: string) :Promise<EnqueueResult>{

            
              const docId = payload.docId ;
              const content = payload.content ;
              
              if(docId.trim().length === 0 ||  content.trim().length === 0 ){
                 throw new RangeError(`docId,content不能为空,  docId ：${docId} , content : ${content}`) ;
              }

              const jobId =  randomUUID() ;
              const keyPrefix = opts?.keyPrefix  ?? 'rag:ingest';
              
              const  jobTtlSec =opts?.jobTtlSec ?? 86400 ;
              if( idempotencyKey !== undefined &&  idempotencyKey.trim().length  !== 0){
                  const result = await redis.set(`${keyPrefix}:idemp:${idempotencyKey}`,jobId,'EX',idempTtlSec ,'NX' ) ;
                  if(result === null){
                     const result =  (await redis.get(`${keyPrefix}:idemp:${idempotencyKey}`)) ;
                     if(result !== null ){
                        const oldJobId = result;
                        const status = (await getJob(oldJobId))?.status ?? 'queued' ;
                        if( oldJobId !== null){
                            return {jobId: oldJobId  ,status,deduplicated: true } ;
                        }
                     }

                  }
              }
                     
                const JobRecord :JobRecord = {jobId,status:'queued' , docId : payload.docId ,updatedAt : new Date().toISOString()} ;
                await redis.set(`${keyPrefix}:job:${jobId}`, JSON.stringify(JobRecord) ,'EX' ,jobTtlSec) ;
                const streamKey = opts?.streamKey ?? 'rag:ingest:stream';
                await redis.xadd (streamKey,'MAXLEN','~' , 10000 ,'*','jobId',jobId,'payload',JSON.stringify(payload)) ;

             
              return {jobId , status : 'queued' ,deduplicated : false} ;
        }


        
//  * - getJob(jobId)：
//  *   - 从 `${keyPrefix}:job:${jobId}` 读取 JSON 字符串，不存在返回 null，存在则返回 JSON.parse 后的 JobRecord。

//获取任务获取中的JSON记录


        async function  getJob(jobId : string) : Promise<JobRecord | null> {
               const keyPrefix = opts?.keyPrefix ??  'rag:ingest' ;
               const  JobRecord =  await redis.get(`${keyPrefix}:job:${jobId}`) ;
               if(JobRecord === null ){
                    return null ;
               }else{
                    return JSON.parse(JobRecord) ;
               }
        };


// 创造消费者并拿取任务信息， 并ACK
         const groupName = opts?.groupName  ?? 'rag-workers';
         const streamKey = opts?.streamKey ??  'rag:ingest:stream' ;
         const keyPrefix = opts?.keyPrefix ?? 'rag:ingest' ;
         const idempTtlSec = opts?.idempTtlSec ??  86400 ;
        type StreamEntry = [msgId : string ,fields : string[]] ;

        function  parseStreamFields(fields : string[]): Record<string,string>{
                     const record : Record<string,string>  ={} ;
                     for(let i = 0 ; i + 1 < fields.length ; i+=2){
                          
                          const key =fields[i];
                          const value = fields[i+1] ;
                          if(key !== undefined && value !== undefined){
                              record[key] = value ;
                          }
                     }

                     return record ;
        }


        async function handleEntry(entry : StreamEntry[] , handler:IngestJobHandler) : Promise<void> {
                        
            
                   for(const [msgId,fields] of entry) {
            
                        if( fields !== undefined ){
                            const record = parseStreamFields(fields);
                            const jobId = record?.jobId ;
                            const payload = record?.payload;
                            let JobRecord =JSON.parse(await redis.get(`${keyPrefix}:job:${jobId}`) ?? "");
                            JobRecord.status = 'processing' ;
                            await redis.set(`${keyPrefix}:job:${jobId}`,JSON.stringify(JobRecord) ,'EX' ,idempTtlSec ) ;
                        
                            if(payload !== undefined){
                                try{
                                   const {chunkCount} =await handler(JSON.parse(payload)) ;
                                   JobRecord.status =  'completed';
                                   JobRecord.chunkCount = chunkCount ;
                                   await redis.set(`${keyPrefix}:job:${jobId}`,JSON.stringify(JobRecord) ,'EX' ,idempTtlSec ) ;
                                   await redis.xack(streamKey,groupName,msgId);
                                }catch(err){
                                   JobRecord.status =  'failed';
                                   JobRecord.error = err instanceof Error ? err.message : String(err) ;
                                   await redis.set(`${keyPrefix}:job:${jobId}`,JSON.stringify(JobRecord) ,'EX' ,idempTtlSec ) ;
                                   await redis.xack(streamKey,groupName,msgId) ;
                                } 
                            }
                        }
                     }
            
         }
         async function  processOnce(consumerName : string , handler : IngestJobHandler,opts ?: { blockMs ?:number , count ?: number}):Promise<number>{
               const blockMs = opts?.blockMs ?? 100 ;
               const count = opts?.count ?? 1 ;



               type StreamEntry = [msgId : string ,fields : string[]] ;
               
               if( blockMs <= 0 || count <= 0 ){
                   throw new RangeError (`blockMs,count 不符合要求，blockMs: ${blockMs} ,count : ${count}`) ;
               }
               const result =  await redis.xreadgroup('GROUP',groupName ,consumerName ,'COUNT',count , 'BLOCK',blockMs,'STREAMS' ,streamKey,'>') as Array<[string,StreamEntry[]]> | null;
               const message = result?.[0]?.[1] ?? [] ;
               if(message.length === 0) {
                    return 0 ;
               }else {
                       await  handleEntry(message,handler) ;
                       return message.length ;
               }
         }










//  * - reclaimStale(consumerName, minIdleMs, handler, count = 10)： 
//  *   - 调 redis.xautoclaim(streamKey, groupName, consumerName, minIdleMs, '0-0', 'COUNT', count)；
//  *   - 返回值第 2 项（下标 1）是抢回来的消息数组 entries（过滤掉可能为 null 的已删除占位条目），复用上面的单条处理逻辑逐条执行并 XACK，返回实际处理条数。

//维护函数，如果一个消息处理时间过长就把消息抢过来交给另一个消费者重新执行处理函数


       async function reclaimStale(consumerName : string, minIdleMs : number , handler : IngestJobHandler,count:number = 10):Promise<number> {
                const groupName = opts?.groupName  ?? 'rag-workers';
                const streamKey = opts?.streamKey ??  'rag:ingest:stream' ;

                if(!Number.isFinite(count) || count <= 0){
                    throw new RangeError(`count 不符合规范，count ： ${count}`);
                }
                
                type StreamEntry = [msgId : string ,fields : string[]] ;
                const result = await redis.xautoclaim(streamKey,groupName,consumerName,minIdleMs,'0-0','COUNT',count) as [string,Array<StreamEntry|null>];
                const message = result?.[1] ?? [] ;
                if( message !== null ){
                        if(message.length === 0) {
                            return 0 ;
                        }else {
                            await  handleEntry(message as Array<StreamEntry>,handler) ;
                            
                        }

                      return message.length ;    

                }

                return 0  ;


         }



         return {ensureGroup,enqueue,getJob,processOnce ,reclaimStale } ;






}
