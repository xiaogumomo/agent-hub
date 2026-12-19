/**
 * 微型实战 3（Redis 基础设施核心实战）：原子分布式锁（SET NX PX + Lua 防误删释放）
 *
 * 【固定契约与统一变量名】
 * - 需要从 'node:crypto' 导入 randomUUID（生成全局唯一随机令牌，防删错别人的锁）
 * - 导出接口：
 *   export interface LockRedisClient {
 *     set(...args: (string | number)[]): Promise<string | null>;
 *     eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
 *   }
 *   export interface DistributedLock {
 *     acquire(resourceKey: string, ttlMs: number): Promise<string | null>;
 *     release(resourceKey: string, token: string): Promise<boolean>;
 *   }
 * - 导出工厂函数：
 *   export function createRedisLock(redis: LockRedisClient): DistributedLock
 *
 * 【统一变量名约定】
 * - RELEASE_LUA: string（Lua 脚本：仅当 KEYS[1] 存的值 == ARGV[1] 时才 DEL KEYS[1]，否则返回 0）
 * - lockKey: string（固定格式 `lock:${resourceKey}`）
 * - token: string（randomUUID() 生成的本次持锁唯一凭证）
 *
 * 【真实场景示例】
 * 1. 客户端 A 调用 const tokenA = await lock.acquire('order:1001', 100); -> 拿到 'uuid-a'
 * 2. 客户端 B 同时调用 await lock.acquire('order:1001', 100); -> 返回 null（互斥抢锁失败）
 * 3. A 业务卡顿 150ms，A 的锁自动超时过期；此时 B 再次 acquire('order:1001', 5000) 成功拿到 'uuid-b'
 * 4. A 终于执行完，调用 await lock.release('order:1001', tokenA)：
 *    - Lua 检查 redis.call('GET', KEYS[1]) 是 'uuid-b' != 'uuid-a' -> 拒绝删除，返回 0 -> release 返回 false！
 * 5. B 调用 await lock.release('order:1001', tokenB) -> 校验一致并 DEL -> 返回 true！
 */

// TODO: 先用 3 句白话回复思路确认后，再在这里亲手编写导出类型与 createRedisLock(...)


import { randomUUID } from "node:crypto";



export interface LockRedisClient {
     set(key :string,value:string,px: 'PX',ttlMs: number ,nx : 'NX'): Promise<string | null >;
     eval(script: string, numkeys: number , ...args : (string | number)[]) : Promise<unknown> ;
}

export interface DistributedLock {
     acquire(resourceKey : string, ttlMs : number): Promise<string | null >;
     release(resourceKey: string , token : string ): Promise<boolean> ;
}

export function createRedisLock(redis : LockRedisClient) : DistributedLock {
    
     async function acquire(resourceKey:string , ttlMs : number) : Promise<string | null> {  

          if(resourceKey.trim().length === 0|| !Number.isInteger(ttlMs) || ttlMs<= 0){
                 throw new RangeError(`参数不符合要求`);
          }
          const token = randomUUID() ;
          const result = await redis.set(`lock:${resourceKey}`,token, 'PX',ttlMs,'NX');
          if(result === null){
             return null ;
          }
          return token ;
     }

     async function release(resourceKey: string , token : string ) : Promise<boolean> {
          if(resourceKey.trim().length === 0 || token.trim().length === 0){
             return false ;
          }
        
          const RELEASE_LUA = `
             local lockKey = redis.call('GET',KEYS[1])
             if lockKey == ARGV[1] then 
                 return redis.call('DEL',KEYS[1])
             else 
                return 0
             end
          `;

          const deleted  = await redis.eval(RELEASE_LUA,1,`lock:${resourceKey}`,token) ;
          return Number(deleted) === 1 ;

     }



     return { acquire , release} ;
}