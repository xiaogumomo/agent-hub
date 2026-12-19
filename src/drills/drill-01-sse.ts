/**
 * 微型实战 1（AI 核心引擎脱手盲敲）：原生 SSE 流式拆包器
 *
 * 【要求】不看 src/llm/sse-parser.ts，凭理解独立盲敲完成（约 40 行）。
 *
 * 【固定契约与统一变量名】
 * - 导出函数：export async function* parseSseStream(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string, void, void>
 * - 核心变量名约定：
 *   - decoder: TextDecoder 实例（解码时必须传 { stream: true }，流结束后调 decoder.decode() 冲刷残余字节）
 *   - buffer: string（暂存跨块尚未遇到 '\n\n' 的半包文本）
 *   - rawEvent: string（按 '\n\n' 切出来的单条原始事件文本）
 *   - dataLines: string[]（收集当前事件块内所有以 'data:' 开头的行，去掉 'data:' 及紧随其后的至多 1 个空格）
 *
 * 【真实输入/输出示例】
 * 输入 chunks（3 个被 TCP 任意切碎的 Uint8Array，甚至把中文 3 字节从中间劈断）：
 *   chunk1 = [..."data: 你" 的前半字节]
 *   chunk2 = ["你" 的后半字节 + "好\r\n\r\n: ping\r\n\r\ndata: 行1\ndata: 行2\n\n"]
 *   chunk3 = ["data: 尾包无双换行\n\ndata: [DONE]"]
 * 逐条 yield 输出：
 *   1. "你好"
 *   2. "行1\n行2"
 *   3. "尾包无双换行"
 *   遇到 "data: [DONE]" 立刻 return 停止，不 yield "[DONE]"。
 *   遇到 ": ping" 注释行或空事件直接忽略。
 */

// TODO: 请在这里亲手编写 export async function* parseSseStream(...)


//  * - 导出函数：export async function* parseSseStream(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string, void, void>
//  * - 核心变量名约定：
//  *   - decoder: TextDecoder 实例（解码时必须传 { stream: true }，流结束后调 decoder.decode() 冲刷残余字节）
//  *   - buffer: string（暂存跨块尚未遇到 '\n\n' 的半包文本）
//  *   - rawEvent: string（按 '\n\n' 切出来的单条原始事件文本）
//  *   - dataLines: string[]（收集当前事件块内所有以 'data:' 开头的行，去掉 'data:' 及紧随其后的至多 1 个空格）
//  *


export async function* parseSseStream(chunks : AsyncIterable<Uint8Array>): AsyncGenerator<string,void,void> {
          const decoder = new TextDecoder('utf-8') ;
          let buffer = '' ;
          
          for await (const chunk of chunks){
              buffer += decoder.decode(chunk,{stream: true});
              buffer = buffer.replace(/\r\n/g,'\n');
              let sepIndex = buffer.indexOf('\n\n');

              
              while(sepIndex!== -1){
                const rawEvent = buffer.slice(0,sepIndex);
                buffer = buffer.slice(sepIndex+2) ;
                const dataLines = [] ;  
                for(const line of rawEvent.split('\n') ){
                     if(line.startsWith('data:') ){
                         const value = line.startsWith('data: ') ? line.slice(6) : line.slice(5) ;
                         dataLines.push(value);
                     }
                }
                
                
                sepIndex = buffer.indexOf('\n\n');
                 if(dataLines.length !== 0){
                    const payload = dataLines.join('\n');
                    if(payload === '[DONE]') return ;
                    yield payload;
                 }

              }


           }
           buffer  = (buffer+ decoder.decode()).replace(/\r\n/g,'\n').trim();

           if(buffer){
               const dataLines : string[] = [] ;

               for(const line of buffer.split('\n')){
                   if(line.startsWith('data:')){
                     const value = line.startsWith('data: ') ? line.slice(6) : line.slice(5) ;
                     dataLines.push(value) ;
                   }
               }
                 if(dataLines.length !== 0){
                    const payload = dataLines.join('\n');
                    if(payload === '[DONE]') return ;
                    yield payload;
                 }
           }
} 
