/**
 * 工单 07（上）：生产级安全防线插件 —— Bearer API-Key 鉴权 + Redis Lua 原子限流（防刷爆 LLM！）
 *
 * 【为什么这个插件必须用 fastify-plugin (fp) 包裹？（复习模块 7 Fastify 5 封装机制！）】
 *   chatRoutes / agentRoutes / documentRoutes / mcpServerRoutes 都是挂在 buildServer 下的兄弟插件。
 *   如果不用 fp() 打破封装作用域，本插件里注册的 onRequest Hook 保护不到其他路由！
 *
 * 【完整真实 HTTP 请求 / 响应示例】
 * 1) 健康检查永远免鉴权、免限流（给 Docker HEALTHCHECK / 负载均衡探活用）：
 *    GET /health（无 Authorization 头）-> HTTP 200 { "ok": true, ... }
 *
 * 2) 访问受保护路由（/v1/* 或 /mcp）缺头或密钥错：
 *    POST /v1/agent/run（Authorization: Bearer wrong-key）
 *    -> HTTP 401 { "error": "Unauthorized", "requestId": "req-1" }
 *
 * 3) 鉴权通过但在限流窗口内（例如 1 秒最多 2 次）：
 *    第 1 次：HTTP 200，响应头 X-RateLimit-Limit: 2, X-RateLimit-Remaining: 1
 *    第 2 次：HTTP 200，响应头 X-RateLimit-Limit: 2, X-RateLimit-Remaining: 0
 *    第 3 次（触发限流！直接拦在进 LLM 之前，1 分钱 Token 都不烧！）：
 *    -> HTTP 429，响应头 X-RateLimit-Limit: 2, X-RateLimit-Remaining: 0, Retry-After: 1
 *    -> Body: { "error": "Too Many Requests", "requestId": "req-4" }
 *
 * 【本文件涉及的 3 个关键 API（首次出现一句话说明）】
 * 1. fp（来自 'fastify-plugin'）：包裹 Fastify 插件函数，让其中注册的 onRequest Hook 对父作用域及所有兄弟路由生效。
 * 2. timingSafeEqual(bufA, bufB)（来自 'node:crypto'）：常量时间字节比对，防攻击者靠响应耗时差逐位猜出密钥；
 *    ⚠️ 注意：两个 Buffer 长度必须相等，否则会抛错，因此必须先判断 bufA.length === bufB.length 再调用！
 * 3. redis.eval(script, numKeys, key1, arg1)（ioredis 执行原子 Lua 脚本的方法）：
 *    把 INCR 和首次设置 PEXPIRE 放进同一条 Lua 脚本，彻底杜绝“刚 INCR 完进程崩溃导致键永不过期”的极端 Bug！
 *    参考 5 行原子 Lua 脚本（可直接复用）：
 *      const RATE_LIMIT_LUA = `
 *        local current = redis.call('INCR', KEYS[1])
 *        if current == 1 then
 *          redis.call('PEXPIRE', KEYS[1], ARGV[1])
 *        end
 *        local ttl = redis.call('PTTL', KEYS[1])
 *        return { current, ttl }
 *      `;
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，绝不换名，严禁使用 any）】
 * 1. 导出类型 SecurityPluginOptions：
 *    {
 *      apiKey?: string;         // 可选：配置非空字符串时启用 Bearer 鉴权；为空/未传时跳过鉴权（兼容旧测试！）
 *      redis?: Redis;           // 可选：传入 Redis 实例时启用限流；未传时跳过限流
 *      maxRequests?: number;    // 每个窗口最大请求数，默认 60（启用限流时必须为正整数，否则抛 RangeError）
 *      windowMs?: number;       // 限流窗口毫秒数，默认 60_000（启用限流时必须为正整数，否则抛 RangeError）
 *      keyPrefix?: string;      // Redis 限流键前缀，默认 'agent-hub:rl'
 *      exemptPaths?: readonly string[]; // 免鉴权免限流路径前缀，默认 ['/health']
 *    }
 *
 * 2. 导出经 fp() 包裹的 Fastify 插件：
 *    export const securityPlugin: FastifyPluginAsync<SecurityPluginOptions> = fp(async (fastify, opts) => { ... });
 *
 * 【产品需求与边界要求】
 * - 校验：若传入了 opts.redis，校验 maxRequests 与 windowMs 必须是正整数，否则立即抛 RangeError；
 * - 注册 fastify.addHook('onRequest', async (request, reply) => { ... })：
 *   1) 提取纯路径：const urlPath = request.url.split('?')[0] ?? request.url;
 *      若 exemptPaths.some((p) => urlPath === p || urlPath.startsWith(`${p}/`))，直接 return 放行！
 *   2) Bearer 鉴权（仅当 opts.apiKey && opts.apiKey.trim().length > 0 时启用）：
 *      - 读 request.headers['authorization']，必须以 'Bearer ' 开头；
 *      - 取出 token = authHeader.slice(7).trim()，用 Buffer.from(token) 和 Buffer.from(expectedKey) 做长度比对 + timingSafeEqual；
 *      - 失败则 return reply.status(401).send({ error: 'Unauthorized', requestId: request.id });
 *   3) Redis Lua 原子限流（仅当 opts.redis 存在时启用）：
 *      - 限流维度 key = `${keyPrefix}:${request.ip}`；
 *      - 调 const [rawCurrent, rawTtl] = (await opts.redis.eval(RATE_LIMIT_LUA, 1, rlKey, String(windowMs))) as [number, number];
 *      - 计算 current = Number(rawCurrent)、ttlMs = Number(rawTtl)；
 *      - 写入响应头：
 *        reply.header('X-RateLimit-Limit', String(maxRequests));
 *        reply.header('X-RateLimit-Remaining', String(Math.max(0, maxRequests - current)));
 *      - 若 current > maxRequests：
 *        const retryAfterSec = Math.ceil(Math.max(ttlMs, 1000) / 1000);
 *        reply.header('Retry-After', String(retryAfterSec));
 *        return reply.status(429).send({ error: 'Too Many Requests', requestId: request.id });
 *
 * 3. 别忘了在 src/server.ts 里补 2 行接入：
 *    - buildServer 的 deps 参数增加可选字段：security?: SecurityPluginOptions；
 *    - 在注册业务路由（chatRoutes / agentRoutes / documentRoutes / mcpServerRoutes）**之前**注册：
 *      if (deps?.security) { app.register(securityPlugin, deps.security); }
 */

// TODO: 先用 3 句纯中文白话回复导师你的思路，审过再开敲！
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

