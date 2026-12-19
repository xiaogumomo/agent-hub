/**
 * 工单 06（中）：RAG 检索层自动化量化评测引擎（Recall@K 与 MRR —— 简历量化数据生成器！）
 *
 * 【在整条系统中的位置】
 *   平时改完 chunkSize、overlap 或从“纯向量检索”升级成“混合 RRF 检索”，不能凭感觉说“更准了”。
 *   把一组黄金测试题 cases 和检索函数 retrieveFn 交给 evaluateRetrieval(cases, retrieveFn, topK)，
 *   就能毫秒级算出两个硬指标：
 *     - Recall@K（前 K 条召回率）= 命中题数 / 总题数（范围 0 ~ 1）
 *     - MRR（平均倒数排名）       = 每题 (1 / 首次命中排名，未命中记 0) 的平均值（范围 0 ~ 1）
 *
 * 【完整真实入参 / 出参 JSON 示例】
 * - 入参 cases（3 道评测题）：
 *   [
 *     { "query": "杭州住宿限额", "expectedDocIds": ["policy-2026"] },
 *     { "query": "ERR_AGH_9007", "expectedDocIds": ["ops-manual"] },
 *     { "query": "年假几天",     "expectedDocIds": ["hr-leave"] }
 *   ]
 * - 假设 retrieveFn 分别返回：
 *   - 第 1 题 -> [{ id: "policy-2026#0" }, { id: "other#0" }]   => 第 1 名命中！firstHitRank = 1，MRR贡献 = 1/1 = 1.0
 *   - 第 2 题 -> [{ id: "noise#0" }, { id: "ops-manual#1" }]    => 第 2 名命中！firstHitRank = 2，MRR贡献 = 1/2 = 0.5
 *   - 第 3 题 -> [{ id: "other#0" }]                            => 未命中！     firstHitRank = null，MRR贡献 = 0
 *
 * - 出参 EvalReport：
 *   {
 *     "total": 3,
 *     "topK": 5,
 *     "recallAtK": 0.6666666666666666,   // = 2 / 3
 *     "mrr": 0.5,                        // = (1 + 0.5 + 0) / 3
 *     "details": [
 *       { "query": "杭州住宿限额", "hit": true,  "firstHitRank": 1,    "retrievedIds": ["policy-2026#0", "other#0"] },
 *       { "query": "ERR_AGH_9007", "hit": true,  "firstHitRank": 2,    "retrievedIds": ["noise#0", "ops-manual#1"] },
 *       { "query": "年假几天",     "hit": false, "firstHitRank": null, "retrievedIds": ["other#0"] }
 *     ]
 *   }
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，严禁使用 any）】
 * 1. 导出类型 EvalCase：
 *    {
 *      query: string;
 *      expectedDocIds: readonly string[];
 *    }
 *
 * 2. 导出类型 EvalCaseDetail：
 *    {
 *      query: string;
 *      hit: boolean;
 *      firstHitRank: number | null;
 *      retrievedIds: string[];
 *    }
 *
 * 3. 导出类型 EvalReport：
 *    {
 *      total: number;
 *      topK: number;
 *      recallAtK: number;
 *      mrr: number;
 *      details: EvalCaseDetail[];
 *    }
 *
 * 4. 导出类型 RetrieveFn：
 *    (query: string, topK: number) => Promise<readonly { id: string }[]>
 *
 * 5. 导出函数：
 *    evaluateRetrieval(cases: readonly EvalCase[], retrieveFn: RetrieveFn, topK: number = 5): Promise<EvalReport>
 *
 * 【产品需求与边界要求】
 * - topK 必须是正整数（>= 1），否则抛出 RangeError；
 * - 若 cases.length === 0，直接返回 { total: 0, topK, recallAtK: 0, mrr: 0, details: [] }；
 * - 命中判定规则（同时兼容整篇 docId 和切片 id 如 "ops-manual#0"）：
 *   对于检索返回的某条 id，只要 expectedDocIds 中存在某项 expectedId 满足：
 *   `id === expectedId || id.startsWith(`${expectedId}#`)`（String.prototype.startsWith：判断字符串是否以指定前缀开头），就算命中！
 * - 对每道题 c：
 *   - 调 await retrieveFn(c.query, topK)，用 .slice(0, topK) 截断确保最多看前 topK 条，提取 retrievedIds = results.map(r => r.id)；
 *   - 从下标 0 开始找第一条命中的位置 i，找到则 firstHitRank = i + 1（1-based），否则为 null；
 *   - 累加 hitCount 与 mrrSum（命中则加 1 / firstHitRank），记录 EvalCaseDetail；
 * - 最终返回 { total: cases.length, topK, recallAtK: hitCount / cases.length, mrr: mrrSum / cases.length, details }。
 */

// TODO: 这份评测引擎非常短小清晰（约 45 行），直接开敲吧！



export type EvalCase = {
     query : string ;
     expectedDocIds : readonly string[] ; //放置数据id位置
} ;


export  type EvalCaseDetail = {
      query : string ;
      hit : boolean ;
      firstHitRank  : number | null  ;
      retrievedIds : string[] ;
};

export type EvalReport = {
     total :  number ;
     topK : number ;
     recallAtK : number ;
     mrr : number ;
     details :  EvalCaseDetail[] ;
}


export type RetrieveFn = (query:string , topK : number) => Promise<readonly { id : string}[]> ;


export async function evaluateRetrieval(cases : readonly EvalCase[], retrieveFn : RetrieveFn , topK : number = 5) : Promise<EvalReport> {
       if(!Number.isInteger(topK) || topK <= 0 ) {
             throw new RangeError (`topK 不符合规范（>=1）, ${topK}`) ;
       }
       let  hitCount = 0 ;
       let  mrrSum = 0 ;
       const details : EvalCaseDetail[] = [] ;
       

       if(cases.length === 0) return { total : 0 , topK, recallAtK: 0 ,mrr :0 , details : []} ;
       for(const c of cases){
            const query = c.query ;
            const results = (await retrieveFn(query,topK)).slice(0,topK);
            const expectedId = c.expectedDocIds[0] ;
            let retrievedIds = results.map(r => r.id) ;
            let hit = false ;
            let firstHitRank: number | null = null ;
            for(let i = 0 ; i < topK ; i ++){
                const result = results[i] ;
                if(result != undefined){
                    const id = result['id'] ;
                    if(c.expectedDocIds.some((expectedId)=> id === expectedId || id.startsWith(`${expectedId}#`))){
                        hitCount ++ ;
                        hit = true ;
                        firstHitRank = i+1 ;
                        mrrSum += 1/firstHitRank ;
                        break ;
                    }
                }

            }
            details.push({hit,retrievedIds,firstHitRank,query});

       }

       return {total:cases.length ,topK ,recallAtK : hitCount/cases.length ,mrr : mrrSum/cases.length,details} ;
       
}

