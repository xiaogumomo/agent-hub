/**
 * 工单 03（中） - 文件 1/2：通用 Tool 注册表（Zod 单源转 JSON Schema + 容错执行 + 防幻觉校验）
 *
 * 请你自己编写全部类型与函数头（严禁使用 any，遵循 verbatimModuleSyntax）：
 *
 * 1. 导出类型：
 *    - ToolExecutionResult（判别联合）:
 *        | { ok: true; data: unknown }
 *        | { ok: false; error: string }
 *    - AgentTool<TSchema extends z.ZodType = z.ZodType>: {
 *        name: string;
 *        description: string;
 *        parameters: TSchema;
 *        execute: (args: z.infer<TSchema>, signal?: AbortSignal) => Promise<unknown> | unknown;
 *      }
 *    - ToolRegistry: {
 *        toLlmDefinitions: () => LlmToolDefinition[];
 *        executeToolCall: (call: ToolCall, signal?: AbortSignal) => Promise<ToolExecutionResult>;
 *      }
 *
 * 2. 导出辅助工厂函数（保留具体泛型推断，注册工具时 args 自动有强类型！）：
 *    - defineTool<TSchema extends z.ZodType>(tool: AgentTool<TSchema>): AgentTool<TSchema>
 *      实现很简单：直接 return tool;
 *
 * 3. 导出注册表工厂：createToolRegistry(tools: readonly AgentTool[]): ToolRegistry
 *    - 内部用 Map<string, AgentTool> 按 tool.name 建立索引（遇到重名工具直接抛错防止静默覆盖）；
 *    - toLlmDefinitions(): 遍历所有工具，返回 LlmToolDefinition[]：
 *      { type: 'function', function: { name: t.name, description: t.description, parameters: z.toJSONSchema(t.parameters) as Record<string, unknown> } }
 *    - executeToolCall(call, signal): 严格按以下 4 步执行（前 3 步失败都返回 { ok: false, error }，绝不炸掉 Agent 循环！）：
 *      (1) 按 call.name 查工具，找不到返回 { ok: false, error: `Unknown tool: ${call.name}` }；
 *      (2) 用 try/catch 执行 JSON.parse(call.arguments)，若抛错返回 { ok: false, error: `Invalid JSON arguments: ...` }；
 *      (3) 用 tool.parameters.safeParse(rawArgs) 校验，失败返回 { ok: false, error: `Invalid arguments:\n${z.prettifyError(parsed.error)}` }；
 *      (4) 用 try/catch 执行 await tool.execute(parsed.data, signal)：
 *          - 若 signal?.aborted 为 true，直接重新 throw err（让外层立刻取消整条请求）；
 *          - 否则捕获普通业务报错返回 { ok: false, error: err instanceof Error ? err.message : String(err) }；
 *          - 成功返回 { ok: true, data }。
 *
 * 4. 导出默认内置工具组：createBuiltinTools(): AgentTool[]
 *    - 工具 1：name = 'get_current_time'，可选参数 timezone?: string，返回 { iso: string, formatted: string, timezone: string }
 *    - 工具 2：name = 'task_board'，管理内存任务列表：
 *      参数：{ action: z.enum(['add', 'list']), title: z.string().min(1).optional(), priority: z.enum(['low', 'medium', 'high']).optional() }
 *      - action === 'add' 时若缺 title 抛错（触发自纠），否则添加 { id, title, priority: priority ?? 'medium' } 并返回新建任务；
 *      - action === 'list' 时返回全部任务（若传了 priority 则按 priority 过滤）。
 */

// TODO: 请从这里开始编写你的 TypeScript 代码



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

