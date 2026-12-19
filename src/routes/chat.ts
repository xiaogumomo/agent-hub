/**
 * 工单 02 - 文件 3/3：Fastify 5 SSE 流式对话路由插件（含 reply.hijack() 与断连 AbortController 级联取消）
 *
 * 请你自己编写全部 Schema、类型与路由插件（不包 fp！严禁使用 any）：
 *
 * 1. 定义请求体 Zod Schema（ChatStreamBodySchema）：
 *    - messages: 至少 1 条消息的数组，每条为 { role: z.enum(['system', 'user', 'assistant']), content: z.string().min(1) }
 *    - temperature: z.number().min(0).max(2).optional()
 *    - maxTokens: z.number().int().min(1).max(8192).optional()
 *
 * 2. 定义插件选项类型并导出路由插件函数：chatRoutes
 *    - 导出类型：ChatRoutesOptions = { streamChat?: typeof streamDeepSeekChat }
 *    - 导出插件：chatRoutes: FastifyPluginAsync<ChatRoutesOptions>
 *    - 在插件内注册路由：POST /v1//stream
 *
 * 3. POST /v1/chat/stream 执行步骤（严格对照 C1-1 讲义第四章第 2 节 & 模块 7 速查手册第 15 项）：
 *    (1) 先用 ChatStreamBodySchema.safeParse(request.body) 校验请求体：
 *        - 校验失败时（此时尚未 hijack！）：直接 return reply.status(400).send({ error: z.prettifyError(parsed.error), requestId: request.id })
 *    (2) 创建遥控器：const controller = new AbortController();
 *    (3) 监听客户端提前断连（⚠️ 严禁监听 request.raw.on('close')！）：
 *        reply.raw.on('close', () => {
 *          if (!reply.raw.writableEnded) {
 *            request.log.info('Client disconnected from SSE stream');
 *            controller.abort();
 *          }
 *        });
 *    (4) 调用 reply.hijack() 接管原生响应，并用 reply.raw.writeHead(200, { ... }) 刷出 SSE 头：
 *        - 合并 ...reply.getHeaders()
 *        - 'Content-Type': 'text/event-stream; charset=utf-8'
 *        - 'Cache-Control': 'no-cache, no-transform'
 *        - 'X-Accel-Buffering': 'no'
 *        - 'x-request-id': request.id（补回被 hijack 跳过的 onSend 头！）
 *    (5) 启动 15 秒心跳定时器写 ': ping\n\n'（可加 .unref() 防阻塞退出）；
 *    (6) try 块中调用 const streamFn = opts.streamChat ?? streamDeepSeekChat，传入 apiKey/baseUrl/model（来自 fastify.config）、messages、temperature、maxTokens、signal: controller.signal：
 *        - 收到 delta 事件 -> 写 `event: delta\ndata: ${JSON.stringify({ text: ev.text })}\n\n`
 *        - 记录 finishReason 与 usage，流循环自然结束（且未被 abort）后发收尾帧：
 *          `event: done\ndata: ${JSON.stringify({ finishReason, usage })}\n\n`
 *    (7) catch (err)：
 *        - 若 controller.signal.aborted 为 true，说明客户端主动取消，直接 return 不算报错；
 *        - 否则 request.log.error({ err }, 'Upstream LLM stream failed')，
 *          向流写入 `event: error\ndata: ${JSON.stringify({ message: 'Upstream LLM stream failed', requestId: request.id })}\n\n`（不泄露内部敏感异常文案！）
 *    (8) finally：clearInterval(heartbeat)，且 if (!reply.raw.writableEnded) reply.raw.end();
 *
 * 4. 别忘了同步微调 src/server.ts：
 *    - 给 buildServer(config: AppConfig, deps?: { streamChat?: typeof streamDeepSeekChat }) 增加可选第 2 参数 deps；
 *    - 在 buildServer 内部注册：app.register(chatRoutes, { streamChat: deps?.streamChat });
 */

// TODO: 请从这里开始编写你的 TypeScript 代码


import {z} from 'zod' ;
import type { FastifyPluginAsync } from 'fastify';
import { streamDeepSeekChat } from '../llm/deepseek-client.ts';
import type { LlmUsage } from '../llm/deepseek-client.ts';
const ChatStreamBodySchema = z.object({
    messages : z.array(z.object({
        role: z.enum(['system','user','assistant']),
        content : z.string().min(1), 
    })).min(1),
    temperature : z.number().min(0).max(2).optional(),
    maxTokens : z.number().int().min(1).max(8192).optional(),
});

export type ChatRoutesOptions ={
    streamChat ?: typeof streamDeepSeekChat | undefined 
};

export const chatRoutes : FastifyPluginAsync<ChatRoutesOptions>= async(fastify,opts)=>{
    
    fastify.post('/v1/chat/stream',async(request,reply)=>{
         const parsed = ChatStreamBodySchema.safeParse(request.body);
         if(!parsed.success){
            return reply.status(400).send({error:z.prettifyError(parsed.error),requestId:request.id});
         };

         const controller = new AbortController() ;
         
         reply.raw.on('close',()=>{
            if(!reply.raw.writableEnded){
                request.log.info('Client aborted SSE connection , cancelling upstream LLM');
                controller.abort();
            };
         });

         reply.hijack();





        for (const [key, value] of Object.entries(reply.getHeaders())) {
            if (value !== undefined) {
                reply.raw.setHeader(key, value);
            }
        }
        reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
            'x-request-id': request.id,
        });

         const heartbeat = setInterval(()=>{
             if(!reply.raw.writableEnded && !reply.raw.destroyed){
                 reply.raw.write(': ping\n\n');
             };
         },15_000).unref();

         try{
            let finishReason : string | undefined ;
            let usage : LlmUsage | undefined ;
           const streamFn = (opts.streamChat ?? streamDeepSeekChat)
           

           for await (const ev of streamFn({ apiKey: fastify.config.DEEPSEEK_API_KEY, baseUrl: fastify.config.LLM_BASE_URL, model: fastify.config.LLM_MODEL, messages: parsed.data.messages, temperature: parsed.data.temperature, maxTokens: parsed.data.maxTokens, signal: controller.signal })){
                 if(ev.type === 'delta'){
                   reply.raw.write(`event: delta\ndata: ${JSON.stringify({ text: ev.text })}\n\n`);
                 }
                 if(ev.type === 'finish'){
                    finishReason = ev.reason ;
                 };
                 if(ev.type === 'usage'){
                    usage = ev.usage ;
                 }
           }

           if(!controller.signal.aborted){
               reply.raw.write(`event: done\ndata: ${JSON.stringify({ finishReason, usage })}\n\n`);
           }
      
           
         }catch(err){
            if(controller.signal.aborted){
                 return ;
            }
            request.log.error({err},'Upstream LLM stream failed');
            reply.raw.write(`event: error\ndata: ${JSON.stringify({ message: 'Upstream LLM stream failed', requestId: request.id })}\n\n`);
         }finally{
             clearInterval(heartbeat);
             if(!reply.raw.writableEnded) reply.raw.end();
         }
    })
   
    
}
