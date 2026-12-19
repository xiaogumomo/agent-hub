/**
 * 微型实战 5（Node.js 面试出镜率第一手写题）：手写核心 EventEmitter
 *
 * 【固定契约与统一变量名】
 * - 导出类型：
 *   export type EventListener = (...args: unknown[]) => void;
 *   export interface MiniEventEmitter {
 *     on(event: string, listener: EventListener): void;
 *     off(event: string, listener: EventListener): void;
 *     once(event: string, listener: EventListener): void;
 *     emit(event: string, ...args: unknown[]): boolean;
 *     listenerCount(event: string): number;
 *   }
 * - 导出工厂函数：
 *   export function createEventEmitter(): MiniEventEmitter
 *
 * 【推荐数据结构与统一变量名】
 * - listenersMap: Map<string, Map<EventListener, boolean>>
 *   外层 key = 事件名（如 'data'）
 *   内层 Map：key = 监听器函数 listener，value = isOnce（false 表示 on，true 表示 once）
 * - snapshot: [EventListener, boolean][]（emit 触发前先浅拷贝当前监听快照 [...bucket.entries()]）
 *
 * 【必须处理的 4 个生产/面试核心细节】
 * 1. on / once 注册后，emit(event, ...args) 按注册顺序透传全部 args，有监听器返回 true，无监听器返回 false
 * 2. once 监听器只执行 1 次：触发前先解绑再执行（防止监听器内部再次 emit 同事件导致无限递归！）
 * 3. 提前 off 取消：对尚未触发的 once 监听器调用 off(event, fn) 必须能精准取消；空桶顺手从 listenersMap 删除防内存泄漏
 * 4. emit 遍历安全：某监听器在执行期间调用 off 删除了其他监听器或自己，不能打乱本轮快照执行顺序
 */

import { env } from "process";


// TODO: 先用 3 句白话回复思路确认后，再在这里亲手实现导出类型与 createEventEmitter()


export type EventListener = (...args : unknown[]) => void ;
export interface MiniEventEmitter {
      on(event : string , listener : EventListener) : void ;
      off(event : string , listener : EventListener) : void ;
      once(event : string , listener : EventListener) : void ;
      emit(event : string , ...arg: unknown[]) : boolean ;
      listenerCount(event : string ) : number ;
}


export function  createEventEmitter() : MiniEventEmitter {
      const listenersMap = new Map<string,Map<EventListener,boolean>>() ;

      function on(event : string , listener : EventListener) : void {
           if(event.length !== 0 && listener !== undefined){ 
               if(listenersMap.get(event) === undefined){
                   const bucket = new Map() ;
                   listenersMap.set(event,bucket);
                   listenersMap.get(event)!.set(listener,false);
               }else{
                   listenersMap.get(event)!.set(listener,false);
               }
           }else{
               throw new RangeError('事件名或监听器不能为空');
           }
      }

      function off(event : string , listener : EventListener ) : void {
            if(event.length !== 0 && listener !== undefined){ 
                 if(!listenersMap.get(event)){
                    return
                 }               
                 if(listenersMap.get(event)?.get(listener) === undefined) {
                    return 
                 }         

                 const bucket = listenersMap.get(event);
              
                bucket!.delete(listener) ;
                if(bucket?.size === 0) {
                     listenersMap.delete(event) ;
                }
    
            }else{
               throw new RangeError('事件名或监听器不能为空');
           }
      }

      function  once(event : string , listener : EventListener ) : void {

             if(event.length !== 0 && listener !== undefined){ 

              if(listenersMap.get(event) === undefined){
                   const bucket = new Map() ;
                   listenersMap.set(event,bucket);
                   listenersMap.get(event)!.set(listener,true);
                   return ;
               }
                listenersMap.get(event)!.set(listener,true);
            }else{
                 throw new RangeError(`事件名或监听器不能为空`);
            }
            
      }

      function  emit(event : string , ...args : unknown[]) : boolean {
            if(event.length !== 0 ){ 
                if(listenersMap.get(event) === undefined) {
                     return false ;
                }
                const bucket = listenersMap.get(event) ;
                const snapshot = [...bucket!.entries()];

                for(const [fn,isOnce] of snapshot){
                    if(isOnce){
                        off(event,fn);
                        fn(...args);
                        continue ;
                    }
                    fn(...args) ;
                }


                return true ;



                 
            }else{
               return false ;
           }
      }

      function listenerCount(event : string ) : number {
            if(event.length === 0 ){
                 throw new RangeError(`事件名不能为空`);
            }

            const bucket = listenersMap.get(event) ;
            if(bucket  === undefined) {
                 return 0 ;
            }
            return bucket.size ;
      }


      return {listenerCount ,emit ,off ,on,once} ;

}
