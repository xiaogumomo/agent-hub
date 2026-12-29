/** 倒数排名融合（Reciprocal Rank Fusion）算法实现。 */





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