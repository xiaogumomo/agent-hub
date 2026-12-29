/** 防抖（debounce）、节流（throttle）与防泄漏超时包装（withTimeout）。 */

import type { TypeOf } from "zod/v3";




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
