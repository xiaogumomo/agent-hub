/** 并发受限异步执行池：严格保序与错误快速中断。 */

export async function asyncPool<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  //判断进入的值是否符合要求（守卫）
  if(!Number.isInteger(limit) || limit <= 0){
    throw new RangeError('limit is not integer or limit < 0');
  }
  if(items.length === 0){
     return [] ;
  }
  //定义所需要的窗口数和储存结果的变量

  const results  = new Array<R>(items.length);
  const windowCount = Math.min(limit , items.length);
  let aborted = false ;
  let nextindex = 0 ;
  //窗口函数workWindow():vaid 真正处理函数的地方
   async function workWindow():Promise<void> {
    while(!aborted){
       const ids = nextindex++ ;
       const item = items[ids] as T ; 
       if(ids >= items.length) return ;
    try{
       results[ids] = await worker(item,ids);
    }catch(err){
       aborted = true ;
       throw err ;
    }
       
    }    
      
  }

  //Promise.all管并发
   await Promise.all(Array.from({length:windowCount},()=>workWindow()));
   return results ;
}
