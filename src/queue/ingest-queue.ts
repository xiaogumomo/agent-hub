/** 基于 Redis 7 Stream 消费组的异步文档入库队列：支持幂等防重与 PEL/XAUTOCLAIM 崩溃自愈。 */


import { randomUUID } from 'crypto';
import type {Redis} from 'ioredis' ;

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
