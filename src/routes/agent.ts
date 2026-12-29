/** POST /v1/agent/run 受控 ReAct Agent SSE 流式网关路由。 */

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
