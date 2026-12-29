/** 基于 Zod v4 的工具注册中心：自动派生 JSON Schema 并统一执行参数校验与错误包装。 */

import {z} from 'zod' ;
import type { LlmToolDefinition } from '../llm/deepseek-client.ts';
import type { ToolCall } from '../llm/deepseek-client.ts';
export type ToolExecutionResult = 
          | { ok :true ; data : unknown }
          | { ok :false  ; error : string }

export type AgentTool<TSchema extends z.ZodType = z.ZodType> = {
          name : string ;
          description : string ;
          parameters : TSchema ;
          execute : (args : z.infer <TSchema> , signal ?: AbortSignal) => Promise<unknown> | unknown ;
} ;


// 定义两函数的类型
export type ToolRegistry = {
          toLlmDefinitions : () => LlmToolDefinition[] ;//放工具
          executeToolCall : (call : ToolCall , signal ?: AbortSignal) => Promise<ToolExecutionResult>; //找工具并使用
} ;



export function defineTool<TSchema extends z.ZodType>(tool : AgentTool<TSchema> ): AgentTool<TSchema>{
     return tool ;
}




export function createToolRegistry(tools : readonly AgentTool<any>[]) : ToolRegistry {
        const toolsMap = new Map<string , AgentTool>() ;
        for (const tool of tools){
                const name = tool.name ;
                if(toolsMap.get(name)){
                    throw new Error('存在已有的工具');
                }
                toolsMap.set(name,tool);

        }

        function  toLlmDefinitions() :LlmToolDefinition[] {

            const result :LlmToolDefinition[] = [] ;

            [...toolsMap.values()].map((tool)=>result.push({
                        type:'function',
                        function : {
                            name:tool.name,
                            description : tool.description,
                            parameters:z.toJSONSchema(tool.parameters) as Record<string , unknown >
                            }
             }));

             return result ;
            
        }


       async function executeToolCall(call : ToolCall,signal ?: AbortSignal) :Promise<ToolExecutionResult>{
               
               const tool = toolsMap.get(call.name);
               if(!tool){
                 return {ok:false  , error: `Unknown tool: ${call.name}`};
               }
               let rawArgs ;
               try{
                   rawArgs = JSON.parse(call.arguments) ;
               }catch(err){
                   return {ok: false, error: `Invalid JSON arguments: ...`}
               }
               
                let  parsed = tool.parameters.safeParse(rawArgs);
    
                if(!parsed.success){
                    return {ok:false , error: `Invalid arguments:\n${z.prettifyError(parsed.error)}`}
                }             
                try{
                    if(signal?.aborted){
                        throw new Error('已经主动关闭') ;
                    }
                    const data  = await  tool.execute(parsed.data , signal);
                    return {ok:true,data} ;
                }catch(err){
                    if(signal?.aborted){
                        throw err ;
                    }
                    return { ok: false, error: err instanceof Error ? err.message : String(err) }
                }

        }


        return {toLlmDefinitions ,executeToolCall} ;
         


         
}


export function createBuiltinTools() : AgentTool<any>[]  {


    const tasks : Array<{id : number ; title:string ,priority : 'low' | 'medium' | 'high' }> = [] ;
    let nextid = 1 ;
    const  getCurrentTime = defineTool ({
         name :  'get_current_time',
         description  : '获取当前服务器的准确时间和日期',
         parameters : z.object({
            timezone : z.string().min(1).optional()
         }),
         execute : ({timezone}) => {
            const tz = timezone ?? 'Asia/Shanghai' ;
            const now = new Date() ;
            return {
                iso : now.toISOString(),
                formatted : now.toLocaleString('zh-CN',{timeZone : tz}) ,
                timezone : tz ,
            } ;
        
        }
    });


    const  taskBoard = defineTool({
           name : 'task_board',
           description : '管理内存任务列表',
           parameters : z.object({
               action : z.enum(['add','list']),
               title : z.string().min(1).optional(),
                priority : z.enum(['low','medium','high']).optional()
           })  ,
           execute : ({action,title,priority})=>{
               if(action === 'add'){
                   if(title === undefined){
                     throw new Error('工具缺title了');
                   }
                   const task = {id:nextid++, title, priority: priority ?? 'medium'} ;
                    tasks.push(task) ;
                   return  task ;
               }
               if(action === 'list'){
                   return priority ?  tasks.filter((t)=>t.priority === priority ) :  [...tasks] ;
               }
           }
    })
    return [getCurrentTime ,taskBoard] ;
}

