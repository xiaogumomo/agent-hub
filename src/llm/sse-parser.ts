/**
 * 工单 02 - 文件 1/3：上游 SSE 字节流解析器（处理 TCP 粘包、半包与 3 字节中文跨包截断）
 *
 * 请你自己编写全部函数头与类型（严禁使用 any）：
 *
 * 1. 导出异步生成器函数：parseSseDataLines
 *    - 参数：body: ReadableStream<Uint8Array>
 *    - 返回值：AsyncGenerator<string, void, void>
 *
 * 2. 核心行为要求（对照 C1-1 讲义第四章第 1 节）：
 *    - 使用 new TextDecoder('utf-8')，每次循环调 decoder.decode(chunk, { stream: true }) 防中文 3 字节劈半成乱码；
 *    - 用字符串 buffer 累积解码文本，先将 \r\n 统一归一化为 \n；
 *    - 循环查找 "\n\n" 事件块边界（处理一个包粘多帧、以及一帧拆多包）：
 *      - 在单个事件块内按 "\n" 拆分每一行；
 *      - 忽略以 ":" 开头的注释行（如 ": ping"）与非 "data:" 行；
 *      - 对 "data:" 行，冒号后若紧跟 1 个空格最多剥掉这 1 个空格（data: hello -> hello；data:  hi -> " hi"）；
 *      - 若本事件块收集到至少 1 条 data 行，用 "\n" 拼起并 yield；
 *    - for await 结束后，无参调用 decoder.decode() 冲出残留字节，若 buffer 尾部仍有完整 "data:" 行也一并 yield。
 *
 * 单测验证命令：node --test test/sse-parser.test.ts
 */

// TODO: 请从这里开始编写你的 TypeScript 代码



export async function* parseSseDataLines(body:ReadableStream<Uint8Array>) : AsyncGenerator<string,void,void>{
     //创造一个 textDecoder 的解码器 

     const decoder =  new TextDecoder('utf-8');
    
     //定义一个buffer 存数据块
     let buffer = '' ;
     //进一个循环 异步 迭代器
     for await (const chunk of body){
        buffer += decoder.decode(chunk,{stream:true});
     //windows 该分隔形式 \r\n -> \n 统一\n\n
        buffer = buffer.replace(/\r\n/g,'\n');
     
     //分块
        let boundary = buffer.indexOf('\n\n');
        while(boundary !== -1){
            //1.\n\n分一大块rawEvent 里
            const rawEvent = buffer.slice(0,boundary);
            buffer = buffer.slice(boundary+2) ;
            const datalines = [] ;
            for(const line of rawEvent.split('\n')){

               //2.遍历rawEvent先看存不存在'data: ' 根据SSE协议规范 有空格slice(6) 没有slice(5)；
               if(line.startsWith('data:')){
                   const value = line.startsWith('data: ') ? line.slice(6) : line.slice(5) ;
                   datalines.push(value);
               }   
            }

            if(datalines.length !== 0){
                yield datalines.join('\n');
            }
        
            boundary = buffer.indexOf('\n\n');
        
        } ;

     } 
        buffer += decoder.decode();
        const tail = buffer.trim();
        if(tail.startsWith('data:')){
            yield tail.startsWith('data: ') ? tail.slice(6) : tail.slice(5) ;
        }
        
}