/** MCP Streamable HTTP 客户端与本地工具适配器。 */

import { json, properties } from "zod";
import type { ToolExecutionResult, ToolRegistry } from "../agent/tools.ts";
import type { LlmToolDefinition, ToolCall } from "../llm/deepseek-client.ts";
import { error } from "console";
import { chunkText } from "../rag/chunker.ts";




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


