/**
 * 工单 04（上） - 文件 1/2：自然边界重叠文本切片器（首次启用“脱手两步法”！）
 *
 * ⚠️ 注意：从本工单开始，不再给你写 (1)(2)(3) 逐行实现步骤！
 * 动键盘前，请先花 3 分钟用 4–5 句纯中文白话把你的实现思路发给我审核，审过后再自己写代码。
 *
 * 【输入输出类型契约（严禁使用 any）】
 * 1. 导出类型 TextChunk：
 *    {
 *      index: number;        // 块序号，从 0 开始严格递增
 *      content: string;      // 切片正文（首尾去空白，绝不为空字符串）
 *      startOffset: number;  // 在原始文本中的起始下标（>= 0）
 *      endOffset: number;    // 在原始文本中的结束下标（> startOffset）
 *    }
 *
 * 2. 导出类型 ChunkOptions：
 *    {
 *      chunkSize?: number;   // 单块最大字符数，默认 500
 *      overlap?: number;     // 相邻两块重叠字符数，默认 80
 *    }
 *
 * 3. 导出函数：chunkText(text: string, opts?: ChunkOptions): TextChunk[]
 *
 * 【产品需求与边界要求】
 * - 参数校验：chunkSize 必须是正整数，overlap 必须是非负整数且严格小于 chunkSize；否则立即抛出 RangeError。
 * - 空文本处理：空字符串或纯空白字符，直接返回 []。
 * - 切片规则：
 *   - 每块 content.length 不得超过 chunkSize；
 *   - 相邻两块之间保留约 overlap 字符的重叠区域，避免关键结论被一刀劈断；
 *   - 尽量在自然断句边界（如段落换行 \n\n、句号 。/!/?/.、单换行 \n、空格）处结束当前块，避免硬劈完整句子；
 *   - 若窗口内完全找不到合适的自然边界，再按 chunkSize 硬切；
 *   - 无论输入多极端（例如全是连续无标点汉字/英文），窗口起点必须严格向前推进，绝不能死循环！
 */

// TODO: 先口述你的 4 句思路给导师审核，通过后再在这里开始编码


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
