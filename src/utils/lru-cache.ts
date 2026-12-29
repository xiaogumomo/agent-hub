/** O(1) 时间复杂度 LRU 缓存实现。 */


export type LruCache<K,V> = {
     get : (key : K) => V | undefined ;
     set : (key : K, value : V) => void ;
     has : (key : K) =>boolean ;
     size : () => number ; 
};

export function createLruCache<K,V>(capacity: number) : LruCache<K,V>{
    if(!(Number.isInteger(capacity)) || capacity <= 0){
           throw new RangeError(`capacity:${capacity} ,capacity不符合规范（正整数）`);
    } 
    const LRUcache = new Map<K,V>() ;
     
     function get( key : K) : V|undefined {
          if(!LRUcache.has(key)){
              return undefined ;
          }
          const value = LRUcache.get(key) as V;
          LRUcache.delete(key);
          LRUcache.set(key,value);
          return value ;
          
     };
     
     function set( key : K , value : V) :  void {
            if(LRUcache.get(key)){
                LRUcache.delete(key);
            }else if(LRUcache.size >=  capacity){
                const oldKey = LRUcache.keys().next().value  as K;
                LRUcache.delete(oldKey) ;
            }
            LRUcache.set(key,value) ;
     }


     function has( key: K) : boolean {
          return LRUcache.has(key) ;
     }


     function size() : number {
         return LRUcache.size ;
     }

     return { size ,has ,get ,set} ;
}
