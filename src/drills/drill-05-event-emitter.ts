/** 轻量级 EventEmitter 实现：支持 once 防重入、提前解绑与派发快照保护。 */

import { env } from "process";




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
