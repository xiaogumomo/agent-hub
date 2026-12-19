/**
 * 微型实战 7（高频 JS/TS 工程白板 · 正式封盘之作！）：手写 myPromiseAll & myPromiseAllSettled
 *
 * 【固定契约与统一变量名】
 * - 导出类型：
 *   export type SettledResult<T> =
 *     | { status: 'fulfilled'; value: T }
 *     | { status: 'rejected'; reason: unknown };
 * - 导出函数：
 *   export function myPromiseAll<T>(items: Iterable<T | PromiseLike<T>>): Promise<T[]>
 *   export function myPromiseAllSettled<T>(items: Iterable<T | PromiseLike<T>>): Promise<SettledResult<T>[]>
 * - 统一变量名约定：
 *   - list: Array.from(items)（把 Set / 数组等任意可迭代对象统一转为数组）
 *   - results: 结果数组（按输入下标 results[index] 写入保序，绝不能用 push！）
 *   - completed: 已完成计数（必须靠 completed === list.length 判断结束，绝不能用 results.length！）
 *
 * 【真实输入/输出示例】
 * 1. myPromiseAll([Promise.resolve('慢').then(delay), '同步值', Promise.resolve('快')])
 *    -> 按输入顺序 resolve ['慢', '同步值', '快']
 * 2. myPromiseAll([]) -> 立刻 resolve []（绝不能永远 pending！）
 * 3. myPromiseAll([delayOk(50), delayFail(10, 'boom')]) -> 10ms 时立刻 reject 'boom'
 * 4. myPromiseAllSettled([Promise.resolve(1), Promise.reject('err'), 3])
 *    -> resolve [
 *         { status: 'fulfilled', value: 1 },
 *         { status: 'rejected', reason: 'err' },
 *         { status: 'fulfilled', value: 3 }
 *       ]
 */


export type SettledResult<T> = 
    | {status : 'fulfilled' ; value : T}
    | {status : 'rejected' ; reason : unknown} ;

export async function myPromiseAll<T>(items : Iterable<T | PromiseLike<T>>) : Promise<T[]>{
    const list = Array.from(items) ;
    if(items === undefined || list.length === 0) {
        return [] ;
    }
    const results: T[] = [] ;
    let completed =  0 ;
    return new Promise((resolve,reject)=>{
        list.forEach((promise,index)=>{
         Promise.resolve(promise).then((value)=>{
            results[index] = value ;
            completed++ ;
            if(completed === list.length){
                resolve(results) ;
            }
         },
         (error)=> {
            reject(error) ;
         }

         )
        })
    })
     
}


export async function myPromiseAllSettled<T>(items: Iterable<T | PromiseLike<T>>): Promise<SettledResult<T>[]> {
    const promises = Array.from(items) ;
    if(items === undefined || promises.length === 0 ){
        return [] ;
    }
    let count = 0 ;
    const results : SettledResult<T>[]  = [] ;

    return new Promise((resolve,_)=>{
         promises.forEach((promise,index)=>{
            Promise.resolve(promise).then(
                (value)=> {
                    results[index] = {status:'fulfilled',value };
                    count++ ;
                    if(count === promises.length) {
                        resolve(results) ;
                    }
                },
                (error) => {
                    results[index] = {status : 'rejected',reason:error};
                    count ++ ;
                    if(count === promises.length) {
                        resolve(results) ;
                    }
                }
            )
         })
    })
        
}