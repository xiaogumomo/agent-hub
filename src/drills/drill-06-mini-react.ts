/** 精简 ReAct 执行引擎：支持工具异常回喂自纠、maxSteps 熔断与 AbortSignal 中止。 */




export interface MiniToolCall {
     id : string ;
     name : string ;
     arguments : string ; 
}

export type MiniMessage = 
     | {role : 'user' ; content: string}
     | {role : 'assistant' ; content : string ; tool_calls ?: MiniToolCall[] }
     | {role : 'tool' ; tool_call_id : string ; content : string }

export interface MiniLlmResponse {
    content : string ;
    toolCalls : MiniToolCall[] ;
}
export type MiniToolExecutor = (args: unknown) => Promise<unknown>;
export interface MiniAgentOptions {
     userPrompt : string ;
     maxSteps ?: number ;//5
     signal ?: AbortSignal ;
     callLlm : (messages : MiniMessage[], signal ?: AbortSignal ) => Promise<MiniLlmResponse>;
     tools: Record<string, MiniToolExecutor>;
}

export interface MiniAgentResult {
     finalAnswer : string ;
     steps : number ;
     stopReason : 'stop' | 'max_steps' ;
     history : MiniMessage[] ;
}


export async function runMiniReAct(options : MiniAgentOptions) : Promise<MiniAgentResult> {
    const maxSteps = options.maxSteps ?? 5 ;
    if( !Number.isInteger(maxSteps) || maxSteps <= 0 ){
          throw new RangeError(`maxSteps不合法`);
    }
    const history : MiniMessage[] = [{role: 'user' , content: options.userPrompt}] ;

    for(let step = 1 ; step <= maxSteps ; step++ ) {
         if(options.signal?.aborted){
             throw new Error(`Agent aborted`);
         }
         const llmRes = await options.callLlm(history,options.signal) ;
         if(llmRes.toolCalls.length === 0 ){
            history.push( { role: 'assistant', content: llmRes.content });
            return { finalAnswer: llmRes.content, steps: step, stopReason: 'stop', history } ;
         }else{
            history.push( {role : 'assistant' ,content :llmRes.content,tool_calls: llmRes.toolCalls}) ;
            for(const tc of llmRes.toolCalls){
                let toolPayload ;
                if(options.tools[tc.name] === undefined ){
                     toolPayload = {ok:false ,error :`Unknown tool: ${tc.name}` } ;
                }else{
                    const MiniToolExecutor = options.tools[tc.name] ;
                    let parseArgs ;
                    try {
                         parseArgs = JSON.parse(tc.arguments) ;
                    }catch(err){
                         toolPayload = {ok:false ,error : `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`};
                         history.push({role : 'tool' , tool_call_id : tc.id ,content : JSON.stringify(toolPayload)}) ;
                         continue ;
                    }
                    try{
                         const result = await MiniToolExecutor!(parseArgs) ;
                         toolPayload = {ok:true, data : result};
                    }catch(err){
                         toolPayload =  {ok:false , error : err instanceof Error ? err.message : String(err)} ;
                    }


                        
         
                }

                history.push({role : 'tool' , tool_call_id : tc.id ,content : JSON.stringify(toolPayload)}) ;
            }
         }

        
    }




    return {finalAnswer : '',steps : maxSteps , stopReason :'max_steps' , history} ;


    
     
} 

