/**
 * 工单 01 - 文件 3/4：Fastify 5 服务工厂函数（buildServer 依赖注入）
 *
 * 请你自己编写全部 import、函数头与类型（严禁使用 any）：
 *
 * 1. 导出函数：buildServer
 *    - 参数：config: AppConfig
 *    - 返回值：FastifyInstance（从 'fastify' 用 import type 导入）
 *
 * 2. 函数内部必须完成以下 5 件事（严格对齐模块 7 速查手册第 14、20 项）：
 *    (1) 创建 Fastify 实例：
 *        - ⚠️ 严禁把业务 config 用 ...config 展开传给 Fastify()！
 *        - 只传框架配置：
 *          - logger: { level: config.LOG_LEVEL, redact: ['req.headers.authorization', 'req.body.password', '*.token'], ...(config.PRETTY_PRINT ? { transport: { target: 'pino-pretty' } } : {}) }
 *          - requestIdHeader: config.TRUST_PROXY ? 'x-request-id' : false
 *          - bodyLimit: 1_048_576
 *    (2) 将业务配置挂到实例上：app.decorate('config', config)
 *    (3) 注册 onSend Hook：
 *        - 统一把 request.id 写入响应头 'x-request-id'（reply.header('x-request-id', request.id)）
 *        - 别忘了在 async onSend Hook 里把 payload 返回出去（return payload）！
 *    (4) 注册全局错误处理 app.setErrorHandler(async (error, request, reply) => ...)：
 *        - 注意：Fastify 5 下 error 默认带 FastifyError 类型；判断 statusCode 是否为 >= 400 且 < 500 的客户端错误
 *        - 4xx 错误：request.log.warn({ err: error }, 'Client request error')，
 *          并 return reply.status(statusCode).send({ error: error.message, requestId: request.id })
 *        - 5xx 错误（或无 statusCode 的未知异常）：request.log.error({ err: error }, 'Unhandled server error')，
 *          严禁把内部 error.message / stack 泄露给客户端！
 *          必须 return reply.status(500).send({ error: 'Internal Server Error', requestId: request.id })
 *        - ⚠️ 切记：async 处理器里调 reply.send() 前面必须写 return！
 *    (5) 注册健康检查路由 GET /health：
 *        - 返回 { ok: true, service: 'agent-hub', uptimeSec: Math.floor(process.uptime()) }
 *
 * 3. 返回创建好的 app 实例（注意：buildServer 里不要调用 app.listen()！listen 放在 src/index.ts，这样测试才能直接 app.inject()）。
 */

// TODO: 请从这里开始编写你的 TypeScript 代码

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






