/**
 * 工单 05（下）-2：Fastify 5 异步文档入库（HTTP 202 + Idempotency-Key）与任务状态查询路由
 *
 * 【在整条系统数据流中的位置（非常轻，约 45 行代码，直接把你刚写好的 ingestQueue 暴露成 HTTP 接口！）】
 *   客户端发 POST /v1/documents/async（带可选头 Idempotency-Key）
 *   -> Zod 校验请求体 -> 调 opts.ingestQueue.enqueue(payload, idempotencyKey)
 *   -> 10ms 内返回 HTTP 202 Accepted + { jobId, status, deduplicated }
 *   客户端轮询 GET /v1/jobs/:jobId
 *   -> 调 opts.ingestQueue.getJob(jobId) -> 不存在返 404，存在返 200 + JobRecord
 *
 * 【完整真实 HTTP 请求 / 响应示例】
 * - 请求 1：
 *   POST /v1/documents/async
 *   Headers: { "Content-Type": "application/json", "Idempotency-Key": "upload-001" }
 *   Body:    { "docId": "hr-2026", "content": "杭州出差住宿限额480元", "metadata": { "source": "hr.md" } }
 * - 响应 1（HTTP 202）：
 *   { "jobId": "b7c1...", "status": "queued", "deduplicated": false }
 *
 * - 请求 2（同一 Idempotency-Key 重复提交）：
 *   响应 2（HTTP 202）：
 *   { "jobId": "b7c1...", "status": "queued", "deduplicated": true }
 *
 * - 请求 3：GET /v1/jobs/b7c1...
 *   响应 3（HTTP 200）：
 *   { "jobId": "b7c1...", "status": "completed", "docId": "hr-2026", "chunkCount": 3, "updatedAt": "..." }
 *   （若 jobId 不存在 -> HTTP 404：{ "error": "Job not found", "requestId": "req-1" }）
 *
 * 【统一锁定的导出类型与契约（严禁使用 any，不包 fp）】
 * 1. 请求体 Zod Schema（AsyncIngestBodySchema）：
 *    - docId: z.string().trim().min(1)
 *    - content: z.string().trim().min(1)
 *    - metadata: z.record(z.string(), z.unknown()).optional()
 *      （说明：z.record(keySchema, valueSchema) 在 Zod v4 用来校验任意键值的字典对象 Record<string, unknown>）
 *
 * 2. 导出插件选项类型：
 *    export type DocumentRoutesOptions = {
 *      ingestQueue: IngestQueue;
 *    };
 *
 * 3. 导出路由插件：
 *    export const documentRoutes: FastifyPluginAsync<DocumentRoutesOptions>
 *    - POST /v1/documents/async：
 *      - safeParse 校验失败 -> return reply.status(400).send({ error: z.prettifyError(parsed.error), requestId: request.id })
 *      - 从 request.headers['idempotency-key'] 取出请求头（Node/Fastify 会自动把所有请求头名转成小写！注意其类型可能是 string | string[] | undefined，仅当 typeof rawHeader === 'string' && rawHeader.trim().length > 0 时取 rawHeader.trim()）
 *      - 调用 const result = await opts.ingestQueue.enqueue(parsed.data, idempotencyKey)
 *      - return reply.status(202).send(result)
 *    - GET /v1/jobs/:jobId：
 *      - 取路由参数：const { jobId } = request.params as { jobId: string }
 *      - const job = await opts.ingestQueue.getJob(jobId)
 *      - 若 !job -> return reply.status(404).send({ error: 'Job not found', requestId: request.id })
 *      - 否则 return reply.status(200).send(job)
 *
 * 4. 别忘了同步微调 src/server.ts（只加 2 行！）：
 *    - 给 buildServer 第 2 参数 deps 增加可选字段：ingestQueue?: IngestQueue
 *    - 若 deps?.ingestQueue 存在，则注册：app.register(documentRoutes, { ingestQueue: deps.ingestQueue });
 */

// TODO: 这份路由非常轻量清爽，直接开敲，20 分钟内让工单 05 全线封板！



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