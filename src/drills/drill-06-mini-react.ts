/**
 * 微型实战 6（AI 核心引擎脱手盲敲 · 吃透路线 A 灵魂）：微型 ReAct Agent 循环
 *
 * 【要求】不看 src/agent/agent-loop.ts，结合《4条全景流水线源码导航图》路线 A，
 * 亲手盲敲一个 50 行左右的完整 ReAct 循环（支持多步调工具 + 未知工具/报错回喂自纠 + maxSteps 熔断 + AbortSignal 取消）。
 *
 * 【固定契约与统一变量名】
 * - 导出类型：
 *   export interface MiniToolCall {
 *     id: string;
 *     name: string;
 *     arguments: string; // JSON 字符串
 *   }
 *   export type MiniMessage =
 *     | { role: 'user'; content: string }
 *     | { role: 'assistant'; content: string; tool_calls?: MiniToolCall[] }
 *     | { role: 'tool'; tool_call_id: string; content: string };
 *   export interface MiniLlmResponse {
 *     content: string;
 *     toolCalls: MiniToolCall[];
 *   }
 *   export type MiniToolExecutor = (args: unknown) => Promise<unknown>;
 *   export interface MiniAgentOptions {
 *     userPrompt: string;
 *     maxSteps?: number; // 默认 5，必须为正整数否则抛 RangeError
 *     signal?: AbortSignal;
 *     callLlm: (messages: MiniMessage[], signal?: AbortSignal) => Promise<MiniLlmResponse>;
 *     tools: Record<string, MiniToolExecutor>;
 *   }
 *   export interface MiniAgentResult {
 *     finalAnswer: string;
 *     steps: number;
 *     stopReason: 'stop' | 'max_steps';
 *     history: MiniMessage[];
 *   }
 *
 * - 导出主函数：
 *   export async function runMiniReAct(options: MiniAgentOptions): Promise<MiniAgentResult>
 *
 * - 统一变量名约定：
 *   - maxSteps: options.maxSteps ?? 5
 *   - history: MiniMessage[]（初始为 [{ role: 'user', content: options.userPrompt }]）
 *   - step: 当前步数（从 1 开始，最多循环 maxSteps 次）
 *   - llmRes: 当前轮 callLlm(history, options.signal) 的返回值
 *
 * 【真实执行流程（走一遍路线 A 传送带！）】
 * 1. 参数守卫：!Number.isInteger(maxSteps) || maxSteps <= 0 抛 RangeError
 * 2. 循环 step = 1 .. maxSteps：
 *    a. 若 options.signal?.aborted，立刻 throw new Error('Agent aborted')
 *    b. 调用 llmRes = await options.callLlm(history, options.signal)
 *    c. 如果 llmRes.toolCalls.length === 0：
 *       - 把 { role: 'assistant', content: llmRes.content } 推入 history
 *       - 立刻返回 { finalAnswer: llmRes.content, steps: step, stopReason: 'stop', history }
 *    d. 否则（模型要调工具）：
 *       - 先把 { role: 'assistant', content: llmRes.content, tool_calls: llmRes.toolCalls } 推入 history
 *       - 遍历 llmRes.toolCalls 中的每个 tc：
 *         - 找不到工具 -> toolPayload = { ok: false, error: `Unknown tool: ${tc.name}` }
 *         - JSON.parse(tc.arguments) 报错 -> toolPayload = { ok: false, error: `Invalid JSON: ...` }
 *         - 执行 executor(parsedArgs) 抛错 -> toolPayload = { ok: false, error: err.message }
 *         - 执行成功 -> toolPayload = { ok: true, data: result }
 *         - 【核心】无论成功失败都不崩溃！统一把 { role: 'tool', tool_call_id: tc.id, content: JSON.stringify(toolPayload) } 推入 history
 * 3. 如果跑满 maxSteps 轮仍未结束：
 *    - 触发熔断，返回 { finalAnswer: '', steps: maxSteps, stopReason: 'max_steps', history }
 */

// TODO: 先花 5 分钟通读《4条全景流水线源码导航图》路线 A，再直接在这里亲手实现 export async function runMiniReAct(...)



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

//  * - 导出主函数：
//  *   export async function runMiniReAct(options: MiniAgentOptions): Promise<MiniAgentResult>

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

