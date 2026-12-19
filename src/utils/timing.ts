/**
 * 裸写 Coding 第 4 题（前端/Node 后端最高频实用 3 小件，每个仅 10–15 行！）：
 *   1. debounce（防抖）
 *   2. throttle（节流）
 *   3. withTimeout（Promise 超时竞态控制）
 *
 * 【统一锁定的导出函数契约（严禁使用 any）】
 *
 * 1. export function debounce<TArgs extends unknown[]>(
 *      fn: (...args: TArgs) => void,
 *      waitMs: number,
 *    ): (...args: TArgs) => void
 *    - 参数校验：waitMs 必须是非负有限数（>= 0），否则抛 RangeError；
 *    - 行为：高频连续触发时，每次触发都重置定时器；只有停止触发满 waitMs 毫秒后，才用**最后一次**调用的参数执行一次 fn。
 *
 * 2. export function throttle<TArgs extends unknown[]>(
 *      fn: (...args: TArgs) => void,
 *      intervalMs: number,
 *    ): (...args: TArgs) => void
 *    - 参数校验：intervalMs 必须是正有限数（> 0），否则抛 RangeError；
 *    - 行为（时间戳版，立即触发首次）：第 1 次触发立刻执行 fn；在接下来的 intervalMs 毫秒冷却期内再次触发直接忽略；
 *      冷却期满后的下一次触发再立即执行并重置冷却时间。
 *
 * 3. export async function withTimeout<T>(
 *      promise: Promise<T>,
 *      timeoutMs: number,
 *      message?: string,
 *    ): Promise<T>
 *    - 参数校验：timeoutMs 必须是正有限数（> 0），否则抛 RangeError；
 *    - 行为：若 promise 在 timeoutMs 毫秒内 settled（成功或失败），原样返回结果或抛出原错误；
 *      若超时仍未完成，reject 一个 Error(message ?? `Operation timed out after ${timeoutMs}ms`)；
 *    - ⚠️ 关键内存防泄露：无论成功还是失败，必须在 finally 里 clearTimeout 清理掉超时定时器（绝不能让悬空定时器拖住 Node 进程退出！）。
 */

import type { TypeOf } from "zod/v3";

// TODO: 等早轮 9 题做完后，先发 3 句思路再亲手敲完这 3 个短函数！



export function debounce<TArgs extends unknown[]>(fn:(...args:TArgs)=>void,waitMs : number) : (...args : TArgs) => void {
       if(!Number.isFinite(waitMs) || waitMs < 0 ){
            throw new RangeError(`waitMs 不符合规范 ，waitMs : ${waitMs}`);
       }
       let timer : ReturnType<typeof setTimeout> |undefined ;
       return function (this: void,...args : TArgs) : void {
             if(timer) clearTimeout (timer);
              timer = setTimeout(()=> fn.apply(this,args),waitMs);
       }

}


export function throttle<TArgs extends unknown[]>(
     fn: (...args : TArgs) => void ,
     intervalMs : number ,
) : (...args : TArgs) => void {
     if(!Number.isFinite(intervalMs) || intervalMs <= 0){
         throw new RangeError(`intervalMs 不符合要求，intervalMs : ${intervalMs}`);
     }
     let lastTime = 0 ;
     
     return function (this:void ,...args : TArgs) : void {
         const now = Date.now();
         if(now - lastTime >= intervalMs){
            lastTime = now ;
            fn.apply(this,args) ;
         }
     }
}


export async function withTimeout<T> (
      promise : Promise<T>,
      timeoutMs : number ,
      message ?: string ,
): Promise<T> {
      if(!Number.isFinite(timeoutMs) || timeoutMs <= 0){
          throw new RangeError(`timeoutMs 不符合要求，timoutMs : ${timeoutMs}`);
      }
      let timer : ReturnType<typeof setTimeout> | undefined ;

      const timeoutPromise = new Promise<never>((_,reject)=>{
         timer = setTimeout(()=>reject(new Error(message ?? `Operation timed out after ${timeoutMs}`)),timeoutMs) ;
      });
      
      try{
             return  await Promise.race([timeoutPromise,promise]) ;
      }finally{
         if(timer !== undefined){
           clearTimeout(timer) ;
         }
      }
}
