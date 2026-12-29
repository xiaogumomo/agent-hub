/** MCP JSON-RPC 2.0 请求分发器：支持 initialize / tools/list / tools/call 与标准错误码。 */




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