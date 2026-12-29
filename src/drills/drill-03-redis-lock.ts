/** Redis 分布式互斥锁：SET NX PX 加锁 + Lua 脚本原子校验 token 防误删。 */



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