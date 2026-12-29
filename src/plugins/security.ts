/** 全局安全插件：Bearer timingSafeEqual 常量时间鉴权与 Redis Lua 原子滑动限流。 */

import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import type {Redis} from 'ioredis';
import { timingSafeEqual } from 'node:crypto';



//插件配置项
export type SecurityPluginOptions = {
        apiKey ?: string ; //核心鉴权数据，有就要鉴权
        redis ?: Redis ;// redis实例配置，有就启动限流检测
        maxRequests ?: number ;// 最大请求数
        windowMs ?: number ;//限流窗口毫秒数
        keyPrefix ?: string ;//redis限流前缀（哪些redis需要限流）
        exemptPaths ?: readonly string[] ;//限流白名单
} 

const Plugin : FastifyPluginAsync<SecurityPluginOptions> = async (fastify,opts)=>{

        const redis = opts?.redis ;
        const maxRequests = opts.maxRequests ?? 60 ;
        const windowMs = opts.windowMs ?? 60_000 ;
        if(redis){
             if(!Number.isInteger(maxRequests) || maxRequests <= 0 || !Number.isInteger(windowMs) || windowMs <= 0){
                    throw new RangeError(`redis实例存在的时候maxRequests 和 windowMs 不符合规范（正整数）,maxRequests : ${maxRequests} , windowsMs : ${windowMs}`) ;
             }             
        }
        
        fastify.addHook('onRequest',async(request,reply)=>{
                const urlPath = request.url.split('?')[0] ?? request.url ;
                const exemptPaths = opts.exemptPaths ?? ['/health','/'];
                if(exemptPaths.some((p)=> urlPath === p || urlPath.startsWith(`${p}/`))) {
                     return ;
                }

              const expectedKey = opts.apiKey ;
              if(expectedKey !== undefined && expectedKey.trim().length > 0){
                 const authorization = request.headers['authorization'];
                 if(authorization !== undefined && authorization.startsWith(`Bearer `)){
                      const token = authorization.slice(7).trim();
                      if(Buffer.from(token).length === Buffer.from(expectedKey).length){
                         if(!(timingSafeEqual(Buffer.from(token),Buffer.from(expectedKey)))){
                             return reply.status(401).send({ error: 'Unauthorized', requestId: request.id });
                         } 
                      }else{
                         return reply.status(401).send({ error: 'Unauthorized', requestId: request.id });
                      }
                      
                 }else {
                      return reply.status(401).send({error: 'Unauthorized' ,requestId : request.id}) ;
                 }
              }
      
             if(redis){
                    const keyPrefix = opts.keyPrefix ?? 'agent-hub:rl';
                    const rlkey = `${keyPrefix}:${request.ip}` ;
                    const RATE_LIMIT_LUA = `
                     local current = redis.call('INCR',KEYS[1])
                     if current == 1 then
                        redis.call('PEXPIRE',KEYS[1],ARGV[1])
                     end 
                     local ttl = redis.call('PTTL',KEYS[1])
                     return {current,ttl}
                     `
                    
                    const [rawCurrent,rawTtl] = (await redis.eval(RATE_LIMIT_LUA,1,rlkey,String(windowMs))) as [number,number] ;
                    const current = Number(rawCurrent) ;
                    const  ttlMs  = Number(rawTtl) ;
                    reply.header('X-RateLimit-Limit', String(maxRequests)) ;
                    reply.header('X-RateLimit-Remaining',  String(Math.max(0,maxRequests - current)));
                    if(current > maxRequests) {
                         const retryAfterSec = Math.ceil(Math.max(ttlMs,1000)/1000) ;
                         reply.header('Retry-After', String(retryAfterSec));
                         return reply.status(429).send({error:'Too Many Requests', requestId : request.id });
                    }


             }


        })
};

export const securityPlugin  = fp(Plugin) ;

