/**
 * 工单 04（下）- 文件 2/3：PostgreSQL + pgvector 知识库存储与双路检索（数据流上游第 2 站）
 *
 * 【在整条 RAG 数据流中的位置】
 *   chunkText(原文) -> embedTexts(切片)
 *   -> 本文件 store.upsertDocumentChunks(docId, chunks) 事务写入 PostgreSQL
 *   -> 用户提问时，本文件分别执行：
 *        ① store.searchByVector(queryEmbedding, limit) -> 返回第 1 路排好序的 RrfCandidate[]
 *        ② store.searchByKeyword(queryText, limit)     -> 返回第 2 路排好序的 RrfCandidate[]
 *   -> 下一步把这两路数组喂给 rrfFuse({ vector: vectorRows, fts: ftsRows })！
 *
 * 【完整真实入参 / 出参示例（先看清数据长什么样，再思考逻辑）】
 * - 写入入参 upsertDocumentChunks(docId, chunks)：
 *   docId  = "handbook"
 *   chunks = [
 *     {
 *       id: "handbook#0",
 *       docId: "handbook",
 *       chunkIndex: 0,
 *       content: "报销超过5000元必须由副总裁审批，错误码 ERR_42P01 表示表不存在。",
 *       metadata: { source: "hr.md" },
 *       embedding: [0.012, -0.044, "...共 dimensions 个浮点数"]
 *     }
 *   ]
 *
 * - 双路检索返回值（searchByVector 与 searchByKeyword 返回格式完全一致，都是 RrfCandidate[]）：
 *   [
 *     {
 *       id: "handbook#0",
 *       content: "报销超过5000元必须由副总裁审批，错误码 ERR_42P01 表示表不存在。",
 *       metadata: { source: "hr.md" }
 *     }
 *   ]
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，绝不换名，严禁使用 any）】
 * 1. 导出类型 SqlClient（兼容 pg 的 PoolClient，也方便单测注入 Mock）：
 *    {
 *      query: (text: string, values?: readonly unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
 *      release: () => void;
 *    }
 *
 * 2. 导出类型 SqlPool（兼容 pg 的 Pool，也方便单测注入 Mock）：
 *    {
 *      query: (text: string, values?: readonly unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
 *      connect: () => Promise<SqlClient>;
 *    }
 *
 * 3. 导出类型 ChunkRecord：
 *    {
 *      id: string;
 *      docId: string;
 *      chunkIndex: number;
 *      content: string;
 *      metadata: Record<string, unknown>;
 *      embedding: readonly number[];
 *    }
 *
 * 4. 导出类型 KnowledgeStore：
 *    {
 *      initSchema: () => Promise<void>;
 *      upsertDocumentChunks: (docId: string, chunks: readonly ChunkRecord[]) => Promise<void>;
 *      searchByVector: (queryEmbedding: readonly number[], limit?: number) => Promise<RrfCandidate[]>;
 *      searchByKeyword: (queryText: string, limit?: number) => Promise<RrfCandidate[]>;
 *    }
 *
 * 5. 导出工厂函数：
 *    createKnowledgeStore(pool: SqlPool, dimensions: number = 1024): KnowledgeStore
 *
 * 【产品需求与边界要求（对照 C1-4 短精讲的 SQL，全程严禁字符串拼接用户输入防 SQL 注入！）】
 * - 参数校验：dimensions 必须是正整数，否则抛出 RangeError；
 * - initSchema()：
 *   - 依次执行建扩展与建表/建索引 SQL（注意：表结构里 vector(${dimensions}) 使用已校验的正整数维度）：
 *     1) CREATE EXTENSION IF NOT EXISTS vector;
 *     2) CREATE EXTENSION IF NOT EXISTS pg_trgm;
 *     3) CREATE TABLE IF NOT EXISTS knowledge_chunks (...)（列：id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, content TEXT NOT NULL, metadata JSONB NOT NULL DEFAULT '{}', embedding VECTOR(${dimensions}) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()）
 *     4) 建 HNSW 余弦索引（idx_chunks_embedding_hnsw）与 GIN 三元组索引（idx_chunks_content_trgm）。
 * - upsertDocumentChunks(docId, chunks)：
 *   - docId 为空或纯空白抛 RangeError；
 *   - 必须在数据库事务内执行（client = await pool.connect() -> BEGIN -> 先 DELETE FROM knowledge_chunks WHERE doc_id = $1 清掉该文档旧切片 -> 再循环 INSERT 新切片，向量用 JSON.stringify(chunk.embedding) 传给 $6::vector，metadata 用 JSON.stringify(chunk.metadata) 传给 $5::jsonb -> COMMIT）；
 *   - 途中任意报错必须 ROLLBACK 并重新抛错；finally 中无条件执行 client.release()（防止连接池泄露！）。
 * - searchByVector(queryEmbedding, limit = 10)：
 *   - limit 必须是正整数、queryEmbedding.length 必须等于 dimensions，否则抛 RangeError；
 *   - 用参数化 SQL 按 `embedding <=> $1::vector ASC LIMIT $2` 查询，把返回的 rows 映射为 RrfCandidate[]（每项 { id: String(row.id), content: String(row.content), metadata: (row.metadata as Record<string, unknown>) ?? {} }）。
 * - searchByKeyword(queryText, limit = 10)：
 *   - limit 必须是正整数，否则抛 RangeError；若 queryText.trim().length === 0 直接返回 []（不查库）；
 *   - 用 C1-4 讲义的 `ILIKE '%' || $1 || '%' OR word_similarity($1, content) > 0.15` 排序并 LIMIT $2，同样映射返回 RrfCandidate[]。
 */

import { meta } from "zod/v4/core";



// TODO: 先用 4 句纯中文白话把你的实现思路发给导师审核，通过后再在这里开始编码
//向量检索和字符串检索（三元组检索）输出类型
export type RrfCandidate = {
      id : string ;
      content : string ;
      metadata ?: Record<string,unknown> ;
};

//pool单连接的类型
export type SqlClient = {
     query : (text: string , values ?: readonly unknown[] ) => Promise<{ rows : Record<string,unknown>[]}> ;
     release : () => void ;
};

//pool连接的类型
export type SqlPool = {
    query : (text : string ,values ?: readonly unknown[]) => Promise<{ rows : Record<string,unknown>[]}> ;
    connect : () => Promise<SqlClient> ;
}

// 数据库chunk列的数据格式
export type ChunkRecord = {
    id : string ;
    docId : string ;
    chunkIndex : number ;
    content : string ;
    metadata : Record<string,unknown> ;
    embedding : readonly number[] ;
}


//该文件主函数工厂函数返回类型 
export type  KnowledgeStore = {
    initSchema : () => Promise<void> ;
    upsertDocumentChunks : (docId : string , chunks : readonly ChunkRecord[]) => Promise<void> ;
    searchByVector : (queryEmbedding : readonly number[], limit ?: number , metadataFilter ?: Record<string,unknown>) => Promise<RrfCandidate[]> ;
    searchByKeyword : (queryText : string , limit ?: number, metadataFilter ?: Record<string,unknown>) => Promise<RrfCandidate[]> ;
}


//  * 5. 导出工厂函数：
//  *    createKnowledgeStore(pool: SqlPool, dimensions: number = 1024): KnowledgeStore


export  function createKnowledgeStore(pool : SqlPool, dimensions : number = 1024 ) : KnowledgeStore {
       if(!Number.isInteger(dimensions) || dimensions <= 0){
            throw new RangeError(`dimensions is not integer : ${dimensions}`) ;
       };

       async function initSchema() : Promise<void> {
             const client : SqlClient = await pool.connect() ;
             try{
             
                await client.query(
                'CREATE EXTENSION IF NOT EXISTS vector ',
                );
                await client.query(
                    'CREATE EXTENSION IF NOT EXISTS pg_trgm' ,
                );
                await client.query(
                    `CREATE TABLE IF NOT EXISTS knowledge_chunks ( 
                        id TEXT PRIMARY KEY ,
                        doc_id TEXT NOT NULL ,
                        chunk_index INTEGER NOT NULL ,
                        content TEXT NOT NULL ,
                        metadata JSONB NOT NULL DEFAULT '{}' ,
                        embedding VECTOR(${dimensions}) NOT NULL ,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    )`
                ) ;
                await client.query(
                    `CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw
                    ON knowledge_chunks USING hnsw (embedding vector_cosine_ops)`
                );
                
                await client.query(
                    `CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm
                    ON knowledge_chunks USING gin (content  gin_trgm_ops)`
                );

                await client.query(
                    `CREATE INDEX IF NOT EXISTS idx_chunks_metadata_gin ON knowledge_chunks USING gin (metadata) `
                );


             }catch(err){
                 throw err;
             }finally{
                 client.release() ;
             }

             
       };

       async function upsertDocumentChunks(docId: string , chunks : readonly ChunkRecord[] ) : Promise<void>{
           if(docId === undefined || docId.trim().length === 0){
              throw new RangeError(`docId is not exist : ${docId}`) ;
           };
           const client : SqlClient = await  pool.connect() ;
           
           try{
               await client.query('BEGIN');
               await client.query(`DELETE FROM knowledge_chunks WHERE doc_id = $1`,[docId]) ;
               for(const chunk of chunks ){
                const embedding = JSON.stringify(chunk.embedding);
                const metadata = JSON.stringify(chunk.metadata) ;
                const id = chunk.id ;
                const chunkIndex = chunk.chunkIndex ;
                const content = chunk.content ;
                const docId = chunk.docId ;
                await client.query(`INSERT INTO knowledge_chunks VALUES ($1,$2,$3,$4,$5::jsonb,$6::vector)`,[id,docId,chunkIndex,content,metadata,embedding])
               } 
               await client.query('COMMIT');
           }catch(err){
              await client.query('ROLLBACK') ;
              throw err;
           }finally {
               client.release() ;
           }
           
       }

       async function searchByVector(queryEmbedding:readonly number[], limit : number = 10, metadataFilter ?: Record<string,unknown> ) :Promise<RrfCandidate[]>{
             if(!Number.isInteger(limit) || limit <= 0 
                || queryEmbedding.length !== dimensions
            ){
                throw new RangeError(`配置或格式不符合要求 , limit :${limit} ,queryEmbedding : ${queryEmbedding}`) ;
            }

            const hasFilter = metadataFilter !== undefined && Object.keys(metadataFilter).length > 0 ;


            

            try{
                const embedding = JSON.stringify(queryEmbedding) ;
                let result ;
                if(!hasFilter) {
                    result =await pool.query(
                    `SELECT id,content,metadata
                     FROM knowledge_chunks 
                     ORDER BY embedding <=> $1::vector ASC
                     LIMIT $2 `,[embedding,limit]
                    );
                }else{
                    result = await pool.query(
                        `SELECT id,content,metadata
                        FROM knowledge_chunks
                        WHERE metadata @> $3::jsonb 
                        ORDER BY embedding <=> $1::vector ASC
                        LIMIT $2 `,[embedding,limit,JSON.stringify(metadataFilter)]
                    );
                }
                

                let rows = result.rows ;
                rows =rows. map((row)=>({id:row['id'],content:String(row['content']),metadata: (row['metadata'] as Record<string,unknown> ?? {})}));  
                const results : RrfCandidate[] = [] ;
                for(const row of rows){
                    if(results.length > limit){
                        break ;
                    }
                    results.push(row as RrfCandidate) ;
                }
                return results ;
            }catch(err){
                throw err;
            }
       }


       async function searchByKeyword(queryText: string ,limit : number = 10, metadataFilter ?: Record<string,unknown>) :Promise<RrfCandidate[]> {
            if(!Number.isInteger(limit) || limit <= 0 ){
                throw new RangeError(`配置或格式不符合要求 , limit :${limit} `) ;
            };

            if(queryText.trim().length === 0 ){
                return  [] ;
            }
            const hasFilter = metadataFilter !== undefined && Object.keys(metadataFilter).length > 0 ;

            
            try{
                let result ;
                if(!hasFilter){
                     result = await pool.query(
                        `SELECT id,content,metadata 
                        FROM knowledge_chunks
                        WHERE content ILIKE '%' || $1 || '%'
                            OR word_similarity($1,content) > 0.15
                        ORDER BY 
                            (content ILIKE '%' || $1 || '%') DESC,
                            word_similarity($1,content) DESC
                        LIMIT $2` 
                        ,[queryText.trim(),limit]
                    );
                }else {
                     result = await pool.query(
                        `SELECT id, content ,metadata 
                        FROM knowledge_chunks
                        WHERE (content ILIKE '%' || $1 || '%' OR word_similarity($1,content) > 0.15)
                            AND  metadata @> $3::jsonb
                        ORDER BY
                            (content ILIKE '%' || $1 || '%') DESC,
                            word_similarity($1,content) DESC
                        LIMIT $2`,[queryText.trim(),limit,JSON.stringify(metadataFilter)]
                     )
                }

                let rows = result.rows ;
                rows =rows. map((row)=>({id:String(row['id']),content:String(row['content']),metadata: (row['metadata'] as Record<string,unknown> ?? {})}));  
                const results : RrfCandidate[] = [] ;
                for(const row of rows){
                    if(results.length > limit){
                        break ;
                    }
                    results.push(row as RrfCandidate) ;
                }
                return results ;
            }catch(err){
                throw err;
            }
       }

       return{initSchema,upsertDocumentChunks,searchByKeyword,searchByVector};

}

