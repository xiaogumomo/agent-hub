/** DeepSeek / OpenAI 兼容原生流式客户端：支持透传 tools、并发 tool_calls 分桶拼装与 AbortSignal。 */


import { parseSseDataLines } from "./sse-parser.ts";
import {z} from 'zod' ;


//消息类型规范
export type ChatMessage = 
     |  { role : 'system' ; content : string }
     |  { role : 'user' ; content : string }
     |  { role : 'assistant' ; content : string ; tool_calls ?: Array<{id  : string ; type : 'function' ; function : { name : string ; arguments : string }}> }
     |  { role : 'tool' ; tool_call_id :  string ; content : string }


//响应体usage属性的类型规范
export type LlmUsage = { 
     promptTokens: number ,
     completionTokens: number,
     totalTokens: number,
     cacheHitTokens?: number 
}


//LLM响应体后给fastify客户端的消息格式
export type LlmStreamEvent = 
     | { type : 'delta'; text: string }
     | { type : 'finish'; reason: string }
     | { type : 'usage'; usage: LlmUsage } 
     | { type : 'tool_calls' ; calls :ToolCall[] }

//大模型LLM配置项
export type StreamChatOptions = {
         apiKey: string,
         baseUrl: string,
         model: string,
         messages:  readonly ChatMessage[],
         signal?: AbortSignal,
         temperature?: number,
         maxTokens?: number,
         fetchImpl?: typeof fetch ,
         tools ?: readonly LlmToolDefinition[] ,
};
//toolcalls 数组中提取的关键数据 及其类型
export type ToolCall = {
    id : string ,
    name : string ,
    arguments : string ,
};

export type LlmToolDefinition = {
    type : 'function' ;
    function : {
        name : string ;
        description : string ;
        parameters : Record<string,unknown>;
    };
};








const DeepSeekChunkSchema = z.object ({
    choices : z.array (z.object({
            delta : z.object({
                   content:z.string().nullish(),
                   tool_calls :  z.array(z.object({
                        index : z.number().int(),
                        id : z.string().nullish(),
                        function : z.object({
                                name : z.string().nullish(),
                                arguments : z.string().nullish()        
                        }).optional()
                   })).optional(), 
            }).optional(),
            finish_reason : z.string().nullish(),
       
    })).optional(),
    usage : z.object({
        prompt_tokens : z.number(),
        completion_tokens : z.number(),
        total_tokens : z.number(),
        prompt_cache_hit_tokens : z.number().optional(),
    }).nullish(),
});

export  async function* streamDeepSeekChat(opts : StreamChatOptions) : AsyncGenerator<LlmStreamEvent>{
    if(!opts.apiKey.trim()) {
       throw new Error('DEEPSEEK_API_KEY is required');         
    };
    
    const res = await (opts.fetchImpl ?? fetch)(`${opts.baseUrl.replace(/\/$/,'')}/chat/completions`,{
         method : 'POST' ,
         headers : {
             'Content-Type' : 'application/json' ,
             'Authorization' : `Bearer ${opts.apiKey}`,
         },
         signal : opts.signal ,
         body : JSON.stringify({
              model : opts.model ,
              messages : opts.messages ,
              stream : true ,
              stream_options : { include_usage :  true },
              ... (opts.temperature !== undefined 
                   ? {temperature : opts.temperature}
                   : {}
              ) ,
              ... ( opts.maxTokens !== undefined 
                   ? {max_tokens : opts.maxTokens}
                   :  {} 
              ),
              ... (opts.tools && opts.tools.length > 0 
                  ? {tools : opts.tools}
                  :  {} 
              ),
         })
    }) ;


    if(!res.ok){
        const text = await res.text() ;
        throw new Error(`${res.status} : ${text}`);
    };
    if(!res.body){
        throw new Error('必须要带请求体！');
    }

    const toolCallMap = new Map<number,ToolCall>() ;

    for await (const payload of parseSseDataLines(res.body)){
        if(payload === '[DONE]'){
            break ;
        }
        const parsed =DeepSeekChunkSchema.safeParse(JSON.parse(payload));
        if(!parsed.success){
            continue ;
        }
        const data = parsed.data 
        const choices = data.choices?.[0] ;
        const content = choices?.delta?.content ;
        const  finish_reason = choices?.finish_reason;
        const usage = data.usage;
        const toolCalls  = choices?.delta?.tool_calls ;

        if(toolCalls){
            for(const part of toolCalls){
                const index = part?.index ;
                let entry = toolCallMap.get(index);
                if(!entry){
                    
                    entry  = {
                        id  : '' ,
                        name : '' ,
                        arguments : '' ,
                    };
            
                }

                if(part.id){
                    entry.id = part.id ;
                }
                if(part.function?.name){
                    entry.name += part.function.name ;
                }
                if(part.function?.arguments){
                    entry.arguments +=  part.function.arguments ;
                } 
                toolCallMap.set(index,entry);
            }

     

        }

        
        if(content){
             yield {type:'delta',text:content};
        }
        if(finish_reason){
            let calls : ToolCall [] ;
            if(finish_reason === 'tool_calls'){
               calls =  [...toolCallMap.entries()].sort(([a],[b])=>a-b).map(([ , call])=>call);
               yield {type : 'tool_calls' , calls};
               toolCallMap.clear() ;
            }
            yield {type : 'finish', reason : finish_reason} ;
        };
        if(usage ){
             yield { type: 'usage', usage: { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens, totalTokens: usage.total_tokens, ...(typeof usage.prompt_cache_hit_tokens === 'number' ? { cacheHitTokens: usage.prompt_cache_hit_tokens } : {}) } }    
        }   
       
    }
       
}


