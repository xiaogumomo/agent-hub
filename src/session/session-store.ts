/**
 * 工单 05（下）-1：PostgreSQL 多轮会话持久化 + 安全滑动窗口防协议截断（session-store.ts）
 *
 * 【在整条系统数据流中的位置】
 *   前端不再需要每次把几十轮历史全塞进 HTTP 请求体，只需传 sessionId + 最新 1 句 user 消息：
 *   ① loadMessages(sessionId, maxMessages) 从 PG 读出合法的最近历史消息（绝不以孤立 role='tool' 开头！）
 *   ② 拼上最新 user 消息喂给工单 03 的 runAgentLoop
 *   ③ 本轮结束后，用 appendMessages(sessionId, newMessages) 事务追加落库（保留 tool_calls 与 tool_call_id！）
 *
 * 【完整真实入参 / 出参 JSON 示例（直接复用你工单 03 写好的 ChatMessage 类型！）】
 * - 写入 appendMessages(sessionId, messages) 入参：
 *   sessionId = "sess-001"
 *   messages  = [
 *     { "role": "user", "content": "查一下现在几点" },
 *     {
 *       "role": "assistant",
 *       "content": "",
 *       "tool_calls": [
 *         { "id": "call_1", "type": "function", "function": { "name": "get_current_time", "arguments": "{}" } }
 *       ]
 *     },
 *     { "role": "tool", "tool_call_id": "call_1", "content": "{\"formatted\":\"2026/12/13 17:20:00\"}" },
 *     { "role": "assistant", "content": "现在是下午 17:20。" }
 *   ]
 *
 * - 安全滑动窗口示例 loadMessages("sess-001", 2)：
 *   如果数据库里最后 2 条是 [ { role: "tool", ... }, { role: "assistant", content: "现在是下午 17:20。" } ]，
 *   因为第 0 条是孤立的 role="tool"（发给 DeepSeek 会直接报 400！），必须剥掉开头所有孤立的 role="tool"，
 *   最终返回：
 *   [ { "role": "assistant", "content": "现在是下午 17:20。" } ]
 *
 * 【统一锁定的导出类型与函数契约（全程沿用这组命名，绝不换名，严禁使用 any）】
 * - 复用已有类型（直接 import type，零重复定义！）：
 *   - import type { SqlPool } from '../rag/store.ts';
 *   - import type { ChatMessage, ChatToolCallMessage } from '../llm/deepseek-client.ts';
 *   （提示：若 deepseek-client.ts 没导出 ChatToolCallMessage，直接在 map 时按 ChatMessage 类型还原即可！）
 *
 * 1. 导出类型 SessionSummary：
 *    {
 *      id: string;
 *      title: string;
 *      createdAt: string;
 *      updatedAt: string;
 *    }
 *
//  * 2. 导出类型 SessionStore：
//  *    {
//  *      initSchema: () => Promise<void>;
//  *      createSession: (title?: string, id?: string) => Promise<SessionSummary>;
//  *      appendMessages: (sessionId: string, messages: readonly ChatMessage[]) => Promise<void>;
//  *      loadMessages: (sessionId: string, maxMessages?: number) => Promise<ChatMessage[]>;
//  *      deleteSession: (sessionId: string) => Promise<boolean>;
//  *    }
//  *
 * 3. 导出工厂函数：
 *    createSessionStore(pool: SqlPool): SessionStore
 *
 * 【产品需求与边界要求（对照 C1-5 第四章表结构）】
 * - initSchema()：
 *   1) CREATE TABLE IF NOT EXISTS chat_sessions (
 *        id TEXT PRIMARY KEY,
 *        title TEXT NOT NULL DEFAULT '',
 *        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 *        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *      );
 *   2) CREATE TABLE IF NOT EXISTS chat_messages (
 *        id BIGSERIAL PRIMARY KEY,
 *        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
 *        role TEXT NOT NULL,
 *        content TEXT NOT NULL DEFAULT '',
 *        tool_calls JSONB,
 *        tool_call_id TEXT,
 *        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *      );
 *   3) CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages (session_id, id);
 *
 * - createSession(title = '', id = randomUUID())：
 *   - 插入 chat_sessions（RETURNING id, title, created_at, updated_at），返回 SessionSummary（时间字段用 new Date(...).toISOString() 格式化成 ISO 字符串）。
 *
 * - appendMessages(sessionId, messages)：
 *   - sessionId 为空或纯空白抛 RangeError；messages.length === 0 直接 return；
 *   - 事务内执行（BEGIN -> 循环 INSERT 每条消息：注意仅 role === 'assistant' 且有 tool_calls 时写 JSON.stringify(msg.tool_calls)，否则写 null；仅 role === 'tool' 时写 msg.tool_call_id，否则写 null -> UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1 -> COMMIT；报错 ROLLBACK 并抛原错；finally client.release()）。
 *
 * - loadMessages(sessionId, maxMessages = 40)：
 *   - sessionId 为空抛 RangeError；maxMessages 必须是正整数，否则抛 RangeError；
 *   - SQL 取该会话**最新** maxMessages 条并按时间正序排列（小技巧：先按 id DESC LIMIT $2 捞出最新 N 条，再在 SQL 外层或 JS 里 .reverse()（Array.prototype.reverse()：将数组元素原地首尾翻转）变成正序！）；
 *   - 把每一行还原成强类型 ChatMessage（role === 'tool' 带 tool_call_id；role === 'assistant' 若 tool_calls 非空则带上 tool_calls；其余 system/user/普通 assistant 只有 role 和 content）；
 *   - ⚠️ 安全滑动窗口关键守卫：用 while 循环检查结果数组第 0 项，只要第 0 项是 role === 'tool' 就 .shift()（Array.prototype.shift()：移除并返回数组第 0 个元素）剥掉，绝不把孤立 tool 消息留在开头！
 *
 * - deleteSession(sessionId)：
 *   - 执行 DELETE FROM chat_sessions WHERE id = $1 RETURNING id，删到行返回 true，没删到返回 false（依赖表外键 ON DELETE CASCADE 自动级联清理 chat_messages）。
 */

// TODO: 先用 3 句纯中文白话把你的实现思路发给导师审核，通过后再在这里开始编码

//连接池配置
import type { SqlClient, SqlPool } from "../rag/store.ts";
import type { ChatMessage } from '../llm/deepseek-client.ts';
import { randomUUID } from "crypto";
// export type ChatMessage = 
//      |  { role : 'system' ; content : string }
//      |  { role : 'user' ; content : string }
//      |  { role : 'assistant' ; content : string ; tool_calls ?: Array<{id  : string ; type : 'function' ; function : { name : string ; arguments : string }}> }
//      |  { role : 'tool' ; tool_call_id :  string ; content : string }

//会话表的 类型格式
export type SessionSummary = {
     id : string  ;
     title : string 
     createdAt : string ;
     updatedAt : string ; 
};


// 工具函数导出类型 
export type SessionStore = {
      initSchema : () => Promise<void> ;
      createSession : (title?: string , id ?: string ) => Promise<SessionSummary> ;
      appendMessages : (sessionId : string , messages : readonly ChatMessage[]) => Promise<void> ;
      loadMessages : (sessionId : string , maxMessages ?: number ) => Promise<ChatMessage[]> ;
      deleteSession : (sessionId : string) => Promise<boolean> ; 
}

export function createSessionStore(pool : SqlPool) : SessionStore {

       //建会话表和上下文历史记录
       async function  initSchema() : Promise<void> {
            await pool.query(
                `CREATE TABLE IF NOT EXISTS chat_sessions (
                     id TEXT PRIMARY KEY ,
                     title TEXT NOT NULL DEFAULT '' ,
                     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW() ,
                     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )`
            );
            
            await pool.query(
                `CREATE TABLE IF NOT EXISTS chat_messages(
                    id BIGSERIAL PRIMARY KEY ,
                    session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE ,
                    role TEXT NOT NULL ,
                    content TEXT NOT NULL ,
                    tool_calls JSONB ,
                    tool_call_id TEXT ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                 )`
            );
            
            await pool.query(
                `CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages(session_id , id )`
            );
       }

      // 建一行会话
      async function createSession(title: string = '' , id : string = randomUUID() ) :Promise<SessionSummary> {
             const date =new Date().toISOString() ;
             const result = await pool.query(
                `INSERT INTO chat_sessions VALUES ($1,$2,$3,$4) RETURNING id ,title,created_at,updated_at`
                ,[id ?? randomUUID(), title ?? '',date,date]
             );
             
             const row = result.rows[0] !; 
             
             return {id:String(row['id']),title:String(row['title']) ,createdAt:new Date(String(row['created_at'])).toISOString(),updatedAt: new Date(String(row['updated_at'])).toISOString()} ;
             
      };

      async  function appendMessages(sessionId : string , messages : readonly ChatMessage[]) : Promise<void> {
              if(sessionId === undefined || sessionId.trim().length === 0 ){
                   throw new RangeError (`sessionId 不符合规范 ：sessionId :${sessionId}`) ;
              };
              if(messages.length === 0) {
                   return ;
              }

              const client : SqlClient = await pool.connect() ;
              try{
                   await client.query('BEGIN') ;
                   for(const msg of  messages){
                       const role = msg.role ;
                       const toolCalls = msg.role === 'assistant'  && msg.tool_calls ?  JSON.stringify(msg.tool_calls) : null ;
                       const toolCallId = msg.role === 'tool' ? msg.tool_call_id : null ;
                             await client.query(
                                 `INSERT INTO chat_messages(session_id,role,content,tool_calls,tool_call_id)  
                                 VALUES ($1,$2,$3,$4::jsonb,$5)`
                                 ,[sessionId,role,msg.content,toolCalls,toolCallId]
                             );


                       await client.query(
                            `UPDATE chat_sessions 
                            SET updated_at = NOW() 
                            WHERE id=$1`,[sessionId]
                       );
  
                   }
                   await client.query('COMMIT');
              }catch(err){
                   await client.query('ROLLBACK');
                   throw err ;
              }finally{
                   client.release();
              }
               
      }

       
//  * - loadMessages(sessionId, maxMessages = 40)：
//  *   - sessionId 为空抛 RangeError；maxMessages 必须是正整数，否则抛 RangeError；
//  *   - SQL 取该会话**最新** maxMessages 条并按时间正序排列（小技巧：先按 id DESC LIMIT $2 捞出最新 N 条，再在 SQL 外层或 JS 里 .reverse()（Array.prototype.reverse()：将数组元素原地首尾翻转）变成正序！）；
//  *   - 把每一行还原成强类型 ChatMessage（role === 'tool' 带 tool_call_id；role === 'assistant' 若 tool_calls 非空则带上 tool_calls；其余 system/user/普通 assistant 只有 role 和 content）；
//  *   - ⚠️ 安全滑动窗口关键守卫：用 while 循环检查结果数组第 0 项，只要第 0 项是 role === 'tool' 就 .shift()（Array.prototype.shift()：移除并返回数组第 0 个元素）剥掉，绝不把孤立 tool 消息留在开头！
//  *
        async function loadMessages(sessionId : string , maxMessages : number = 40):Promise<ChatMessage[]> {
               if(sessionId === undefined || sessionId.trim().length === 0 || !Number.isInteger(maxMessages) || (maxMessages ?? 40) <= 0){
                        throw new RangeError(`输入的参数不符合规范(sessionId不为空，maxMessages为正整数), sessionId: ${sessionId} , maxMessages : ${maxMessages}`) ;
               };

               const result = await pool.query(
                `SELECT * 
                FROM chat_messages
                WHERE session_id = $1
                ORDER BY id DESC
                LIMIT $2`,[sessionId,maxMessages ?? 40] 
               );

               const rows = result.rows.reverse().map((row)=>{
                    if(row.role === 'tool'){
                        return {
                            role : row.role ,
                            content : row.content,
                            tool_call_id : row.tool_call_id ,                
                        };
                    }else if(row.role === 'assistant'){
                        if(row.tool_calls != null ){
                            return {
                                role : row.role ,
                                content : row.content ,
                                tool_calls : row.tool_calls ,
                            };

                        }else{
                             return {
                                 role : row.role ,
                                 content : row.content ,
                             }
                        }

                    }else if(row.role === 'system' || row.role === 'user'){
                         return {
                            role : row.role ,
                            content : row.content ,
                         }
                    }
               });

               while(rows[0] != null  && rows[0].role === 'tool'){
                    rows.shift() ;
               }

               return rows as  ChatMessage[];

       
       }


//         * - deleteSession(sessionId)：
//  *   - 执行 DELETE FROM chat_sessions WHERE id = $1 RETURNING id，删到行返回 true，没删到返回 false（依赖表外键 ON DELETE CASCADE 自动级联清理 chat_messages）。
//  */

      async function deleteSession(sessionId : string) :Promise<boolean> {
             const result =await pool.query(
                `DELETE FROM chat_sessions 
                WHERE id = $1 
                RETURNING id `,[sessionId] 
             );

             if(result.rows.length !== 0){
                return true ;
             }else {
                 return false ;
             }
      }


      return {deleteSession ,loadMessages ,appendMessages ,initSchema,createSession} ;



}


