/**
 * 手写 Coding 2：支持指数退避与 AbortSignal 中断的通用重试器（后续调用 LLM / Embedding 防 429/503 直接复用）
 *
 * 请你自己编写全部类型与函数头（严禁使用 any，限时 20 分钟）：
 *
 * 1. 导出选项类型：RetryOptions
 *    - maxRetries: 最大重试次数（非负整数，0 表示只执行 1 次不重试；非法值抛 RangeError）
 *    - baseDelayMs: 首次重试基础等待毫秒数（正数，如 100；第 k 次重试等待 baseDelayMs * 2^(k-1)，k 从 1 开始）
 *    - shouldRetry?: (err: unknown, attempt: number) => boolean（可选：判断是否值得重试，默认返回 true；返回 false 时立刻抛出不重试）
 *    - signal?: AbortSignal（可选：调用前已 aborted 或等待期间被 abort 时，立刻终止并抛出中止原因，不再重试！）
 *
 * 2. 导出泛型异步函数：withRetry
 *    - 参数：(fn: (attempt: number) => Promise<T>, opts: RetryOptions)
 *      说明：attempt 从 1 开始递增（第 1 次尝试传 1，第 1 次重试传 2，以此类推）
 *    - 返回值：Promise<T>
 *
 * 3. 核心提示：
 *    - 等待延迟推荐直接用 Node 内置 `import { setTimeout as delay } from 'node:timers/promises'`，
 *      它原生支持传 `{ signal: opts.signal }`：`await delay(waitMs, undefined, { signal: opts.signal })`！
 *    - 如果开始前 opts.signal?.aborted 已经为 true，直接调用 opts.signal.throwIfAborted() 抛错，连第 1 次 fn 都不执行！
 *
 * 单测验证命令：node --test test/retry.test.ts && pnpm run typecheck
 */

// TODO: 请从这里开始编写你的 TypeScript 代码



import { setTimeout as delay } from 'timers/promises';

export type RetryOptions = {
    maxRetries : number ,
    baseDelayMs : number ,
    shouldRetry ?:  (err: unknown, attempt: number) => boolean ,
    signal ?: AbortSignal ,

}

export async function withRetry<T>(fn:(attempt:number) => Promise<T>,opts : RetryOptions):Promise<T> {
     if(!Number.isInteger(opts.maxRetries) || opts.maxRetries < 0){
        throw new RangeError('maxRetries is not integer or is not "<0"') ;
     };
     
     if(!Number.isInteger(opts.baseDelayMs) ||  opts.baseDelayMs <= 0){
        throw new RangeError('baseDelayMs is not integer or is not "<0"') ;
     };

     const firstMs = opts.baseDelayMs ;
     if(opts.signal?.aborted){
        opts.signal.throwIfAborted();
     } 

     for( let attempt = 1 ; ;attempt ++ ){
        
        if(attempt >= 1 ){
            const waitMs = firstMs * 2 ** (attempt - 1) ; 
            if(opts.signal){
                await delay(waitMs,undefined,{signal:opts.signal})
            }else{
                await delay(waitMs,undefined);
            }
         }


         let res ;
         try{
             res = await fn(attempt);
         }catch(err){

            const canRetry =  attempt <= opts.maxRetries && (opts.shouldRetry ? opts.shouldRetry(err,attempt) : true);
            if(!canRetry){
                throw err ;
            }else{
                 continue ;
            }
         }

         return res ;


     }
}