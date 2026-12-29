/** POST /v1/documents/async 与 GET /v1/jobs/:jobId 异步文档入库路由。 */




import {z} from 'zod' ;
import type { IngestQueue } from '../queue/ingest-queue.ts';
import type { FastifyPluginAsync } from 'fastify';


//定义请求体类型
export const  AsyncIngestBodySchema = z.object({
       docId : z.string().trim().min(1) ,
       content : z.string().trim().min(1) ,
       metadata : z.record(z.string(),z.unknown()).optional(), 
});

//导入异步队列函数插座
export type DocumentRoutesOptions = {
     ingestQueue : IngestQueue ;
}


//路由插件
export const documentRoutes : FastifyPluginAsync<DocumentRoutesOptions>  = async (fastify,opts) => {
        //大文件异步入库
        fastify.post('/v1/documents/async',async (request,reply)=>{
               const  parsed = AsyncIngestBodySchema.safeParse(request.body);
               if(!parsed.success){
                 return reply.status(400).send({error:z.prettifyError(parsed.error),requestId : request.id})
               }
               const rawHeader =    request.headers['idempotency-key'] ;
               const  idempotencyKey =  typeof rawHeader === 'string' && rawHeader.trim().length > 0 ? rawHeader.trim() : undefined;
               const result = await opts.ingestQueue.enqueue(parsed.data,idempotencyKey) ;
               return reply.status(202).send(result) ;

        });
          
        fastify.get('/v1/jobs/:jobId' ,async(request,reply)=>{
              const {jobId} = request.params as { jobId : string} ;
              const job = await opts.ingestQueue.getJob(jobId) ;
              if(!job) return reply.status(404).send({error: 'Job not found', requestId: request.id});
              return reply.status(200).send(job) ;
        })
}