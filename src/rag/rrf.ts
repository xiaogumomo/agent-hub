/**
 * 工单 04（下）-3：独立重写 RRF 倒数排名融合算法（彻底理解上游双路数据后的脱手重练！）
 *
 * 【在整条 RAG 数据流中的真实位置（现在你已经亲手写完上游两站！）】
 *   const vectorRows = await store.searchByVector(queryEmbedding, 10);  // 第 1 路：向量语义排序结果
 *   const ftsRows    = await store.searchByKeyword(queryText, 10);      // 第 2 路：字符/全文排序结果
 *   const fused      = rrfFuse({ vector: vectorRows, fts: ftsRows }, { k: 60, topK: 5 });
 *
 * 【完整真实入参 / 出参 JSON 示例】
 * - 入参 lists（对象的每个 key 是召回源名字 source，value 是该路按相关度排好序的 RrfCandidate[]）：
 *   {
 *     "vector": [
 *       { "id": "demo#0", "content": "报销超过5000元必须由副总裁审批", "metadata": { "source": "hr.md" } },  // rank = 1
 *       { "id": "demo#1", "content": "遇到错误码 ERR_42P01 说明表不存在", "metadata": { "source": "ops.md" } } // rank = 2
 *     ],
 *     "fts": [
 *       { "id": "demo#1", "content": "遇到错误码 ERR_42P01 说明表不存在", "metadata": { "source": "ops.md" } }, // rank = 1
 *       { "id": "demo#2", "content": "今天西湖天气晴朗", "metadata": { "source": "life.md" } }                   // rank = 2
 *     ]
 *   }
 *
 * - 出参 RrfResult[]（按 score 从高到低排好序、最多 topK 条；score 相同按 id 字典序升序）：
 *   [
 *     {
 *       "id": "demo#1",
 *       "content": "遇到错误码 ERR_42P01 说明表不存在",
 *       "metadata": { "source": "ops.md" },
 *       "score": 0.03252247488101534,     // = 1/(60+2) + 1/(60+1)，两路叠加冲到第 1！
 *       "ranks": { "vector": 2, "fts": 1 }
 *     },
 *     ...
 *   ]
 *
 * 【统一锁定的导出类型与函数契约（严禁使用 any）】
 * 1. export type RrfCandidate = { id: string; content: string; metadata?: Record<string, unknown> }
 * 2. export type RrfResult    = RrfCandidate & { score: number; ranks: Record<string, number> }
 * 3. export type RrfOptions   = { k?: number; topK?: number }
 * 4. export function rrfFuse(lists: Record<string, readonly RrfCandidate[]>, opts?: RrfOptions): RrfResult[]
 *
 * 【业务规则与边界】
 * - 默认值：k = 60，topK = 5；
 * - 校验：k 必须是有限正数（Number.isFinite(k) && k > 0），topK 必须是正整数（>= 1），否则抛 RangeError；
 * - 融合：遍历 lists 的每一路 [source, items]；同路内用 Set 防重复 id 刷分（只取最靠前排名）；跨路按 item.id 归桶累加 1 / (k + rank) 并写入 ranks[source] = rank；
 * - 输出：按 score 降序，同分用 a.id.localeCompare(b.id)（按字母顺序比较两个字符串大小）升序，最后 .slice(0, topK) 截断返回。
 */

// TODO: 不看旧代码，完全靠你现在对双路数据的理解独立写完，跑通 node --test test/rag-core.test.ts！


//  * 【在整条 RAG 数据流中的真实位置（现在你已经亲手写完上游两站！）】
//  *   const vectorRows = await store.searchByVector(queryEmbedding, 10);  // 第 1 路：向量语义排序结果
//  *   const ftsRows    = await store.searchByKeyword(queryText, 10);      // 第 2 路：字符/全文排序结果
//  *   const fused      = rrfFuse({ vector: vectorRows, fts: ftsRows }, { k: 60, topK: 5 });
//  *


export type RrfCandidate = { 
               id: string; 
               content: string; 
               metadata?: Record<string, unknown> 
            };

export type RrfResult = RrfCandidate & { 
                score: number; 
                ranks: Record<string, number> 
            };

export type RrfOptions   = { 
                k?: number; 
                topK?: number 
            } ;

//  * 4. export function rrfFuse(lists: Record<string, readonly RrfCandidate[]>, opts?: RrfOptions): RrfResult[]

export function rrfFuse(lists : Record<string ,readonly RrfCandidate[]> , opts : RrfOptions = { k :60 ,topK :5}) : RrfResult[] {
      const k = opts.k ?? 60 ;
      const topK = opts.topK ?? 5 ;
      if(!Number.isFinite(k) || k <= 0 || !Number.isInteger(topK) || topK <= 0 ){
             throw new RangeError(`k,topK配置错误，${k},${topK}`) ;
      }
      if(Object.keys(lists).length === 0) return [] ;

      const scoreMap = new Map<string,RrfResult>() ;

      for(const [routeName , items] of Object.entries(lists)){
             
                  const seen = new Set<string>();
                  let rank = 1 ;

                  for(const item of items){
                        
                        const id =item.id ;
                        const score = 1/ (k + rank) ;
                        if(!seen.has(id)){
                              seen.add(id) ;
                              let entry = scoreMap.get(id) ;
                              if(!entry){
                                    entry = {...item,score:0,ranks:{}}
                                    scoreMap.set(id,entry);
                              }
                                    entry.score += score ;
                                    entry.ranks[routeName] =  rank ++;
                              
                        }

                        
                  }
            
            
            
      }



      return Array.from(scoreMap.values()).sort((a,b)=>b.score -a.score || a.id.localeCompare(b.id)).slice(0,topK);
}