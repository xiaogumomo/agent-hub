/**
 * 工单 01 - 文件 4/4：服务启动入口与生产级优雅退出（Graceful Shutdown）
 *
 * 请你自己编写全部启动与信号处理逻辑（参考「模块 7 速查手册第 14、17 项」）：
 *
 * 1. 调用 loadConfig(process.env) 加载并校验配置（缺必填或格式错立刻 Fail-Fast 退出）。
 * 2. 调用 buildServer(config) 构建 Fastify 实例。
 * 3. 使用 Fastify 5 对象参数签名启动监听：
 *    await app.listen({ port: config.PORT, host: config.HOST })
 * 4. 注册 SIGTERM 与 SIGINT 优雅退出处理器：
 *    - 用布尔变量防重入（避免连按两次 Ctrl-C 触发两次关闭）；
 *    - 挂一个 10_000ms 的兜底强杀定时器并调用 .unref()（不阻止事件循环自然退出）；
 *    - 调用 await app.close() 排空在途请求并触发所有 onClose 清理钩子；
 *    - 关闭成功 clearTimeout 后 process.exit(0)，失败打 error 日志后 process.exit(1)。
 */

// TODO: 请从这里开始编写你的 TypeScript 代码

import { Pool } from "pg";
import { loadConfig } from "./config.ts";
import { buildServer } from "./server.ts";
import { createKnowledgeStore } from "./rag/store.ts";
import { createSessionStore } from "./session/session-store.ts";
import { Redis} from 'ioredis' ;
import { createIngestQueue } from "./queue/ingest-queue.ts";
import type { FastifyInstance } from "fastify";

let closing = false ;
const config = loadConfig(process.env);

let pgPool : Pool | undefined;
if(config.DATABASE_URL){
    pgPool = new Pool({connectionString: config.DATABASE_URL}) ;
    await createKnowledgeStore(pgPool,1024).initSchema();
    await createSessionStore(pgPool).initSchema() ;
}
let redis : Redis | undefined ;
let ingestQueue ;
if(config.REDIS_URL){
     redis = new Redis(config.REDIS_URL) ;
    ingestQueue = createIngestQueue(redis);
     await ingestQueue.ensureGroup() ;
}
let app :FastifyInstance ;
let security ;
if(config.API_AUTH_KEY?.length !== 0 ||  redis !== undefined){
     security = {apiKey : config.API_AUTH_KEY || undefined ,redis ,maxRequests : config.RATE_LIMIT_MAX} ;
     app = buildServer(config,{ingestQueue,security});
}else{
     app =  buildServer(config);
}

await app.listen({port:config.PORT,host:config.HOST});
 

export async function shutdown(signal : NodeJS.Signals) : Promise<void>{ 
    if(closing) return ;
    closing = true ;
    app.log.info({signal},'Graceful shutdown started');
    const forceTimer = setTimeout(()=>{
        app.log.error('Graceful shutdown timed out , forcing exit');
        process.exit(1);
    },10_000).unref();

    try{
        if(redis) await redis.quit() ;
        if(pgPool) await pgPool.end() ;
        await app.close();
        clearTimeout(forceTimer);
        process.exit(0);
    }catch(err){
        app.log.error({err},'Error during shutdown');
        process.exit(1);
    }

     
}

process.on('SIGTERM',()=>{void shutdown('SIGTERM')});
process.on('SIGINT',()=>{void shutdown('SIGINT')});