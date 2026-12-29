/** MCP Streamable HTTP 服务端（JSON-RPC 2.0）。 */


import type { FastifyPluginAsync } from "fastify";
import type { ToolRegistry } from "../agent/tools.ts";
import {z} from 'zod' ;



//请求体的校验规则
const JsonRpcRequestSchema = z.object({
      jsonrpc :  z.literal('2.0') ,
      id : z.union([z.string(),z.number(),z.null()]).optional(),
      method : z.string().min(1) ,
      params : z.record(z.string(),z.unknown()).optional() ,
});

//路由配置项
export type McpServerRoutesOptions = {
     registry : ToolRegistry ;
     serverName ?: string ;
     serverVersion ?: string ;
};


//插件函数
export const mcpServerRoutes : FastifyPluginAsync<McpServerRoutesOptions> = async (fastify,opts) =>{
       fastify.post('/mcp',async (request,reply)=>{
             const parsed = JsonRpcRequestSchema.safeParse(request.body) ;
             if(!parsed.success) return reply.status(200).send({ jsonrpc : '2.0' ,id : null , error : { code : -32600 , message: 'Invalid Request' }});

             const id  = parsed.data.id ?? null ;
             const method = parsed.data.method ;
             const params = parsed.data.params ?? {} ;
             const name = opts.serverName ?? 'agent-hub' ;
             const version = opts.serverVersion ?? '0.1.0' ;
         

             if( method === 'initialize'){
                 return reply.status(200).send({jsonrpc : '2.0',id, result :{protocolVersion : '2025-03-26',capabilities : { tools : {}} ,serverInfo : {name,version}}})//发送相似于请求体的响应体：确认请求体
             }else if( method === 'tools/list' ){
                   const tools =opts.registry.toLlmDefinitions().map((tool)=> {
                      return {
                          
                         name :tool.function.name ,
                         description : tool.function.description ,
                         inputSchema : tool.function.parameters ,
                      }
                   });
                  return reply.status(200).send({ jsonrpc : '2.0' , id , result : {tools}}) ;

             }else if( method === 'tools/call' ){
                 const toolName = params['name'] ;
                 if(typeof toolName === 'string' && toolName.trim().length > 0 ) {
                      const result = await opts.registry.executeToolCall({ id: String(id ?? 'mcp'),name: toolName , arguments : JSON.stringify(params['arguments'] ?? {})}) ;
                       if(result.ok) {
                           return reply.status(200).send({ jsonrpc : '2.0',id,result : { content: [{type : 'text' , text : JSON.stringify(result.data)}],isError : false}}) ;
                       }else{
                           return reply.status(200).send({ jsonrpc : '2.0' , id , result : { content : [{ type : 'text' , text : result.error }], isError : true}}) ;
                       }

                 }else {
                       return reply.status(200).send({ jsonrpc : '2.0' ,id, error : { code : -32602 , message: 'name not allow' }}) ;
                 }
                 
             }

            return reply.status(200).send({ jsonrpc : '2.0' ,id, error : { code : -32601 , message: `Method not found: ${method}` }}) ;
             

             
        });
}

