/**
 * 工单 04（下）- 文件 1/3：智谱 Embedding 批量限流客户端（数据流上游第 1 站：文本切片 -> 浮点数向量）
 *
 * 【在整条 RAG 数据流中的位置】
 *   chunkText(原文) -> 拿到切片文本数组 texts
 *   -> 本文件 embedTexts(texts, opts) -> 返回与 texts 一一对应的二维向量数组 number[][]
 *   -> 下一步（文件 2）把切片和向量一起存入 PostgreSQL pgvector！
 *
 * 【完整真实入参 / 出参示例（先看清数据长什么样，再思考逻辑）】
 * - 调用入参：
 *   texts = ["报销超过5000元需要VP审批", "发票必须在月底前提交财务"]
 *   opts  = {
 *     apiKey: "sk-xxx",
 *     baseUrl: "https://open.bigmodel.cn/api/paas/v4",
 *     model: "embedding-3",
 *     dimensions: 1024,
 *     batchSize: 16,
 *     concurrency: 4,
 *     maxRetries: 2,
 *     baseDelayMs: 200
 *   }
 *
 * - 发给智谱 HTTP 接口的真实请求体（POST `${baseUrl}/embeddings`）：
 *   {
 *     "model": "embedding-3",
 *     "input": ["报销超过5000元需要VP审批", "发票必须在月底前提交财务"],
 *     "dimensions": 1024
 *   }
 *
 * - 智谱 HTTP 接口返回的真实响应 JSON（⚠️ 注意：data 数组可能乱序返回，必须按 item.index 归位！）：
 *   {
 *     "data": [
 *       { "index": 1, "embedding": [-0.031, 0.008, "...共1024个浮点数"] },
 *       { "index": 0, "embedding": [ 0.012,-0.044, "...共1024个浮点数"] }
 *     ]
 *   }
 *
 * - 本函数最终返回值（严格保持与输入 texts 相同的顺序）：
 *   [
 *     [ 0.012,-0.044, "...第0条文本对应的1024维向量"],
 *     [-0.031, 0.008, "...第1条文本对应的1024维向量"]
 *   ]
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，绝不换名，严禁使用 any）】
 * 1. 导出类型 EmbedOptions：
 *    {
 *      apiKey: string;
 *      baseUrl?: string;       // 默认 'https://open.bigmodel.cn/api/paas/v4'（末尾若有 '/' 需去掉再拼 '/embeddings'）
 *      model?: string;         // 默认 'embedding-3'
 *      dimensions?: number;    // 默认 1024（必须是正整数）
 *      batchSize?: number;     // 每批最多发多少条文本给接口，默认 16（必须是正整数）
 *      concurrency?: number;   // 最多同时并发多少批请求，默认 4（传给 asyncPool，必须是正整数）
 *      maxRetries?: number;    // 单批失败最多重试次数，默认 2（传给 withRetry，必须是非负整数）
 *      baseDelayMs?: number;   // 重试基础退避毫秒数，默认 200（传给 withRetry，必须是正整数）
 *      signal?: AbortSignal;   // 外部取消信号
 *      fetchImpl?: typeof fetch; // 测试注入用的 mock fetch，默认 globalThis.fetch
 *    }
 *
 * 2. 导出函数：
 *    embedTexts(texts: readonly string[], opts: EmbedOptions): Promise<number[][]>
 *
 * 【产品需求与边界要求】
 * - 参数校验：
 *   - apiKey 为空或纯空白 -> 抛出包含 'EMBED_API_KEY' 字样的 Error；
 *   - dimensions / batchSize / concurrency 必须是正整数，maxRetries 必须是非负整数，baseDelayMs 必须是正整数 -> 否则抛出 RangeError；
 * - 空输入：texts.length === 0 直接返回 []（不发起任何 HTTP 请求）；
 * - 分批 + 并发限流 + 重试：
 *   - 把 texts 按 batchSize 拆成若干小批 batches（类型为 string[][]）；
 *   - 用你写过的 asyncPool(batches, concurrency, worker) 控制并发批数且保证批次顺序不乱；
 *   - 每一批内部用你写过的 withRetry(..., { maxRetries, baseDelayMs, shouldRetry, signal }) 发 POST 请求；
 *   - 重试策略（shouldRetry）：遇到 HTTP 429（限流）或 >= 500（服务端抖动）或网络层 fetch 异常时返回 true 重试；遇到 400/401/403 等 4xx 客户端错误时返回 false 立刻抛错不重试！
 *   - 返回解析：校验响应 JSON 里的 data 数组，按每项的 index 归位（防上游乱序）并确认长度与当前 batch 一致，最后把所有批次的二维数组拍平（Array.prototype.flat(1)：把嵌套一层的小数组合并成一个大数组）后返回。
 */

// TODO: 先用 4 句纯中文白话把你的实现思路发给导师审核，通过后再在这里开始编码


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
