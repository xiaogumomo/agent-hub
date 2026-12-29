/** 受控 ReAct Agent 执行循环：多轮工具调用、安全滑动窗口截断、单工具超时回喂自纠与步数熔断。 */

import { streamDeepSeekChat, type ChatMessage, type LlmUsage, type ToolCall } from "../llm/deepseek-client.ts";
import type { ToolExecutionResult, ToolRegistry } from "./tools.ts";
import { withTimeout } from "../utils/timing.ts";

export type AgentEvent = 
                        | { type: 'delta' ; text : string} 
                        | { type: 'tool_call' ; step : number; call: ToolCall}
                        | { type: 'tool_result' ; step : number ; callId : string ; name: string ; result : ToolExecutionResult,durationMs ?: number}
                        | { type: 'done'; steps : number; finishReason:string ;usage: LlmUsage};


export type AgentRunOptions = {
        apiKey : string ;
        baseUrl : string ;
        model : string ;
        systemPrompt ?: string ;
        messages : readonly ChatMessage[] ;
        registry : ToolRegistry ;
        maxSteps ?: number ,
        signal ?: AbortSignal ,
        temperature ?: number ,
        maxTokens ?: number ,
        streamChat ?: typeof streamDeepSeekChat ,
        maxHistoryMessages ?: number ;
        toolTimeoutMs ?: number ;
}

function trimHistoryWindow(messages: readonly ChatMessage[], maxMessages : number) : ChatMessage[]{
       if(!Number.isInteger(maxMessages) && maxMessages <= 0 ){
            throw new RangeError(`maxMessages 不合规`);
       } 
       if(messages.length === 0){
          return [] ;
       }
       const systemMessage : ChatMessage[]= [] ;
       const otherMessage : ChatMessage[] = [] ;
       for(const message of messages){
           if(message.role === 'system'){
               systemMessage.push(message);
                continue ;
            }
            otherMessage.push(message);
       }

       const buget = maxMessages - systemMessage.length ;
       if(buget <= 0 ){
           return systemMessage.slice(0,maxMessages);
       } 
       const others = otherMessage.slice(-buget);
       while(others.length !== 0 && others[0]?.role === 'tool'){
            others.shift() ;
       }

       return systemMessage.concat(others) ;
}





export async function* runAgentLoop(opts: AgentRunOptions) : AsyncGenerator<AgentEvent,void,void>{
         const maxSteps = opts.maxSteps ?? 6 
         if(!Number.isInteger(maxSteps) || maxSteps <= 0){
             throw new RangeError('maxSteps 配置错误');
         };
          
         const maxHistoryMessages = opts?.maxHistoryMessages ;
         if(maxHistoryMessages !== undefined && !Number.isInteger(maxHistoryMessages) || maxHistoryMessages! <= 0){
            throw new RangeError(`maxHistoryMessage 存在但不合规`);
         }
         if(opts.toolTimeoutMs !== undefined  &&  !Number.isInteger(opts.toolTimeoutMs) || opts.toolTimeoutMs! <= 0  ){
            throw new RangeError(`toolTimeoutMs 不合规`)
         }
         //历史消息
         let history :ChatMessage[]= [...opts.messages] ;


         if(opts.systemPrompt !== undefined && history[0]?.role !== 'system'){
              history.unshift({role:'system',content:opts.systemPrompt as string}) ;
         }
        //token 计数器
         const totalUsage : LlmUsage = {
             promptTokens : 0 ,
             completionTokens : 0 ,
             totalTokens : 0 ,
             cacheHitTokens : 0 ,
         };

        //工具装饰器中的工具定义
         const toolDefs = opts.registry.toLlmDefinitions() ;

         //调用大模型
         const streamFn = opts.streamChat ?? streamDeepSeekChat ;


          for(let step = 1 ; step <= maxSteps ; step++){
               
               opts.signal?.throwIfAborted();

               let assistantText = '' ;
               let  pendingCalls : ToolCall[]  = [] ;
               let stepFinishReason = 'stop' ;
               for await (const ev of  streamFn({apiKey:opts.apiKey,baseUrl:opts.baseUrl,model:opts.model,messages:maxHistoryMessages !== undefined? trimHistoryWindow(history,maxHistoryMessages) : history,tools: toolDefs,signal:opts.signal,temperature:opts.temperature ,maxTokens:opts.maxTokens})){
                       if(ev.type === 'delta'){
                         assistantText += ev.text ;
                         yield {type : 'delta' , text : ev.text} ;
                       };
                       if(ev.type === 'tool_calls'){
                         pendingCalls = ev.calls ;
                       }
                       if(ev.type === 'finish'){
                          stepFinishReason = ev.reason ;
                       }
                       if(ev.type === 'usage'){
                            if(ev.usage){            
                            const usage : LlmUsage = ev?.usage ;        
                            totalUsage.cacheHitTokens  = (totalUsage.cacheHitTokens ?? 0)+(usage?.cacheHitTokens ?? 0) ;
                            totalUsage.completionTokens += usage?.completionTokens ;
                            totalUsage.promptTokens += usage?.promptTokens ;
                            totalUsage.totalTokens += usage?.totalTokens
                            }     
                       }

               }

               // LLM想要继续就要进行工具调用，没有工具调用说明已经答完了
                if(pendingCalls.length === 0){
                    yield { type : 'done' , steps : step , finishReason : stepFinishReason ,usage :totalUsage} ;
                    return ;
                }else {
                    history.push({role:'assistant',content:assistantText ,tool_calls:pendingCalls.map((c)=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}})) });
                    for(const call of pendingCalls ){
                        const startMs = Date.now();
                        opts.signal?.throwIfAborted();
                        yield{type: 'tool_call',step ,call} ;
                        let result : ToolExecutionResult ;
                        if(opts.toolTimeoutMs !== undefined){
                             try{
                                 result = await withTimeout(opts.registry.executeToolCall(call,opts.signal),opts.toolTimeoutMs , `Tool ${call.name} timed out after ${opts.toolTimeoutMs}ms`);
                             }catch(err){
                                 result = {ok: false , error : err instanceof Error ? err.message : String(err)};
                             }
                        
                        }else{
                            result = await opts.registry.executeToolCall(call,opts.signal) ;
                        }
                        const durationMs = Date.now() - startMs ;

                        yield {type : 'tool_result' , step , callId : call.id ,name : call.name ,result,durationMs };
                        history.push({role : 'tool',tool_call_id : call.id , content : JSON.stringify(result)});
                    }
                        
                }
                    
          }
          

         yield { type : 'done' , steps : maxSteps , finishReason : 'max_steps' ,usage: totalUsage} ;


}

