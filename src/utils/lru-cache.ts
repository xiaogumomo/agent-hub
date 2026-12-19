/**
 * 裸写 Coding 第 3 题（高频面试白板 Top 3）：手写 O(1) LRU Cache（最近最少使用缓存）
 *
 * 【题目要求（无逐行步骤注释！请先发 3 句思路给导师审核再自己敲）】
 * 实现一个固定容量的 LRU（Least Recently Used）缓存工厂函数 createLruCache<K, V>(capacity: number)：
 * - 当容量已满且要写入一个**全新 key** 时，自动淘汰**最久没有被访问（get 或 set）过**的那一项；
 * - 每次 get(key) 命中、或 set(key, value) 更新已有 key 时，该项都要被刷新为“最近刚使用过”！
 * - 要求 get 和 set 的平均时间复杂度均为 O(1)！
 *   （提示：JavaScript 原生 Map 严格按插入顺序维护键值对，且 Map.prototype.keys().next().value 可在 O(1) 拿到最早插入的那个 key！）
 *
 * 【完整示例】
 *   const cache = createLruCache<string, number>(2);
 *   cache.set('a', 1); // 顺序：[a]
 *   cache.set('b', 2); // 顺序：[a, b]
 *   cache.get('a');    // 命中返回 1，a 刷新到最新 -> 顺序：[b, a]
 *   cache.set('c', 3); // 容量已满，淘汰最久未用的 b -> 顺序：[a, c]
 *   cache.get('b');    // 已被淘汰 -> 返回 undefined
 *   cache.get('a');    // 返回 1
 *
 * 【统一锁定的导出类型与函数契约（严禁使用 any）】
 * 1. export type LruCache<K, V> = {
 *      get: (key: K) => V | undefined;
 *      set: (key: K, value: V) => void;
 *      has: (key: K) => boolean;
 *      size: () => number;
 *    };
 * 2. export function createLruCache<K, V>(capacity: number): LruCache<K, V>
 *    - capacity 必须是正整数（>= 1），否则立即抛出 RangeError。
 */

// TODO: 等早轮 6 题做完后，先发 3 句白话思路再在这里亲手敲！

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
