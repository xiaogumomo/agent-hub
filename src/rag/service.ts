/** 混合 RAG 服务总装：切片向量化入库、向量+全文双路并发检索、RRF 融合与工具封装。 */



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