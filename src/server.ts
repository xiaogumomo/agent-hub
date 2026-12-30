/** Fastify 5 服务工厂函数：统一组装日志脱敏、请求追踪、全局错误处理、安全插件与业务路由。 */

import type { AppConfig } from "./config.ts";
import Fastify from 'fastify';
import type {FastifyError, FastifyInstance} from 'fastify' ;
import type { streamDeepSeekChat } from "./llm/deepseek-client.ts";
import { chatRoutes } from "./routes/chat.ts";
import type { ToolRegistry } from "./agent/tools.ts";
import { agentRoutes } from "./routes/agent.ts";
import { createBuiltinTools , createToolRegistry } from "./agent/tools.ts";
import type { IngestQueue } from "./queue/ingest-queue.ts";
import{ documentRoutes } from "./routes/documents.ts";
import type { McpServerRoutesOptions } from "./mcp/mcp-server.ts";
import { mcpServerRoutes } from "./mcp/mcp-server.ts";
import type { SecurityPluginOptions } from "./plugins/security.ts";
import { securityPlugin } from "./plugins/security.ts";
import { demoRoutes } from "./routes/demo.ts";

//main 主函数 插件（依赖） + 错误收集 + 钩子 + 装饰器 + 注册路由 + 建实例 
export function buildServer(config:AppConfig,deps?: { streamChat?: typeof streamDeepSeekChat,registry ?: ToolRegistry , ingestQueue ?:IngestQueue,mcpServerRoutes ?: McpServerRoutesOptions,security ?: SecurityPluginOptions},): FastifyInstance {
     const app =Fastify({
         logger : {
            level : config.LOG_LEVEL,
            redact : ['req.body.password','*.token','req.headers.authorization'],
            ... (config.PRETTY_PRINT 
                ? {transport : {target :'pino-pretty'}}
                : {}),

         } , 
         requestIdHeader :  config.TRUST_PROXY ? 'x-request-id': false ,
         bodyLimit : 1_048_576 ,
     });
     app.decorate('config',config);

     app.addHook('onSend',async(request,reply,payload)=>{
            reply.header('x-request-id',request.id);
            return payload ;
     });

     app.setErrorHandler(async(error:FastifyError,request,reply)=>{
        const statusCode = typeof error.statusCode  === 'number'
                           ?  error.statusCode 
                           :  500 ;

        if(statusCode >= 400 && statusCode < 500){
            request.log.warn({err:error},'Client request Error');
            return reply.status(statusCode).send({error: error.message,requestId : request.id});
        }else{
            request.log.error({err:error},'Unhandled Server error');
            return reply.status(500).send({error:'Internal Server Error',requestId: request.id});
        }

     });

     app.get('/health',async(request,reply)=>{
        return {
        ok: true,
        service : 'agent-hub',
        uptimeSec : Math.floor(process.uptime())
        };
     });

     if(deps?.security){
        app.register(securityPlugin,deps.security);
     }


     app.register(chatRoutes,{streamChat:deps?.streamChat});
     
     //这里初始化创建了工具！
     const registry = deps?.registry ?? createToolRegistry(createBuiltinTools());

     app.register(agentRoutes,{streamChat:deps?.streamChat,registry});


     if(deps?.ingestQueue){
        app.register(documentRoutes,{ingestQueue:deps.ingestQueue})
     }

    
      app.register(mcpServerRoutes,{registry});


      app.register(demoRoutes) ;
 



     return app ;
};






