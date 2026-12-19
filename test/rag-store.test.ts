import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { createKnowledgeStore } from '../src/rag/store.ts';
import type { ChunkRecord, SqlClient, SqlPool } from '../src/rag/store.ts';

function createMockPool(options?: { failOnInsert?: boolean }) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  let released = 0;

  const client: SqlClient = {
    async query(sql, values) {
      calls.push({ sql: sql.trim(), values });
      if (options?.failOnInsert && sql.includes('INSERT INTO')) {
        throw new Error('MOCK_INSERT_FAILED');
      }
      return { rows: [] };
    },
    release() {
      released++;
    },
  };

  const pool: SqlPool = {
    async query(sql, values) {
      calls.push({ sql: sql.trim(), values });
      if (sql.includes('<=>')) {
        return {
          rows: [
            { id: 'doc1#0', content: '向量命中内容', metadata: { source: 'a.md' } },
          ],
        };
      }
      if (sql.includes('word_similarity') || sql.includes('ILIKE')) {
        return {
          rows: [
            { id: 'doc1#1', content: '精确命中 ERR_42P01', metadata: { source: 'b.md' } },
          ],
        };
      }
      return { rows: [] };
    },
    async connect() {
      return client;
    },
  };

  return { pool, calls, getReleased: () => released };
}

test('createKnowledgeStore: 非法 dimensions / limit / 向量维度必须抛 RangeError', async () => {
  const { pool } = createMockPool();
  assert.throws(() => createKnowledgeStore(pool, 0), RangeError);
  assert.throws(() => createKnowledgeStore(pool, -4), RangeError);

  const store = createKnowledgeStore(pool, 4);
  await assert.rejects(() => store.upsertDocumentChunks('   ', []), RangeError);
  await assert.rejects(() => store.searchByVector([1, 2], 5), RangeError); // 长度 != 4
  await assert.rejects(() => store.searchByVector([1, 2, 3, 4], 0), RangeError);
  await assert.rejects(() => store.searchByKeyword('hello', 0), RangeError);
});

test('upsertDocumentChunks: 正常写入走 BEGIN -> DELETE -> INSERT -> COMMIT 并释放连接', async () => {
  const { pool, calls, getReleased } = createMockPool();
  const store = createKnowledgeStore(pool, 4);

  const chunks: ChunkRecord[] = [
    {
      id: 'handbook#0',
      docId: 'handbook',
      chunkIndex: 0,
      content: '第一块内容',
      metadata: { source: 'hr.md' },
      embedding: [1, 0, 0, 0],
    },
  ];

  await store.upsertDocumentChunks('handbook', chunks);

  assert.equal(getReleased(), 1, '事务结束后必须在 finally 里调用 client.release()');
  assert.equal(calls[0]?.sql, 'BEGIN');
  assert.match(calls[1]?.sql ?? '', /DELETE FROM knowledge_chunks WHERE doc_id = \$1/i);
  assert.deepEqual(calls[1]?.values, ['handbook']);
  assert.match(calls[2]?.sql ?? '', /INSERT INTO knowledge_chunks/i);
  assert.equal(calls[2]?.values?.[5], '[1,0,0,0]');
  assert.equal(calls[calls.length - 1]?.sql, 'COMMIT');
});

test('upsertDocumentChunks: 写入中途报错必须 ROLLBACK 且在 finally 释放连接', async () => {
  const { pool, calls, getReleased } = createMockPool({ failOnInsert: true });
  const store = createKnowledgeStore(pool, 4);

  await assert.rejects(
    () =>
      store.upsertDocumentChunks('handbook', [
        {
          id: 'handbook#0',
          docId: 'handbook',
          chunkIndex: 0,
          content: '会失败的块',
          metadata: {},
          embedding: [1, 0, 0, 0],
        },
      ]),
    /MOCK_INSERT_FAILED/,
  );

  assert.equal(getReleased(), 1, '即使报错也必须在 finally 释放连接防泄露');
  assert.ok(
    calls.some((c) => c.sql === 'ROLLBACK'),
    '事务失败必须执行 ROLLBACK',
  );
});

test('searchByVector & searchByKeyword: 空查询跳过查库，正常查询返回 RrfCandidate[]', async () => {
  const { pool, calls } = createMockPool();
  const store = createKnowledgeStore(pool, 4);

  const empty = await store.searchByKeyword('   ', 5);
  assert.deepEqual(empty, []);
  assert.equal(calls.length, 0, '空白查询不应打数据库');

  const vectorRows = await store.searchByVector([0.1, 0.2, 0.3, 0.4], 5);
  assert.deepEqual(vectorRows, [
    { id: 'doc1#0', content: '向量命中内容', metadata: { source: 'a.md' } },
  ]);

  const ftsRows = await store.searchByKeyword('ERR_42P01', 5);
  assert.deepEqual(ftsRows, [
    { id: 'doc1#1', content: '精确命中 ERR_42P01', metadata: { source: 'b.md' } },
  ]);
});

test('集成测试(真 PostgreSQL pgvector): 建表、事务入库并真跑向量与字符双路检索', async (t) => {
  const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:5433/agent_hub';
  const pgPool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });

  try {
    await pgPool.query('SELECT 1');
  } catch {
    await pgPool.end();
    t.skip('本地 pgvector 容器尚未就绪，跳过真库集成测试');
    return;
  }

  const lockClient = await pgPool.connect();
  await lockClient.query('SELECT pg_advisory_lock(42001)');

  t.after(async () => {
    try {
      await lockClient.query('DROP TABLE IF EXISTS knowledge_chunks');
      await lockClient.query('SELECT pg_advisory_unlock(42001)');
    } finally {
      lockClient.release();
      await pgPool.end();
    }
  });

  // 集成测试使用 4 维小向量，先清表再按 4 维建表验证完整 SQL
  await lockClient.query('DROP TABLE IF EXISTS knowledge_chunks');
  const store = createKnowledgeStore(pgPool, 4);
  await store.initSchema();

  await store.upsertDocumentChunks('demo', [
    {
      id: 'demo#0',
      docId: 'demo',
      chunkIndex: 0,
      content: '报销超过5000元必须由副总裁审批',
      metadata: { source: 'hr.md' },
      embedding: [1, 0, 0, 0],
    },
    {
      id: 'demo#1',
      docId: 'demo',
      chunkIndex: 1,
      content: '遇到错误码 ERR_42P01 说明 PostgreSQL 数据表不存在',
      metadata: { source: 'ops.md' },
      embedding: [0, 1, 0, 0],
    },
    {
      id: 'demo#2',
      docId: 'demo',
      chunkIndex: 2,
      content: '今天西湖天气晴朗适合散步',
      metadata: { source: 'life.md' },
      embedding: [0, 0, 1, 0],
    },
  ]);

  // 1) 向量检索：拿接近 [1, 0, 0, 0] 的向量搜，demo#0 必须排第 1
  const vectorRows = await store.searchByVector([0.98, 0.05, 0, 0], 2);
  assert.equal(vectorRows[0]?.id, 'demo#0');

  // 2) 字符/全文检索：搜精确错误码 ERR_42P01，demo#1 必须排第 1
  const ftsRows = await store.searchByKeyword('ERR_42P01', 2);
  assert.equal(ftsRows[0]?.id, 'demo#1');
});
