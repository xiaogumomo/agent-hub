/** 自然边界重叠文本切片器（支持自定义 chunkSize 与 overlap）。 */



export type TextChunk = {
     index : number ;
     content : string ;
     startOffset : number ;
     endOffset : number ;
};

export type  ChunkOptions = {
     chunkSize ?: number ;
     overlap ?: number ;
}

export function chunkText(text:string , opts :  ChunkOptions = {}) : TextChunk[] {
     const lastsigns = [
          '\n\n',
          '。',
          '!',
          '?',
          '！',
          '？',
          '.',
          '\n',
          ' ',
     ];
      
     const {
         chunkSize = (opts.chunkSize ?? 500 ),
         overlap = (opts.overlap ?? 80),
     } = opts ;
     
     if(!Number.isInteger(chunkSize) || chunkSize <= 0  || !Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize){
         throw new RangeError (`chunkSize必须为正整数：${chunkSize} `);
     }


     if(text.trim().length === 0) return [] ;
     

     let startOffset = 0 ;
     let result  :TextChunk []= [] ;

     for(let index = 0 ; ; index ++){
         const WindowEnd = Math.min(startOffset + chunkSize , text.length);
         let  candidateEnd = undefined ;
         const Window = text.slice(startOffset,WindowEnd);
         let endOffset = WindowEnd ;
         if( WindowEnd < text.length){
                for(const lastsign of lastsigns){
                    candidateEnd = Window.lastIndexOf(lastsign);
                    if(candidateEnd !== -1 && candidateEnd + lastsign.length > overlap){
                        endOffset =  startOffset + candidateEnd + lastsign.length ;
                        break ;
                    } 
                
                };

        }

        const content = text.slice(startOffset , endOffset) .trim() ;
        if(content.length >0) {
            result.push({index: result.length, content, startOffset, endOffset});
        }
        if(endOffset >= text.length){
            break ;
        }

        startOffset = Math.max(startOffset + 1 , endOffset - overlap) ;



     }

     return result ;
         
}
