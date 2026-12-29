/** 原生 SSE 字节流解析器：抗 UTF-8 多字节劈断、粘包/半包与 CRLF 归一化。 */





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
