import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { createKnowledgeStore } from '../src/rag/store.ts';
import { createRagService, createSearchKnowledgeTool } from '../src/rag/service.ts';
import { createToolRegistry } from '../src/agent/tools.ts';
import { runAgentLoop } from '../src/agent/agent-loop.ts';
import type { LlmStreamEvent, StreamChatOptions } from '../src/llm/deepseek-client.ts';

/** 确定性 4 维测试向量器：把文本映射成简单可预测的方向向量，专供零成本本地测试与真库联调 */
function makeMockEmbedFn() {
  return async (texts: readonly string[]): Promise<number[][]> =>
    texts.map((t) => {
      if (t.includes('报销') || t.includes('副总裁') || t.includes('VP') || t.includes('差旅')) {
        return [1, 0, 0, 0];
      }
      if (t.includes('ERR_42P01') || t.includes('PostgreSQL') || t.includes('表不存在')) {
        return [0, 1, 0, 0];
      }
      if (t.includes('请假') || t.includes('年假')) {
        return [0, 0, 1, 0];
      }
      return [0, 0, 0, 1];
    });
}

test('createRagService + createSearchKnowledgeTool: 端到端真 PG 混合入库、双路 RRF 召回与 Agent 工具闭环', async (t) => {
  const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:5433/agent_hub';
  const pgPool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });

  try {
    await pgPool.query('SELECT 1');
  } catch {
    await pgPool.end();
    t.skip('本地 pgvector 容器尚未就绪，跳过真库端到端 RAG 测试');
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

  await lockClient.query('DROP TABLE IF EXISTS knowledge_chunks');
  const store = createKnowledgeStore(pgPool, 4);
  await store.initSchema();

  const service = createRagService({ store, embedFn: makeMockEmbedFn() });

  // 1) 空查询不查库直接返回 []
  assert.deepEqual(await service.hybridSearch('   '), []);

  // 2) 入库两篇真实文档
  const r1 = await service.ingestDocument({
    docId: 'hr-handbook',
    content: '报销超过5000元必须由副总裁审批。员工每年享有10天带薪年假。',
    metadata: { source: 'hr.md' },
    chunkOptions: { chunkSize: 22, overlap: 4 },
  });
  assert.ok(r1.chunkCount >= 2);

  const r2 = await service.ingestDocument({
    docId: 'ops-runbook',
    content: '遇到错误码 ERR_42P01 表示 PostgreSQL 数据表尚未初始化，请先执行 initSchema。',
    metadata: { source: 'ops.md' },
  });
  assert.equal(r2.chunkCount, 1);

  // 3) 混合检索：搜同义词“VP大额差旅谁批”（向量命中）
  const vpHits = await service.hybridSearch('VP大额差旅谁批', { topK: 2 });
  assert.ok(vpHits[0]?.content.includes('副总裁审批'));
  assert.equal(vpHits[0]?.metadata?.['source'], 'hr.md');

  // 4) 混合检索：搜精确错误码 ERR_42P01（向量 + 字符双路共同命中冲榜首！）
  const errHits = await service.hybridSearch('ERR_42P01', { topK: 2 });
  assert.equal(errHits[0]?.id, 'ops-runbook#0');
  assert.ok(errHits[0]?.ranks['vector'] && errHits[0]?.ranks['fts'], '双路都应命中 ERR_42P01');

  // 5) 挂载为 AgentTool，跑通完整 2 步 Agentic RAG 循环
  const searchTool = createSearchKnowledgeTool(service);
  const registry = createToolRegistry([searchTool]);

  let step = 0;
  async function* mockLlm(_opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    step++;
    if (step === 1) {
      yield {
        type: 'tool_calls',
        calls: [
          {
            id: 'call_rag_1',
            name: 'search_knowledge',
            arguments: JSON.stringify({ query: 'ERR_42P01', topK: 2 }),
          },
        ],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    yield { type: 'delta', text: '根据 ops.md，ERR_42P01 表示数据表未初始化。' };
    yield { type: 'finish', reason: 'stop' };
  }

  const events = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-mock',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '线上报 ERR_42P01 怎么办？' }],
    registry,
    streamChat: mockLlm,
  })) {
    events.push(ev);
  }

  const toolResultEv = events.find((e) => e.type === 'tool_result');
  assert.ok(toolResultEv && toolResultEv.type === 'tool_result');
  assert.equal(toolResultEv.result.ok, true);
  const doneEv = events.find((e) => e.type === 'done');
  assert.ok(doneEv && doneEv.type === 'done' && doneEv.steps === 2);
});
