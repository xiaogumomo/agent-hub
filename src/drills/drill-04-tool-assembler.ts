/** 流式并发 tool_calls 分桶拼装器：按 index 累积碎片并升序组装。 */




export interface ToolCallChunk {
     index : number ;
     id ?:  string ;
     name ?:  string ;
     argumentsDelta ?: string ;
};

export interface AssembledToolCall {
    id : string ;
    name : string ;
    arguments : string ;
};

export interface ToolCallAssembler {
     push(chunk : ToolCallChunk) : void ;
     finalize() : AssembledToolCall[] ;
}



export function createToolCallAssembler() : ToolCallAssembler {
      const buckets =new  Map<number,AssembledToolCall>() ;

      function push(chunk:ToolCallChunk) : void {
          const index = chunk.index ;
          if(!Number.isInteger(index) || index < 0){
               throw new RangeError(`chunk 不符合规范`);
          }

          let bucket : AssembledToolCall | undefined= buckets.get(index) ;
          if(!bucket){
              bucket = {
                id : '',
                name : '' ,
                arguments : ''
              } 
              buckets.set(index,bucket);
          }
          const  id = chunk?.id ;
          const  name = chunk?.name ;
          const  argument = chunk?.argumentsDelta ;

          if(id !== undefined && bucket.id.length === 0 ){
                bucket!.id += id ;
          }

          if(name !== undefined && bucket.name.length === 0){
                bucket!.name += name ;
          }
          
          if(argument !== undefined){
                bucket!.arguments += argument ;
          }

          
          
      }


      function  finalize() : AssembledToolCall[]{

          if(buckets.size !== 0){
            return [...buckets.entries()].sort(([a1],[b1])=>a1-b1).map(([_,v])=>{
               if( v.name.length!== 0  && v.id.length !==  0){
                   return {id:v.id ,name : v.name ,arguments :v.arguments}
               }else{
                  throw new Error(`id,name 缺失`);
               }
            });
          }else {
             return [] ;
          }

      }

      return {finalize , push} ;
       
      
}