/** 多轮对话安全滑动窗口：保留 system 提示词并剥离窗口开头孤立 tool 消息防 400。 */



export type WindowMessage = 
      | { role: 'system' ; content: string }
      | { role: 'user';  content : string }
      | { role: 'assistant' ; content : string ; tool_calls ?: {id: string; name: string}[]}
      | { role : 'tool' , tool_call_id : string ; content: string }
export function sliceSafeWindow(messages: WindowMessage[] , maxMessages : number) : WindowMessage[]{
     if(!Number.isInteger(maxMessages) || maxMessages <= 0){
          throw new RangeError(`maxMessage 不符合要求`);
     }
     if(messages.length === 0){
        return [] ;
     }
      const systemMessages : WindowMessage[]= [] ;
      const dialogMessages : WindowMessage[] = [] ;
     for(const message of messages){
        if(message.role === 'system'){
            systemMessages.push(message) ;
            continue ;
        }
        dialogMessages.push(message) ;
     }

     const budget = maxMessages - systemMessages.length 
     if(budget<= 0 ){
        return systemMessages.slice(0,maxMessages) ;
     }

     const window = dialogMessages.slice(-budget) ;
     while(window.length >0  && window[0]?.role === 'tool'){
        window.shift();
     }

     return  systemMessages.concat(window) ;
}


