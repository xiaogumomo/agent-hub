/**
 * 工单 06（上）- 文件 2/2：MCP（Streamable HTTP）客户端适配器（下游调用方：零改造接入 runAgentLoop！）
 *
 * 【在整条系统数据流中的位置（刚刚写完上游 POST /mcp，现在写下游 Client 对接它！）】
 *   const mcpRegistry = await createMcpClientRegistry('http://127.0.0.1:3000/mcp');
 *   // 1. 内部发 POST /mcp (method: 'initialize') 握手
 *   // 2. 内部发 POST /mcp (method: 'tools/list') 动态拉取远端工具清单
 *   // 3. 返回一个标准 ToolRegistry！直接塞进工单 03 的 runAgentLoop({ registry: mcpRegistry, ... })！
 *   // 4. 当模型在 ReAct 里调用工具时，executeToolCall 自动发 POST /mcp (method: 'tools/call') 远端执行并带回结果！
 *
 * 【完整真实数据转换示例】
 * - 远端 tools/list 返回的单项：
 *   { "name": "task_board", "description": "管理内存任务列表", "inputSchema": { "type": "object", "properties": { ... } } }
 * - 本适配器 toLlmDefinitions() 转换给 DeepSeek 的单项（把 inputSchema 映射回 parameters）：
 *   { "type": "function", "function": { "name": "task_board", "description": "管理内存任务列表", "parameters": { "type": "object", "properties": { ... } } } }
 *
 * - 当 runAgentLoop 调用 executeToolCall({ id: "call_1", name: "task_board", arguments: "{\"action\":\"add\",\"title\":\"写Client\"}" }) 时：
 *   ① 先 JSON.parse(call.arguments) 解析成对象（坏 JSON 直接返回 { ok: false, error: 'Invalid JSON arguments' } 不崩溃！）
 *   ② 发 POST endpointUrl：
 *      { "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "task_board", "arguments": { "action": "add", "title": "写Client" } } }
 *   ③ 收到远端响应：
 *      { "jsonrpc": "2.0", "id": 3, "result": { "content": [{ "type": "text", "text": "{\"id\":1,\"title\":\"写Client\"}" }], "isError": false } }
 *   ④ 若 isError 为 true -> 返回 { ok: false, error: text }；
 *      若 isError 为 false -> 返回 { ok: true, data: text }！
 *
 * 【统一锁定的导出类型与函数契约（严禁使用 any）】
 * 1. 导出类型 McpClientOptions：
 *    {
 *      fetchImpl?: typeof fetch;        // 默认 globalThis.fetch
 *      headers?: Record<string, string>; // 可选自定义请求头（例如鉴权 Authorization）
 *      signal?: AbortSignal;            // 初始化握手阶段的可选取消信号
 *    }
 *
 * 2. 导出异步工厂函数：
 *    createMcpClientRegistry(endpointUrl: string, opts?: McpClientOptions): Promise<ToolRegistry>
 *
 * 【产品需求与边界要求】
 * - endpointUrl 为空或纯空白抛 RangeError；
 * - 封装一个内部小函数 callRpc(method: string, params: Record<string, unknown>, signal?: AbortSignal)：
 *   - 维护递增数字 rpcId（从 1 开始）；
 *   - POST endpointUrl，headers 合并 { 'Content-Type': 'application/json', ...(opts?.headers ?? {}) }，body 为 JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params })，透传 signal；
 *   - HTTP 非 2xx -> 抛 Error(`MCP HTTP ${res.status}`)；
 *   - 响应 JSON 里带有 error 字段 -> 抛 Error(`MCP RPC error ${json.error.code}: ${json.error.message}`)；
 *   - 正常返回 json.result。
 * - 初始化时依次调：
 *   1) await callRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agent-hub-client', version: '0.1.0' } }, opts?.signal);
 *   2) const listResult = await callRpc('tools/list', {}, opts?.signal) as { tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> };
 *      取出 remoteTools = listResult.tools ?? [] 保存到闭包中。
 * - 返回的 ToolRegistry 实现：
 *   - toLlmDefinitions()：把 remoteTools 映射为 LlmToolDefinition[]（description 兜底 ''，parameters 兜底 { type: 'object', properties: {} }）；
 *   - executeToolCall(call, signal)：
 *     - 先用 try/catch 执行 JSON.parse(call.arguments)，失败直接返回 { ok: false, error: 'Invalid JSON arguments' }；
 *     - 在 try/catch 中调 callRpc('tools/call', { name: call.name, arguments: parsedArgs }, signal)：
 *       - 取 content 数组中所有 text 项用 '\n' 拼成字符串 combinedText（可用 .map(c => c.text ?? '').join('\n')）；
 *       - 若 result.isError 为 true -> 返回 { ok: false, error: combinedText || 'Remote MCP tool failed' }；
 *       - 否则返回 { ok: true, data: combinedText }；
 *     - catch (err)：若 signal?.aborted 直接重新 throw err（配合上层断连取消！）；否则返回 { ok: false, error: err instanceof Error ? err.message : String(err) }。
 */

import { json, properties } from "zod";
import type { ToolExecutionResult, ToolRegistry } from "../agent/tools.ts";
import type { LlmToolDefinition, ToolCall } from "../llm/deepseek-client.ts";
import { error } from "console";
import { chunkText } from "../rag/chunker.ts";

// TODO: 这份适配器和你刚写完的 mcp-server.ts 完美镜像对称，约 70 行，先发 2 句思路确认或直接开敲！



//连接配置
export type McpClientOptions = {
     fetchImpl ?: typeof fetch ;// 发送请求调用的方法
     headers ?: Record<string, string> ; //自定义请求头
     signal ?: AbortSignal ; //取消控制器配置     
}


export async function createMcpClientRegistry(endpointUrl : string ,opts ?: McpClientOptions) : Promise<ToolRegistry> {
       const fetchImpl =  opts?.fetchImpl ?? globalThis.fetch ;
       const headers = opts?.headers ?? {} ;
       const signal = opts?.signal ;
       let rpcId = 1 ; 

       if(endpointUrl === undefined || endpointUrl.trim().length ===  0 ){
              throw new RangeError(`endpointUrl 不符合规范（不为空）, endpointUrl : ${endpointUrl}`) ;
       };

       type resjson = {
            jsonrpc : string ;
            id : string ;
            error ?: {
                code : number ;
                message : string ;
            };
            result ?: {
                content : Array<{
                       type : string ;
                       text : string ;
                }> ,
                
                isError : boolean ;
            }
            
       }


       async function callRpc(method : string , params : Record<string, unknown> , signal ?: AbortSignal) : Promise<Record<string,unknown>>{
                    const res = await fetchImpl(endpointUrl,{
                        headers :{
                            ...headers,
                            'Content-Type' : 'application/json',    
                             
                        },
                        method : 'POST',
                        signal,
                        body : JSON.stringify({
                             jsonrpc : '2.0' ,
                             id : rpcId ++ ,
                             method ,
                             params ,
                        }),
                    })  ;
                    
                    const status = res.status ;
                    if(!(status>=200 && status < 300)){
                         throw new Error(`MCP HTTP ${status}`) ;
                    }

                    const json  = await res.json() as resjson;
                    if(json.error !== undefined){
                          throw new Error(`MCP RPC error ${json.error.code} ,${json.error.message}`)
                    };

                    
                         return json.result! ;
    

       } 



        await callRpc('initialize',{protocolVersion: '2025-03-26', capabilities: {} ,clientInfo: { name: 'agent-hub-client' ,version : '0.1.0' } },signal);
        const listResult = await callRpc('tools/list', {}, opts?.signal ) as {tools?: Array<{name: string; description?: string; inputSchema?: Record<string,unknown>}> };
        const remoteTools = listResult.tools ?? [] ;


        function  toLlmDefinitions() : LlmToolDefinition[]{
            const result : LlmToolDefinition[] = remoteTools.map((remoteTool)=>{
                   return {
                     type : 'function',
                     function : {
                          name : remoteTool.name ,
                          description : remoteTool.description ?? '' ,
                          parameters : remoteTool.inputSchema ?? {type : 'object' , properties : {} } ,
                     }
                   }
            });
            return result ;
        }


        async function executeToolCall( call: ToolCall,signal?: AbortSignal) : Promise<ToolExecutionResult> {
            try{
                JSON.parse(call.arguments);
            }catch(err){
                return {ok:false , error : 'Invalid JSON arguments'} ;
            }

            try{
                const result = await callRpc('tools/call',{name: call.name ,arguments :JSON.parse(call.arguments)},signal) ;

                const contents =result.content as Array<{ type: string , text : Record<string,unknown>}> ;
                const  combinedText = contents.map((content)=>{
                    return content.text ?? '';
                }).join('\n');

                if(result.isError){
                     return {ok:false , error : 'Remote MCP tool failed '} ;
                }
                

                return { ok : true , data : combinedText} ;
                
                

            }catch(err){
                if(signal?.aborted){
                    throw err ;
                }

                return { ok : false , error : err instanceof Error ?  err.message : String(err)} ;

            }
            
        
        }


        return {executeToolCall,toLlmDefinitions} ;


}


