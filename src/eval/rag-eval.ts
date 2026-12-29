/** RAG 检索质量自动化评测器：计算 Recall@K 与 MRR 指标。 */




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

