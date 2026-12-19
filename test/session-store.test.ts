import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { createSessionStore } from '../src/session/session-store.ts';
import type { ChatMessage } from '../src/llm/deepseek-client.ts';

test('PostgreSQL 多轮会话持久化: 建表、多轮 tool_calls 存取、安全滑动窗口防孤立 tool、级联删除', async (t) => {
  const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:5433/agent_hub';
  const pgPool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });

  try {
    await pgPool.query('SELECT 1');
  } catch {
    await pgPool.end();
    t.skip('本地 PostgreSQL 容器尚未就绪，跳过会话持久化集成测试');
    return;
  }

  const lockClient = await pgPool.connect();
  await lockClient.query('SELECT pg_advisory_lock(42002)');

  t.after(async () => {
    try {
      await lockClient.query('DROP TABLE IF EXISTS chat_messages');
      await lockClient.query('DROP TABLE IF EXISTS chat_sessions');
      await lockClient.query('SELECT pg_advisory_unlock(42002)');
    } finally {
      lockClient.release();
      await pgPool.end();
    }
  });

  await lockClient.query('DROP TABLE IF EXISTS chat_messages');
  await lockClient.query('DROP TABLE IF EXISTS chat_sessions');

  const store = createSessionStore(pgPool);
  await store.initSchema();

  // 1) 参数校验
  await assert.rejects(() => store.appendMessages('   ', []), RangeError);
  await assert.rejects(() => store.loadMessages('   ', 10), RangeError);
  await assert.rejects(() => store.loadMessages('s1', 0), RangeError);

  // 2) 创建会话并写入 5 条完整多轮协议消息
  const session = await store.createSession('RAG 咨询对话');
  assert.ok(session.id);
  assert.equal(session.title, 'RAG 咨询对话');

  const messages: ChatMessage[] = [
    { role: 'user', content: '查现在几点' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'call_time_1',
          type: 'function',
          function: { name: 'get_current_time', arguments: '{"timezone":"Asia/Shanghai"}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_time_1', content: '{"formatted":"2026/12/13 17:20:00"}' },
    { role: 'assistant', content: '现在是 17:20。' },
    { role: 'user', content: '好的谢谢' },
  ];

  await store.appendMessages(session.id, messages);

  // 3) 完整读取：严格保序且 tool_calls 与 tool_call_id 完整还原
  const all = await store.loadMessages(session.id, 20);
  assert.deepEqual(all, messages);

  // 4) 安全滑动窗口测试：只取最后 3 条时，原始窗口开头是孤立的 role='tool'，必须自动剥离防 DeepSeek 400！
  const sliced = await store.loadMessages(session.id, 3);
  assert.notEqual(sliced[0]?.role, 'tool', '滑动窗口开头绝不能出现孤立的 role=tool 消息！');
  assert.deepEqual(sliced, [
    { role: 'assistant', content: '现在是 17:20。' },
    { role: 'user', content: '好的谢谢' },
  ]);

  // 5) 删除会话：ON DELETE CASCADE 自动清空子表消息
  assert.equal(await store.deleteSession(session.id), true);
  assert.equal(await store.deleteSession(session.id), false);
  const afterDelete = await store.loadMessages(session.id, 10);
  assert.deepEqual(afterDelete, []);
});
