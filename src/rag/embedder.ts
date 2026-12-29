/** 批量文本向量化客户端：外层并发池限流 + 内层指数退避重试。 */



import { withRetry } from "../utils/retry.ts";
import { asyncPool } from "../utils/async-pool.ts";


export type EmbedOptions  = {
      apiKey : string ;
      baseUrl ?: string ;
      model ?: string ;
      dimensions ?: number ;
      batchSize ?: number ;
      concurrency ?: number ;
      maxRetries ?: number ;
      baseDelayMs ?: number ;
      signal ?: AbortSignal ;
      fetchImpl ?: typeof fetch ;
} ;


export async function embedTexts (texts : readonly string[], opts : EmbedOptions ) : Promise<number[][]> {


    class EmbedHttpError extends Error {
        readonly status : number ;
        readonly retryable : boolean ;
        constructor ( status : number , retryable : boolean , message : string ){
              super(message) ;
              this.status = status ;
              this.retryable = retryable ;
        }
    }

    function shouldRetry(err: unknown ) : boolean{
        if(opts?.signal?.aborted){
             return false ;
        }else if(err instanceof EmbedHttpError){
            return err.retryable ;
        }else{
            return true ;
        }
        
    }

   const apiKey = opts.apiKey ;
   if(apiKey === undefined || typeof apiKey !== 'string' || apiKey.trim().length === 0){
       throw new Error ('EMBED_API_KEY');
   };

   const batchSize = opts.batchSize ?? 16 ;
   const  dimensions = opts.dimensions ?? 1024 ;
   const concurrency = opts.concurrency ?? 4 ;
   const maxRetries = opts.maxRetries ?? 2 ;
   const baseDelayMs = opts.baseDelayMs ?? 200 ;
   const fetchImpl = opts.fetchImpl ?? fetch ;
   const baseUrl = (opts.baseUrl ?? 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/,'');
   const model = opts.model ?? 'embedding-3' ;
   if(!Number.isInteger(dimensions) ||  (dimensions ?? 1024) <= 0 || 
      !Number.isInteger(batchSize) || (batchSize ?? 16) <= 0 || 
      !Number.isInteger(concurrency) || concurrency <= 0 ||
      ! Number.isInteger(maxRetries) || (maxRetries ?? 2) < 0  ||
      !Number.isInteger(baseDelayMs) || (baseDelayMs??200) <= 0){
       throw new RangeError('配置不符合要求');
   };
   if(texts.length === 0 ) return [] ;

   const batches : string[][] = [] ;
   for(let i = 0 ; i < texts.length ; i += batchSize){
        batches.push(texts.slice(i,i+batchSize))
   };

   const batchResults = await asyncPool(batches,concurrency,(batch)=>withRetry(
    async()=>{
        const res =await fetchImpl(`${baseUrl}/embeddings`,{
            method : 'POST' ,
            headers : {
                  Authorization : `Bearer ${apiKey}`,
                  'Content-Type' : 'application/json' ,
            },
            body :  JSON.stringify({
                  model ,
                  input : batch ,
                  dimensions 
            }),
            signal : opts.signal ,
        });

        if(!res.ok){
            const retryable = res.status === 429 || res.status >= 500 ;
            throw new EmbedHttpError (res.status ,retryable ,`HTTP ${res.status}`) ; 
        }

        const ordered = new Array<number[]>(batch.length) ;
        const json = await res.json() as {
            data ?: Array<{index:number ; embedding : number[]}>
        };
        if(!Array.isArray(json.data) || json.data.length !== batch.length){
             throw new Error('Invaild embedding response : missing data ');
        };
        const data = json.data ;
        for(const item of data){
            if(!Number.isInteger(item.index) || item.index < 0 || item.index >= batch.length || !Array.isArray(item.embedding)){
                throw new Error(`Invaild embedding item at index ${item.index}`);
            }
             ordered[item.index] = item.embedding ;
        };
        return ordered ;
    }, {maxRetries,baseDelayMs,shouldRetry,signal: opts.signal}));

   return batchResults.flat(1) ;
    

}
