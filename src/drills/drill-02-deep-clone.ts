/**
 * 微型实战 2（Node/TS 最高频白板手写）：深拷贝 deepClone（WeakMap 防循环引用）
 *
 * 【固定契约与统一变量名】
 * - 导出签名：
 *   export function deepClone<T>(value: T, seen = new WeakMap<object, unknown>()): T
 * - 核心变量名约定：
 *   - value: 当前要拷贝的值
 *   - seen: WeakMap<object, unknown>（记录“原对象 -> 已创建的新克隆对象”，用于打破循环引用）
 *   - clone: 新创建出来的目标对象 / 数组 / Map / Set
 *
 * 【必须处理的 6 种情况】
 * 1. 原始类型（string/number/boolean/undefined/symbol/bigint）、null、function：直接原样返回 value
 * 2. Date：返回 new Date(value.getTime())（注意 Date.prototype.getTime() 返回毫秒时间戳）
 * 3. RegExp：返回 new RegExp(value.source, value.flags)（source 是正则正文，flags 是修饰符如 'gi'）
 * 4. 命中循环引用：在创建空壳前先查 seen.has(value)，若命中直接 return seen.get(value) as T
 * 5. Array / Map / Set / 普通对象：
 *    - 【关键顺序】先创建空壳 clone -> 立刻 seen.set(value, clone) 登记 -> 再递归拷贝子元素填入 clone！
 *    - 普通对象用 Object.keys(value) 遍历自身可枚举属性（不要用 for...in 把原型链属性拷进来）
 *
 * 【真实输入/输出示例】
 * const obj: any = { name: 'agent', createdAt: new Date('2026-12-17'), tags: ['rag', 'mcp'] };
 * obj.self = obj; // 循环自引用！
 * const copy = deepClone(obj);
 * copy !== obj               // true
 * copy.self === copy         // true（指向新副本自己，不指向旧 obj，且不爆栈！）
 * copy.tags !== obj.tags     // true（改 copy.tags 不污染 obj.tags）
 */

// TODO: 先用 3 句白话回复思路确认后，再在这里亲手实现 export function deepClone(...)






export function deepClone<T>(value : T , seen = new WeakMap<object,unknown>()): T {
         if( value === null ||  typeof value !== 'object'){
             return value ;
         }
         if(value instanceof Date ){
             return new Date(value.getTime()) as T ;
         }
         if(value instanceof RegExp){
            return new RegExp(value.source, value.flags)  as T;
         }
         if(seen.has(value)){
             return seen.get(value) as T;
         }

         if(Array.isArray(value)){
            const  clone : unknown[] = []  ;
             seen.set(value,clone) ;
             for(const key of value){
                  clone.push(deepClone(key,seen)) ;
             }

             return clone  as T;
         }

         if(value instanceof Map){
             const clone = new Map() ;
             seen.set(value,clone) ;
             for (const [k,v] of value.entries() ){
                 clone.set(deepClone(k,seen),deepClone(v,seen));
             }

             return clone  as T ;
         }

         if(value instanceof Set){
             const clone = new Set() ;
             seen.set(value,clone) ;
             for(const key of value.keys()){
                clone.add(deepClone(key));
             }
             return clone as T;
         }

         const clone : Record<string,unknown>=  {} ;
         const record = value as Record<string,unknown> ;
         seen.set(value,clone) ;
         for(const key of Object.keys(record) ){
               clone[key] = deepClone(record[key],seen);
         }

         return clone as T;
 




}