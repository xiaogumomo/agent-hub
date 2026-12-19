/**
 * 微型实战 9（AI 灵魂引擎最后一块盲敲拼图 · 吃透路线 D MCP 协议）：微型 MCP JSON-RPC 2.0 分发器
 *
 * 【要求】不看 src/mcp/mcp-server.ts，凭理解独立盲敲约 45 行 JSON-RPC 2.0 路由分发器。
 *
 * 【固定契约与统一变量名】
 * - 导出接口：
 *   export interface MiniMcpTool {
 *     name: string;
 *     description: string;
 *     inputSchema: Record<string, unknown>;
 *     execute: (args: Record<string, unknown>) => Promise<unknown>;
 *   }
 *   export interface JsonRpcResponse {
 *     jsonrpc: '2.0';
 *     id: string | number | null;
 *     result?: unknown;
 *     error?: { code: number; message: string };
 *   }
 * - 导出工厂函数：
 *   export function createMiniMcpDispatcher(
 *     tools: readonly MiniMcpTool[],
 *   ): (body: unknown) => Promise<JsonRpcResponse>
 * - 统一变量名约定：
 *   - toolMap: Map<string, MiniMcpTool>（按 tool.name 建索引便于 O(1) 查找）
 *   - req: 校验通过后的请求对象
 *   - id: string | number | null（优先取 req.id，无则为 null）
 *
 * 【5 条协议分支与标准错误码】
 * 1. 非法信封（body 非对象 / jsonrpc !== '2.0' / method 非非空字符串）
 *    -> 返回 { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
 * 2. method === 'initialize'
 *    -> 返回 { jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mini-mcp', version: '1.0.0' } } }
 * 3. method === 'tools/list'
 *    -> 返回 { jsonrpc: '2.0', id, result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } }
 * 4. method === 'tools/call'
 *    - 若 params 非对象或 params.name 非字符串，或 toolMap 中找不到该工具：
 *      返回 { jsonrpc: '2.0', id, error: { code: -32602, message: '...' } }
 *    - 取出 args = (params.arguments 是非 null 对象) ? params.arguments : {}
 *    - try { const data = await tool.execute(args); return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false } }; }
 *    - catch (err) { 【核心！】业务执行报错绝不放外层 error，放 result.isError: true！
 *      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true } }; }
 * 5. 其他未知 method
 *    -> 返回 { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }
 */

// TODO: 请直接在这里亲手实现导出接口与 createMiniMcpDispatcher(...)


//  * - 统一变量名约定：
//  *   - toolMap: Map<string, MiniMcpTool>（按 tool.name 建索引便于 O(1) 查找）
//  *   - req: 校验通过后的请求对象
//  *   - id: string | number | null（优先取 req.id，无则为 null）

export interface MiniMcpTool {
     name : string ;
     description : string ;
     inputSchema : Record<string, unknown> ;
     execute : (args : Record<string,unknown>) => Promise<unknown> ;
}

export interface JsonRpcResponse {
    jsonrpc : '2.0' ;
    id : string | number | null ;
    result ?: unknown ;
    error ?: { code : number ; message : string} ;
};

export interface JsonRpcRequest {
    id : string | number | null ;
    jsonrpc : '2.0'
    method : string ;
    params ?:   {name : string ;arguments ?: Record<string,unknown>};
}

export function createMiniMcpDispatcher (tools: readonly MiniMcpTool[]) :  (body : unknown) => Promise<JsonRpcResponse> {
     return async(body:unknown) : Promise<JsonRpcResponse>=>{
         const toolsMap =  new Map<string,unknown>();
         for(const tool of tools){
             toolsMap.set(tool.name,tool.execute);
         }
          
          if(typeof body !== 'object' || body === null ){
                 return {jsonrpc : '2.0' ,id: null ,error : {code : -32600 ,message: 'Invaild Request'}} ;
          }

          const req = body as JsonRpcRequest;
          if(req.jsonrpc !== '2.0'){
              return {jsonrpc : '2.0' ,id: null ,error : {code : -32600 ,message: 'Invaild Request'}} ;
          }

          const method = req.method ;
          if(method === undefined || method.trim().length === 0){
              return {jsonrpc : '2.0' ,id: null ,error : {code : -32600 ,message: 'Invaild method'}} ;
          }
          const id = req.id ?? null  ;
          if(method === 'initialize'){
             return {jsonrpc : '2.0', id,result : {protocolVersion: '2025-03-26' , capabilities: { tools: {} }, serverInfo: { name: 'mini-mcp', version: '1.0.0' }}};
          }
          if(method === 'tools/list'){
            return {jsonrpc : '2.0' ,id ,result : {tools:tools.map(({name,description,inputSchema})=>({name,description,inputSchema}))}} ;
          }
          if(method === 'tools/call'){

             const tool_calls = req.params ;
             if(tool_calls === undefined){
                return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `调用tools/call 方法但是没有工具目录` }], isError: true } }; 
             }
             if(Object.keys(tool_calls).length === 0 ){
                return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '' }], isError: false } };
             }

             if(!req.params || typeof req.params !== 'object' || typeof req.params.name  !== 'string'){
                 return {jsonrpc : '2.0' , id  , error : {code: -32602 ,message : 'Invalid tool'}} ;
             }
             let result ;            
             const execute = toolsMap.get(req.params?.name!) as (args : Record<string,unknown>) => Promise<unknown> ;
             if(execute == undefined){
                 return { jsonrpc: '2.0', id, error:{code : -32602 , message : `未知工具`}} ; 
             }
             const args = (req.params.arguments &&  typeof req.params.arguments === 'object') ? req.params.arguments as Record<string,unknown> : {} ;

             try{ 
                result = await execute(args) ;
             }catch(err){
                return {jsonrpc : '2.0', id , result : { content : [{type:'text' , text: err instanceof Error ? err.message : String(err) }],isError: true}} ;
             }

             

              return {jsonrpc : '2.0' , id ,result : {content : [{type : 'text', text : JSON.stringify(result)}],isError: false }};


          }


          return {jsonrpc : '2.0', id ,error : {code : -32601 , message : `未知方法`}} ;

    }
}