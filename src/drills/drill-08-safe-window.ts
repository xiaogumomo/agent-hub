/**
 * 微型实战 8（AI 核心引擎脱手盲敲 · 吃透路线 D 多轮记忆）：安全滑动窗口截断器
 *
 * 【要求】结合《4条全景流水线源码导航图》路线 D，亲手实现生产级多轮上下文滑动窗口（约 35 行）。
 *
 * 【固定契约与统一变量名】
 * - 导出类型：
 *   export type WindowMessage =
 *     | { role: 'system'; content: string }
 *     | { role: 'user'; content: string }
 *     | { role: 'assistant'; content: string; tool_calls?: { id: string; name: string }[] }
 *     | { role: 'tool'; tool_call_id: string; content: string };
 * - 导出函数：
 *   export function sliceSafeWindow(messages: WindowMessage[], maxMessages: number): WindowMessage[]
 * - 统一变量名约定：
 *   - systemMessages: 从 messages 中保留下来的所有 role === 'system' 消息（系统人设绝不能被滑掉！）
 *   - dialogMessages: 除去 system 之外的其余对话消息
 *   - budget: 留给对话消息的条数预算 = maxMessages - systemMessages.length
 *   - window: 从 dialogMessages 末尾取最近 budget 条（注意用 slice(-budget)，且不修改原 messages 数组）
 *
 * 【真实输入/输出示例】
 * 输入 messages（共 6 条），maxMessages = 4：
 *   [0] system("你是严谨的客服")
 *   [1] user("查订单1")
 *   [2] assistant("", tool_calls:[{id:"c1", name:"get_order"}])
 *   [3] tool(c1, "{status:'ok'}")
 *   [4] assistant("订单1已发货")
 *   [5] user("谢谢")
 * 计算过程：
 *   - systemMessages 占 1 条 -> 对话 budget = 4 - 1 = 3 条
 *   - 从 dialogMessages 末尾取 3 条：[tool(c1), assistant("订单1已发货"), user("谢谢")]
 *   - 发现开头是孤立的 role === 'tool'（它配对的 assistant(tool_calls) 已被滑出窗口！）
 *   - 剥离开头所有连续的 role === 'tool' -> 剩 [assistant("订单1已发货"), user("谢谢")]
 *   - 最终返回：[system("你是严谨的客服"), assistant("订单1已发货"), user("谢谢")]
 *
 * 【边界要求】
 * 1. !Number.isInteger(maxMessages) || maxMessages <= 0 必须抛 RangeError
 * 2. messages 为空返回 []；不能原地修改传入的 messages 数组
 * 3. 若 budget <= 0，直接返回 systemMessages.slice(0, maxMessages)
 * 4. 剥离 window 开头所有连续孤立的 role === 'tool' 后，拼接返回 [...systemMessages, ...window]
 */

// TODO: 请直接在这里亲手实现 export type WindowMessage 与 export function sliceSafeWindow(...)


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


