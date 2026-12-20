/**
 * 工单 04（下）- 文件 3/3：混合 RAG 总装服务 + Agentic RAG 工具封装（把你亲手写的 4 个零件正式拼装！）
 *
 * 【在整条数据流中的位置——你前面写的 4 个文件在这里全部汇合！】
 *   ① 离线入库 ingestDocument：
 *      docId + content + metadata
 *      -> chunkText(content, chunkOptions)
 *      -> embedFn(chunks.map(c => c.content), signal)
 *      -> 组装 ChunkRecord[]（每条 id = `${docId}#${chunk.index}`）
 *      -> store.upsertDocumentChunks(docId, records)
 *
 *   ② 在线混合检索 hybridSearch：
 *      queryText
 *      -> embedFn([queryText], signal) 拿到 queryEmbedding
 *      -> Promise.all([store.searchByVector(queryEmbedding, candidateLimit), store.searchByKeyword(queryText, candidateLimit)])
 *      -> rrfFuse({ vector: vectorRows, fts: ftsRows }, { k, topK })
 *
 *   ③ Agentic RAG 工具 createSearchKnowledgeTool：
 *      用工单 03 的 defineTool 包装成 name = 'search_knowledge' 的 AgentTool，直接挂进 ToolRegistry 给 DeepSeek 自主调用！
 *
 * 【完整真实入参 / 出参 JSON 示例】
 * - ingestDocument 入参：
 *   { "docId": "hr-2026", "content": "报销超过5000元必须由副总裁审批。", "metadata": { "source": "hr.md" } }
 * - ingestDocument 出参：
 *   { "docId": "hr-2026", "chunkCount": 1 }
 *
 * - hybridSearch("大额报销谁审批", { topK: 3 }) 出参（即 RrfResult[]）：
 *   [
 *     {
 *       "id": "hr-2026#0",
 *       "content": "报销超过5000元必须由副总裁审批。",
 *       "metadata": { "source": "hr.md" },
 *       "score": 0.03252247488101534,
 *       "ranks": { "vector": 1, "fts": 1 }
 *     }
 *   ]
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，严禁使用 any）】
 * 1. 导出类型 EmbedFn = (texts: readonly string[], signal?: AbortSignal) => Promise<number[][]>;
 *    （说明：调用方只需把 embedTexts 和 apiKey 绑好传进来，单测和本地联调也能注入任意向量函数！）
 *
 * 2. 导出类型 IngestDocumentInput = {
 *      docId: string;
 *      content: string;
 *      metadata?: Record<string, unknown>;
 *      chunkOptions?: ChunkOptions;
 *      signal?: AbortSignal;
 *    };
 *
 * 3. 导出类型 HybridSearchOptions = {
 *      topK?: number;            // 最终返回条数，默认 5
 *      candidateLimit?: number;  // 每路向 PG 捞取的候选条数，默认 Math.max(topK * 3, 10)
 *      k?: number;               // RRF 常数，默认 60
 *      signal?: AbortSignal;
 *    };
 *
 * 4. 导出类型 RagService = {
 *      ingestDocument: (input: IngestDocumentInput) => Promise<{ docId: string; chunkCount: number }>;
 *      hybridSearch: (queryText: string, opts?: HybridSearchOptions) => Promise<RrfResult[]>;
 *    };
 *
 * 5. 导出工厂函数 1：
 *    createRagService(deps: { store: KnowledgeStore; embedFn: EmbedFn }): RagService
 *    - ingestDocument(input)：
 *      - docId 为空或纯空白抛 RangeError；
 *      - 调用 chunkText(input.content, input.chunkOptions)；若切出 0 块，仍调用 store.upsertDocumentChunks(input.docId, []) 清掉旧记录并返回 { docId: input.docId, chunkCount: 0 }；
 *      - 调 embedFn(chunks.map(c => c.content), input.signal) 拿到 vectors；
 *      - 拼装 ChunkRecord[]：id = `${input.docId}#${chunk.index}`，metadata = { ...(input.metadata ?? {}), startOffset: chunk.startOffset, endOffset: chunk.endOffset }，embedding = vectors[i]!；
 *      - 调 store.upsertDocumentChunks(input.docId, records)，返回 { docId: input.docId, chunkCount: records.length }。
 *    - hybridSearch(queryText, opts = {})：
 *      - 若 queryText.trim().length === 0 直接返回 []（不调 embedFn 也不查库！）；
 *      - 校验 topK（默认 5，正整数）；计算 candidateLimit = opts.candidateLimit ?? Math.max(topK * 3, 10)；
 *      - 调 embedFn([queryText.trim()], opts.signal) 拿到第 0 条向量 queryEmbedding；
 *      - 用 Promise.all 并行执行 store.searchByVector(queryEmbedding, candidateLimit) 与 store.searchByKeyword(queryText.trim(), candidateLimit)；
 *      - 把 { vector: vectorRows, fts: ftsRows } 交给 rrfFuse(..., { k: opts.k, topK }) 返回。
 *
 * 6. 导出工厂函数 2：
 *    createSearchKnowledgeTool(service: RagService): AgentTool<any>（或由 defineTool 自动推断返回类型）
 *    - name: 'search_knowledge'
 *    - description: '检索企业内部知识库（向量语义 + 关键词混合检索），回答公司规范、流程或错误码问题前必须先调用此工具。'
 *    - parameters: z.object({ query: z.string().min(1), topK: z.number().int().min(1).max(10).optional() })
 *    - execute: async ({ query, topK }, signal) => {
 *        const hits = await service.hybridSearch(query, { topK: topK ?? 5, signal });
 *        return { count: hits.length, hits };
 *      }
 */

// TODO: 这个文件全是胶水拼装，逻辑已在顶部数据流一目了然——直接开敲吧！


import { chunkText, type ChunkOptions } from "./chunker.ts";
import type {ChunkRecord, KnowledgeStore} from "./store.ts"; 
//  工厂函数内容 // initSchema  建表
                // upsertDocumentChunks; 插入表
                // searchByVector  向量检索
                // searchByKeyword  字符串检索
import { rrfFuse, type RrfCandidate, type RrfResult } from "./rrf.ts";// 两路混合rank+固定值k排序
import { defineTool, type AgentTool } from "../agent/tools.ts";


export  type EmbedFn = (texts : readonly string[] , signal ?: AbortSignal) => Promise<number[][]> ;

export type  IngestDocumentInput = {//插入数据类型
      docId : string ;
      content : string ;
      metadata ?: Record<string,unknown>;
      chunkOptions ?: ChunkOptions ;
      signal ?: AbortSignal ;
};

export type HybridSearchOptions = {
     topK ?: number ; // 5 返回数
     candidateLimit ?: number ;// 每路向 PG 捞取的候选条数，默认 Math.max(topK * 3, 10)
     k ?:  number ;// RRF 常数（分数计算常数） 60
     signal ?: AbortSignal ;
     metadataFilter ?: Record<string,unknown> 
}

export type RagService = {
     ingestDocument : (input : IngestDocumentInput) => Promise<{docId : string ; chunkCount : number }>;
     hybridSearch : (queryText : string , opts ?: HybridSearchOptions) => Promise<RrfResult[]> ;
}

export function createRagService( deps : {store : KnowledgeStore ; embedFn : EmbedFn}): RagService {
       
       //对话数据转化格式并入库 
       async function  ingestDocument(input : IngestDocumentInput) : Promise<{docId : string  ; chunkCount : number}>{
                const docId = input.docId ;
                if(docId.trim().length === 0){
                     throw new RangeError(`docId 为空：${docId}`);
                }
                const chunks = chunkText(input.content,input.chunkOptions) ;
                if(chunks.length === 0){
                    await  deps.store.upsertDocumentChunks(input.docId,[]) ;
                    return {docId : input.docId ,chunkCount: 0} ;
                }
                const vectors = await deps.embedFn(chunks.map(c => c.content ),input.signal) ;
                const records : ChunkRecord[] = [] ;
                for(let i = 0 ; i < vectors.length ; i ++ ){
                     const chunk = chunks[i] ;
                     const embedding = vectors[i] ;
                     if(!chunk || !embedding){
                        throw new Error (`Embedding count mismatch at indexx ${i}`);
                     }
                     records.push({id : `${input.docId}#${chunk?.index}`,docId:input.docId, content: chunk.content,chunkIndex: i ,metadata:{...(input.metadata ?? {}),startOffset:chunk?.startOffset , endOffset: chunk?.endOffset},embedding})
                }

                await deps.store.upsertDocumentChunks(input.docId,records);
                return  {docId : input.docId , chunkCount : records.length} ;
                
        
      }


      async function hybridSearch(queryText  : string ,opts : HybridSearchOptions = {topK : 5 ,k :60} ) : Promise<RrfResult[]>{
            if(queryText.trim().length === 0) return [] ;
            const topK = opts.topK ?? 5 ;
            if(!Number.isInteger(topK) || topK <= 0) {
                 throw new RangeError (`topK 的数值错误：${topK}`) ;
            }

            const candidateLimit =  (opts.candidateLimit ?? Math.max(topK * 3 , 10)) ;
            const [queryEmbedding] =  (await deps.embedFn([queryText.trim()],opts.signal)) ;
            if(!queryEmbedding){
                throw new Error('Failed to embed queryText') ;
            }
            const  [vectorRows,ftsRows ] =await Promise.all ([deps.store.searchByVector(queryEmbedding,candidateLimit,opts.metadataFilter),deps.store.searchByKeyword(queryText.trim(),candidateLimit,opts.metadataFilter)]);
            
            return rrfFuse({vector : vectorRows , fts : ftsRows },{k:opts.k ,topK}) ;
     }
     return {hybridSearch ,ingestDocument } ;
     
}


import {z} from 'zod' 
export function createSearchKnowledgeTool(service : RagService, defaultFilter ?: Record<string,unknown>) : AgentTool <any> {
    const SearchKnowledgeTool = defineTool({
          name : 'search_knowledge' ,
          description : '检索企业内部知识库（向量语义 + 关键词混合检索），回答公司规范、流程或错误码问题前必须先调用此工具。',
          parameters : z.object({
             query : z.string().min(1),
             topK : z.number().int().min(1).max(10).optional(),
             department : z.string().min(1).optional()
          }),
          execute : async ({query ,topK,department}, signal) =>{
             const mergedFilter= {...(department ? {department} : {}),...(defaultFilter ?? {})} ;
             const hits = await service.hybridSearch(query , { topK : topK ?? 5 , metadataFilter : mergedFilter ,signal}) ;
             return {count: hits.length,hits} ;
          }
    })

    return SearchKnowledgeTool ;

}