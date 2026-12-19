import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRetrieval } from '../src/eval/rag-eval.ts';
import type { EvalCase } from '../src/eval/rag-eval.ts';
import { rrfFuse } from '../src/rag/rrf.ts';
import type { RrfCandidate } from '../src/rag/rrf.ts';

test('evaluateRetrieval: 非法 topK 抛 RangeError，空评测集返回全 0 报告', async () => {
  await assert.rejects(() => evaluateRetrieval([], async () => [], 0), RangeError);
  await assert.rejects(() => evaluateRetrieval([], async () => [], 1.5), RangeError);

  const empty = await evaluateRetrieval([], async () => [], 5);
  assert.deepEqual(empty, { total: 0, topK: 5, recallAtK: 0, mrr: 0, details: [] });
});

test('evaluateRetrieval: 精确计算 Recall@K、MRR 与 docId#chunkIndex 前缀命中', async () => {
  const cases: EvalCase[] = [
    { query: '杭州住宿限额', expectedDocIds: ['policy-2026'] },
    { query: 'ERR_AGH_9007', expectedDocIds: ['ops-manual'] },
    { query: '年假几天', expectedDocIds: ['hr-leave'] },
  ];

  const mockMap: Record<string, Array<{ id: string }>> = {
    '杭州住宿限额': [{ id: 'policy-2026#0' }, { id: 'other#0' }],
    'ERR_AGH_9007': [{ id: 'noise#0' }, { id: 'ops-manual#1' }],
    '年假几天': [{ id: 'other#0' }],
  };

  const report = await evaluateRetrieval(cases, async (q) => mockMap[q] ?? [], 2);

  assert.equal(report.total, 3);
  assert.equal(report.topK, 2);
  assert.ok(Math.abs(report.recallAtK - 2 / 3) < 1e-12);
  assert.ok(Math.abs(report.mrr - 0.5) < 1e-12);
  assert.equal(report.details[0]?.firstHitRank, 1);
  assert.equal(report.details[1]?.firstHitRank, 2);
  assert.equal(report.details[2]?.firstHitRank, null);
  assert.equal(report.details[2]?.hit, false);
});

test('Eval 量化对比演示: 混合 RRF 检索在含精确错误码评测集上 Recall@2 与 MRR 严格优于纯向量检索', async () => {
  const cases: EvalCase[] = [
    { query: '杭州出差报销标准', expectedDocIds: ['policy-2026'] },
    { query: 'ERR_42P01', expectedDocIds: ['ops-42p01'] },
    { query: 'X-Accel-Buffering', expectedDocIds: ['nginx-sse'] },
  ];

  const doc = (id: string): RrfCandidate => ({ id, content: id });

  // 模拟纯向量检索：语义题很准，但遇到精确错误码和 Header 名排名靠后甚至掉出 Top-2
  const vectorOnly: Record<string, RrfCandidate[]> = {
    '杭州出差报销标准': [doc('policy-2026#0'), doc('other#0'), doc('noise#0')],
    'ERR_42P01': [doc('ops-generic#0'), doc('ops-other#0'), doc('ops-42p01#0')],
    'X-Accel-Buffering': [doc('z-http-intro#0'), doc('nginx-sse#0'), doc('other#0')],
  };

  // 模拟字符/全文检索：对精确错误码和 Header 名稳居第 1
  const ftsOnly: Record<string, RrfCandidate[]> = {
    '杭州出差报销标准': [doc('policy-2026#0'), doc('other#0')],
    'ERR_42P01': [doc('ops-42p01#0'), doc('ops-generic#0')],
    'X-Accel-Buffering': [doc('nginx-sse#0'), doc('z-http-intro#0')],
  };

  const vectorReport = await evaluateRetrieval(cases, async (q, topK) => (vectorOnly[q] ?? []).slice(0, topK), 2);
  const hybridReport = await evaluateRetrieval(
    cases,
    async (q, topK) => rrfFuse({ vector: vectorOnly[q] ?? [], fts: ftsOnly[q] ?? [] }, { k: 60, topK }),
    2,
  );

  assert.ok(hybridReport.recallAtK > vectorReport.recallAtK, `混合 Recall@2 (${hybridReport.recallAtK}) 应高于纯向量 (${vectorReport.recallAtK})`);
  assert.ok(hybridReport.mrr > vectorReport.mrr, `混合 MRR (${hybridReport.mrr}) 应高于纯向量 (${vectorReport.mrr})`);
});
