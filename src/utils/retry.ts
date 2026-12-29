/** 指数退避抖动异步重试器（支持 AbortSignal 与可重试错误判定）。 */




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