/**
 * 工单 03（下） - 文件 1/1：Agent 多事件 SSE 路由插件（POST /v1/agent/run）
 *
 * 本文件几乎完全复用你在 src/routes/chat.ts 写过的 SSE 劫持 + 断连取消骨架，
 * 且刻意减少新类型：只需要 1 个 2 字段的配置类型 + 1 个 Zod 请求体 Schema！
 *
 * 请你自己编写全部 import、Schema、类型与路由插件（严禁使用 any，不包 fp）：
 *
 * 1. 定义请求体 Zod Schema（AgentRunBodySchema）：
 *    - messages: 至少 1 条消息的数组，每条为 { role: z.enum(['system', 'user', 'assistant']), content: z.string().min(1) }
 *    - systemPrompt: z.string().min(1).optional()
 *    - maxSteps: z.number().int().min(1).max(12).optional()
 *    - temperature: z.number().min(0).max(2).optional()
 *    - maxTokens: z.number().int().min(1).max(8192).optional()
 *
 * 2. 定义插件选项类型并导出路由插件函数：
 *    - export type AgentRoutesOptions = {
 *        streamChat?: typeof streamDeepSeekChat;
 *        registry: ToolRegistry;
 *      }
 *    - export const agentRoutes: FastifyPluginAsync<AgentRoutesOptions>
 *    - 在插件内注册路由：POST /v1/agent/run
 *
 * 3. POST /v1/agent/run 执行步骤（与 src/routes/chat.ts 的 SSE 模板一一对应）：
 *    (1) hijack 前用 AgentRunBodySchema.safeParse(request.body) 校验请求体：
 *        - 失败直接 return reply.status(400).send({ error: z.prettifyError(parsed.error), requestId: request.id });
 *    (2) 创建遥控器 const controller = new AbortController();
 *    (3) 监听 reply.raw.on('close', ...)：若 !reply.raw.writableEnded，打 info 日志并 controller.abort()；
 *    (4) reply.hijack() -> 把 reply.getHeaders() 非 undefined 的项逐个 setHeader 到 reply.raw
 *        -> reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', 'x-request-id': request.id })；
 *    (5) 启动 15 秒心跳定时器（带 .unref()）写 ': ping\n\n'；
 *    (6) try 块中直接消费 runAgentLoop({ apiKey, baseUrl, model, messages, systemPrompt, maxSteps, temperature, maxTokens, registry: opts.registry, signal: controller.signal, streamChat: opts.streamChat })：
 *        - 每条 ev（delta / tool_call / tool_result / done）直接一行推送：
 *          reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
 *        （提示：如果 !controller.signal.aborted 再写，避免断连后多写）
 *    (7) catch (err)：
 *        - 若 controller.signal.aborted 为 true，直接 return；
 *        - 否则 request.log.error({ err }, 'Agent run failed')，
 *          向流写入 `event: error\ndata: ${JSON.stringify({ message: 'Agent run failed', requestId: request.id })}\n\n`（严禁泄露内部敏感异常文案！）；
 *    (8) finally：clearInterval(heartbeat)，且 if (!reply.raw.writableEnded) reply.raw.end();
 *
 * 4. 别忘了同步微调 src/server.ts（只需加 3 行！）：
 *    - 给 buildServer 第 2 参数 deps 增加可选字段：registry?: ToolRegistry
 *    - const registry = deps?.registry ?? createToolRegistry(createBuiltinTools());
 *    - app.register(agentRoutes, { streamChat: deps?.streamChat, registry });
 */

// TODO: 请从这里开始编写你的 TypeScript 代码


import {z} from  'zod' ;
import type { streamDeepSeekChat } from '../llm/deepseek-client.ts';
import type { ToolRegistry } from '../agent/tools.ts';
import { runAgentLoop } from '../agent/agent-loop.ts';
import type {FastifyPluginAsync} from 'fastify';

const AgentRunBodySchema = z.object({
     messages : z.array( z.object({
         role :  z.enum(['system','user','assistant']),
         content : z.string().min(1)
     })).min(1),
     systemPrompt : z.string().min(1).optional(),
     maxSteps : z.number().min(1).max(12).optional() ,
     temperature : z.number().min(0).max(2).optional(),
     maxTokens : z.number().int().min(1).max(8192).optional(),
}) ;



export type AgentRoutesOptions = {
     streamChat ?:  typeof streamDeepSeekChat ;
     registry : ToolRegistry ;
}

export const agentRoutes : FastifyPluginAsync<AgentRoutesOptions> = async(fastify,opts)=>{
      fastify.post('/v1/agent/run',async (request,reply)=>{
           const parsed = AgentRunBodySchema.safeParse(request.body);
           if(!parsed.success){
             return reply.status(400).send({error : z.prettifyError(parsed.error),requestId:request.id});
           }


           const controller = new AbortController();
           reply.raw.on('close',()=>{
               if(!reply.raw.writableEnded || !reply.raw.destroyed){
                   request.log.info('前端主动中断');
                   controller.abort();
               }
           });

           reply.hijack();
           const headers = Object.entries(reply.getHeaders()) ;
           for  (const [key, value ]of headers){
                 if(value !== undefined){
                   reply.raw.setHeader(key,value);
                }
           };
           
           reply.raw.writeHead(200,{
                 'Content-Type': 'text/event-stream; charset=utf-8',
                 'Cache-Control' : 'no-cache, no-transform' ,
                  'X-Accel-Buffering': 'no' ,
                 'x-request-id' : request.id ,
           });
            const heartbeat = setInterval(()=>{
                reply.raw.write(': ping\n\n');
            },15_000).unref();
            
            try{
                for await (const ev of runAgentLoop({apiKey:fastify.config.DEEPSEEK_API_KEY,baseUrl:fastify.config.LLM_BASE_URL,model:fastify.config.LLM_MODEL,messages:parsed.data.messages,systemPrompt:parsed.data.systemPrompt,maxSteps:parsed.data.maxSteps,temperature:parsed.data.temperature,maxTokens:parsed.data.maxTokens,registry: opts.registry , signal : controller.signal ,streamChat : opts.streamChat })){
                    reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
                }
            }catch(err){
                if(controller.signal.aborted){
                    return ;
                }else{
                    request.log.error({err},'Agent run failed');
                    reply.raw.write(`event: error\ndata: ${JSON.stringify({message: 'Agent run failed',requestId: request.id})}\n\n`);
                }
            }finally{
                    clearInterval(heartbeat);
                    if(!reply.raw.writableEnded){
                        reply.raw.end() ;
                    }
            }
            

           
      })
}
