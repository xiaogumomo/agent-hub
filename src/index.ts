/** 服务启动入口：加载配置、初始化中间件并注册 SIGTERM/SIGINT 优雅退出。 */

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