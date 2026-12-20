import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Pool } from 'pg';
import { createKnowledgeStore } from '../src/rag/store.ts';
import type { SqlPool } from '../src/rag/store.ts';
import { createRagService, createSearchKnowledgeTool } from '../src/rag/service.ts';

async function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

test('rag 升级1(单测): store SQL 正确使用 JSONB @> 且 OR 条件加括号防过滤失效', async () => {
  const capturedQueries: Array<{ text: string; values: readonly unknown[] | undefined }> = [];
  const mockPool: SqlPool = {
    async query(text, values) {
      capturedQueries.push({ text, values });
      return {
        rows: [{ id: 'hr-doc#0', content: '报销规定', metadata: { department: 'hr' } }],
      };
    },
    async connect() {
      return {
        async query() {
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  const store = createKnowledgeStore(mockPool, 4);

  // 1. 向量检索带 metadataFilter
  await store.searchByVector([1, 0, 0, 0], 5, { department: 'hr' });
  const vecSql = capturedQueries[0]!;
  assert.match(vecSql.text, /metadata\s*@>\s*\$3\s*::\s*jsonb/i);
  assert.equal(vecSql.values?.[2], '{"department":"hr"}');

  // 2. 关键词检索带 metadataFilter：必须用括号包住 (ILIKE ... OR word_similarity ...) 再 AND metadata @> $3::jsonb
  await store.searchByKeyword('报销', 5, { department: 'hr' });
  const ftsSql = capturedQueries[1]!;
  assert.match(ftsSql.text, /\([^)]*ILIKE[^)]*OR\s+word_similarity\([^)]+\)\s*>\s*[\d.]+\)\s+AND\s+metadata\s*@>\s*\$3\s*::\s*jsonb/is);
  assert.equal(ftsSql.values?.[2], '{"department":"hr"}');
});

test('rag 升级2(单测): ingest 存切片正文 chunk.content + 强制 defaultFilter 防 Prompt Injection 越权', async () => {
  const savedContents: string[] = [];
  const seenFilters: Array<Record<string, unknown> | undefined> = [];

  const mockStore = {
    async initSchema() {},
    async upsertDocumentChunks(_docId: string, chunks: readonly { content: string }[]) {
      for (const c of chunks) savedContents.push(c.content);
    },
    async searchByVector(_vec: readonly number[], _limit?: number, filter?: Record<string, unknown>) {
      seenFilters.push(filter);
      return [{ id: 'doc#0', content: '命中', metadata: filter ?? {} }];
    },
    async searchByKeyword(_q: string, _limit?: number, filter?: Record<string, unknown>) {
      seenFilters.push(filter);
      return [{ id: 'doc#0', content: '命中', metadata: filter ?? {} }];
    },
  };

  const rag = createRagService({
    store: mockStore,
    embedFn: async (texts) => texts.map(() => [1, 0, 0, 0]),
  });

  // 验证修复 bug1：多切片入库时，每片存的是 chunk.content 而不是整篇 input.content！
  await rag.ingestDocument({
    docId: 'long-doc',
    content: '第一段核心内容。第二段完全不同的内容。',
    chunkOptions: { chunkSize: 10, overlap: 0 },
  });
  assert.ok(savedContents.length >= 2);
  assert.notEqual(savedContents[0], savedContents[1]);

  // 验证修复 bug2：topK <= 0 必须抛 RangeError
  await assert.rejects(() => rag.hybridSearch('测试', { topK: 0 }), RangeError);

  // 验证防越权：后端通过 defaultFilter 强制锁死 department='ops'，哪怕模型传别的参数也绝不能覆盖它！
  const tool = createSearchKnowledgeTool(rag, { department: 'ops' });
  await tool.execute({ query: '故障处理', department: 'finance' });
  assert.deepEqual(seenFilters[0], { department: 'ops' });
  assert.deepEqual(seenFilters[1], { department: 'ops' });
});

test('rag 升级3(真 PG 集成): 真实 JSONB @> 部门隔离过滤，跨部门机密零泄露', async (t) => {
  if (!(await isPortOpen(5433))) {
    t.skip('本地 PG 容器（127.0.0.1:5433）未启动，跳过真库过滤测试');
    return;
  }

  const pool = new Pool({
    connectionString: 'postgres://postgres:postgres@127.0.0.1:5433/agent_hub',
  });
  try {
    await pool.query('SELECT pg_advisory_lock(42001)');
    const store = createKnowledgeStore(pool, 4);
    await store.initSchema();

    const rag = createRagService({
      store,
      embedFn: async (texts) => texts.map(() => [1, 0, 0, 0]),
    });

    await rag.ingestDocument({
      docId: 'filter-hr',
      content: '核心机密文档 ERR-999：HR 薪资调整流程。',
      metadata: { department: 'hr' },
    });
    await rag.ingestDocument({
      docId: 'filter-ops',
      content: '核心机密文档 ERR-999：运维重启服务器手册。',
      metadata: { department: 'ops' },
    });

    const opsOnly = await rag.hybridSearch('ERR-999', {
      topK: 5,
      metadataFilter: { department: 'ops' },
    });
    assert.ok(opsOnly.length >= 1);
    assert.ok(opsOnly.every((h) => h.id.startsWith('filter-ops#')));
  } finally {
    await pool.query('SELECT pg_advisory_unlock(42001)').catch(() => {});
    await pool.end();
  }
});
