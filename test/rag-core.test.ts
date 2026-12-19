import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText } from '../src/rag/chunker.ts';
import { rrfFuse } from '../src/rag/rrf.ts';
import type { RrfCandidate } from '../src/rag/rrf.ts';

test('chunkText: 非法 chunkSize 或 overlap 必须抛出 RangeError', () => {
  assert.throws(() => chunkText('hello', { chunkSize: 0 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: -10 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: 10.5 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: 100, overlap: -1 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: 100, overlap: 100 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: 100, overlap: 120 }), RangeError);
  assert.throws(() => chunkText('hello', { chunkSize: 100, overlap: 2.5 }), RangeError);
});

test('chunkText: 空文本返回空数组，短文本返回单块', () => {
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('   \n\t  '), []);

  const single = chunkText('  短文本测试  ', { chunkSize: 100, overlap: 20 });
  assert.equal(single.length, 1);
  assert.equal(single[0]?.index, 0);
  assert.equal(single[0]?.content, '短文本测试');
  assert.ok(single[0] && single[0].endOffset > single[0].startOffset);
});

test('chunkText: 连续无标点长文本不死循环、遵守长度上限并保留重叠窗口', () => {
  // 构造 120 个无标点递增字符段落，测试纯硬切与重叠
  const text = Array.from({ length: 120 }, (_, i) => String.fromCharCode(65 + (i % 26))).join('');
  const chunks = chunkText(text, { chunkSize: 40, overlap: 10 });

  assert.ok(chunks.length >= 3, '120 字符按 chunkSize=40, overlap=10 应至少切成 3 块');
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    assert.equal(c.index, i, 'chunk index 必须从 0 严格递增');
    assert.ok(c.content.length > 0 && c.content.length <= 40, `第 ${i} 块长度超限: ${c.content.length}`);
    assert.ok(c.endOffset > c.startOffset);
  }

  // 验证相邻两块确实存在重叠片段
  for (let i = 1; i < chunks.length; i++) {
    const prev = chunks[i - 1]!.content;
    const curr = chunks[i]!.content;
    const overlapSample = curr.slice(0, 5);
    assert.ok(prev.includes(overlapSample), `第 ${i} 块开头 "${overlapSample}" 应与前一块末尾重叠`);
  }

  // 验证头尾内容均未丢失
  assert.ok(chunks[0]!.content.startsWith(text.slice(0, 10)));
  assert.ok(chunks[chunks.length - 1]!.content.endsWith(text.slice(-10)));
});

test('chunkText: 优先在自然断句边界切分，不硬劈完整句子', () => {
  const s1 = '第一句话介绍了报销审批的基本流程。';
  const s2 = '第二句话强调超过五千元必须由副总裁审批。';
  const s3 = '第三句话说明所有发票必须在月底前提交财务。';
  const text = `${s1}${s2}${s3}`;

  // s1 长度 17，s1+s2 长度 37；设置 chunkSize=30 时应在 s1 末尾的句号处切开，而不是把 s2 劈成两半
  const chunks = chunkText(text, { chunkSize: 30, overlap: 5 });
  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0]?.content, s1, `第 1 块应在自然句号边界收尾，实际得到: ${chunks[0]?.content}`);
});

test('rrfFuse: 非法参数抛 RangeError，空列表返回空数组', () => {
  assert.throws(() => rrfFuse({}, { k: 0 }), RangeError);
  assert.throws(() => rrfFuse({}, { k: -10 }), RangeError);
  assert.throws(() => rrfFuse({}, { topK: 0 }), RangeError);
  assert.throws(() => rrfFuse({}, { topK: 1.5 }), RangeError);

  assert.deepEqual(rrfFuse({}), []);
  assert.deepEqual(rrfFuse({ vector: [], fts: [] }), []);
});

test('rrfFuse: 两路共同召回的文档分数累加并稳居榜首，ranks 记录准确', () => {
  const a: RrfCandidate = { id: 'doc-a', content: '仅向量第一' };
  const b: RrfCandidate = { id: 'doc-b', content: '双路都靠前', metadata: { source: 'handbook.md' } };
  const c: RrfCandidate = { id: 'doc-c', content: '仅全文第二' };

  const result = rrfFuse(
    {
      vector: [a, b],
      fts: [b, c],
    },
    { k: 60, topK: 5 },
  );

  assert.equal(result.length, 3);
  assert.equal(result[0]?.id, 'doc-b');
  assert.equal(result[0]?.metadata?.['source'], 'handbook.md');
  assert.deepEqual(result[0]?.ranks, { vector: 2, fts: 1 });
  assert.ok(Math.abs((result[0]?.score ?? 0) - (1 / 62 + 1 / 61)) < 1e-12);

  // doc-a(vector=1 -> 1/61) 应高于 doc-c(fts=2 -> 1/62)
  assert.equal(result[1]?.id, 'doc-a');
  assert.equal(result[2]?.id, 'doc-c');
});

test('rrfFuse: 同一路内重复 id 只计最靠前排名，不被刷分', () => {
  const d1: RrfCandidate = { id: 'dup', content: '重复项' };
  const d2: RrfCandidate = { id: 'other', content: '正常项' };

  const result = rrfFuse({
    vector: [d2, d1, d1, d1],
  });

  const dupItem = result.find((r) => r.id === 'dup');
  assert.ok(dupItem);
  assert.deepEqual(dupItem.ranks, { vector: 2 });
  assert.ok(Math.abs(dupItem.score - 1 / 62) < 1e-12, '同一路重复出现不能重复加分');
});

test('rrfFuse: 严格遵守 topK 截断且同分按 id 字典序稳定排序', () => {
  const result = rrfFuse(
    {
      vector: [{ id: 'z-doc', content: 'Z' }],
      fts: [{ id: 'a-doc', content: 'A' }],
    },
    { k: 60, topK: 1 },
  );

  // 两者分数均为 1/61，字典序 a-doc 应排在 z-doc 前，且 topK=1 只返回 1 条
  assert.equal(result.length, 1);
  assert.equal(result[0]?.id, 'a-doc');
});
