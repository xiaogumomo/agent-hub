/** SSE 协议增量解析器：处理 UTF-8 跨块解码、事件分帧与 [DONE] 终止。 */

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