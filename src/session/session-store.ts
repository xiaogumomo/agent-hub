/** PostgreSQL 多轮对话会话存储：外键级联删除、自增 ID 排序与安全滑动窗口读取。 */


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


