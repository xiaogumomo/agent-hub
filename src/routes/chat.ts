/** POST /v1/chat/stream 原生 SSE 对话流式网关路由与断连取消。 */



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
