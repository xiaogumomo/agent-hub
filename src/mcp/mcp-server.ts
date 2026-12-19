/**
 * 工单 06（上）- 文件 1/2：MCP（Streamable HTTP）服务端路由插件（上游被调用方：POST /mcp）
 *
 * 【在整条系统数据流中的位置（严格上游 -> 下游！）】
 *   你已经在工单 03/04 写好了 ToolRegistry（里面装着 get_current_time / task_board / search_knowledge 等工具）。
 *   本文件写一个标准 Fastify 插件，把 ToolRegistry 暴露成一个标准 MCP Streamable HTTP 端点：POST /mcp！
 *   任何外部 MCP Client（包括你下一个文件要写的 mcp-client.ts、Cursor、Claude Desktop）只要发 JSON-RPC 2.0 POST 请求，
 *   就能自动发现并调用你的全部工具！
 *
 * 【完整真实 JSON-RPC 2.0 请求 / 响应示例（一共只处理 3 个固定 method！）】
 *
 * 1) 握手 initialize：
 *    请求：{ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } }
 *    响应：{
 *      "jsonrpc": "2.0",
 *      "id": 1,
 *      "result": {
 *        "protocolVersion": "2025-03-26",
 *        "capabilities": { "tools": {} },
 *        "serverInfo": { "name": "agent-hub", "version": "0.1.0" }
 *      }
 *    }
 *
 * 2) 动态发现工具清单 tools/list：
 *    请求：{ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }
 *    响应：{
 *      "jsonrpc": "2.0",
 *      "id": 2,
 *      "result": {
 *        "tools": [
 *          {
 *            "name": "get_current_time",
 *            "description": "获取当前服务器的准确时间和日期",
 *            "inputSchema": { "type": "object", "properties": { ... } }
 *          }
 *        ]
 *      }
 *    }
 *    （注意：你 ToolRegistry.toLlmDefinitions() 里的字段叫 function.parameters，MCP 协议里叫 inputSchema，映射一下名字即可！）
 *
 * 3) 调用工具 tools/call：
 *    请求：{
 *      "jsonrpc": "2.0",
 *      "id": 3,
 *      "method": "tools/call",
 *      "params": { "name": "task_board", "arguments": { "action": "add", "title": "写MCP", "priority": "high" } }
 *    }
 *    响应（成功时 isError: false；工具执行返回 ok:false 时 isError: true）：
 *    {
 *      "jsonrpc": "2.0",
 *      "id": 3,
 *      "result": {
 *        "content": [{ "type": "text", "text": "{\"id\":1,\"title\":\"写MCP\",\"priority\":\"high\"}" }],
 *        "isError": false
 *      }
 *    }
 *    （⚠️ 注意：你 ToolRegistry.executeToolCall(call) 里的 call.arguments 是 JSON 字符串，
 *       而 MCP tools/call 里的 params.arguments 已经是普通 JS 对象，调用前用 JSON.stringify(params.arguments ?? {}) 转成字符串喂给 executeToolCall 即可！）
 *
 * 4) 标准 JSON-RPC 2.0 错误信封（HTTP 状态码仍返回 200，错误信息装在 error 字段里）：
 *    - 非法请求信封（缺 jsonrpc:'2.0' 或缺 method）-> { "jsonrpc": "2.0", "id": null, "error": { "code": -32600, "message": "Invalid Request" } }
 *    - 未知 method -> { "jsonrpc": "2.0", "id": req.id, "error": { "code": -32601, "message": "Method not found: xxx" } }
 *    - tools/call 缺少 params.name -> { "jsonrpc": "2.0", "id": req.id, "error": { "code": -32602, "message": "Invalid params: missing tool name" } }
 *
 * 【统一锁定的导出类型与契约（严禁使用 any，不包 fp）】
 * 1. 请求信封 Zod Schema（JsonRpcRequestSchema）：
 *    - jsonrpc: z.literal('2.0')（z.literal('2.0')：Zod 精确字面量校验，值必须严格等于字符串 '2.0'）
 *    - id: z.union([z.string(), z.number(), z.null()]).optional()（z.union([...])：Zod 联合类型校验，满足其中任意一种类型即通过）
 *    - method: z.string().min(1)
 *    - params: z.record(z.string(), z.unknown()).optional()
 *
 * 2. 导出插件选项类型：
 *    export type McpServerRoutesOptions = {
 *      registry: ToolRegistry;
 *      serverName?: string;     // 默认 'agent-hub'
 *      serverVersion?: string;  // 默认 '0.1.0'
 *    };
 *
 * 3. 导出 Fastify 路由插件：
 *    export const mcpServerRoutes: FastifyPluginAsync<McpServerRoutesOptions>
 *    - 在插件内注册路由：POST /mcp
 *    - 校验失败 -> return reply.status(200).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
 *    - 取 const id = parsed.data.id ?? null; const method = parsed.data.method; const params = parsed.data.params ?? {};
 *    - 分发 3 个方法：
 *      - 'initialize' -> 返回 protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name, version }
 *      - 'tools/list' -> 把 opts.registry.toLlmDefinitions() 映射为 { name, description, inputSchema } 数组返回
 *      - 'tools/call' -> 校验 typeof params['name'] === 'string' && params['name'].length > 0（不合法返 -32602）；
 *                        调 opts.registry.executeToolCall({ id: String(id ?? 'mcp'), name: toolName, arguments: JSON.stringify(params['arguments'] ?? {}) })；
 *                        若 result.ok 为 true -> content: [{ type: 'text', text: JSON.stringify(result.data) }], isError: false；
 *                        若 result.ok 为 false -> content: [{ type: 'text', text: result.error }], isError: true；
 *      - 其余未知 method -> 返回 error: { code: -32601, message: `Method not found: ${method}` }
 *
 * 4. 顺手在 src/server.ts 里补 1 行注册：
 *    app.register(mcpServerRoutes, { registry });（复用 buildServer 里现成的 registry！）
 */

// TODO: 先用 3 句纯中文白话把你的实现思路发给导师审核，通过后再在这里开始编码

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

