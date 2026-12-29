/** 深拷贝实现：基于 WeakMap 处理循环引用，兼容 Date/RegExp/Map/Set。 */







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