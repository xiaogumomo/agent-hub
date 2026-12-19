/**
 * 带并发上限的异步任务池（工单前置 Coding 复检，后续工单 04 批量 Embedding 直接复用）
 *
 * 硬性要求：
 * 1. limit 必须是正整数，否则抛出 RangeError；
 * 2. items 为空数组时直接返回 []；
 * 3. 任意时刻运行中的 worker 数量严格不超过 limit，且不多起超过 items.length 的窗口；
 * 4. 返回结果数组与输入 items 严格一一对应保序；
 * 5. 任意 worker 抛错时，阻断其他窗口继续领取新任务，并立刻向外 reject 该错误。
 *
 * 运行验收命令：pnpm run test:pool && pnpm run typecheck
 */
export async function asyncPool<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  // TODO: 请在这里用「多窗口 + 共享取号机」思路独立实现（限时 15 分钟，严禁使用 any）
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
