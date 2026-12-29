/** PostgreSQL 16 (pgvector + pg_trgm) 知识库存储层：支持事务原子写入与 JSONB 元数据权限过滤。 */

import { meta } from "zod/v4/core";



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

