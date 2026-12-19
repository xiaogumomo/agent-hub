import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { embedTexts } from '../src/rag/embedder.ts';

test('embedTexts: 缺 apiKey 或非法参数必须 Fail-Fast 抛错', async () => {
  await assert.rejects(() => embedTexts(['hello'], { apiKey: '' }), /EMBED_API_KEY/);
  await assert.rejects(() => embedTexts(['hello'], { apiKey: '   ' }), /EMBED_API_KEY/);
  await assert.rejects(() => embedTexts(['hello'], { apiKey: 'sk-ok', batchSize: 0 }), RangeError);
  await assert.rejects(() => embedTexts(['hello'], { apiKey: 'sk-ok', concurrency: 0 }), RangeError);
  await assert.rejects(() => embedTexts(['hello'], { apiKey: 'sk-ok', dimensions: -1 }), RangeError);
});

test('embedTexts: 空数组直接返回 [] 且不发起任何网络请求', async () => {
  let called = 0;
  const mockFetch: typeof fetch = async () => {
    called++;
    return new Response('{}', { status: 200 });
  };

  const result = await embedTexts([], { apiKey: 'sk-ok', fetchImpl: mockFetch });
  assert.deepEqual(result, []);
  assert.equal(called, 0);
});

test('embedTexts: 分批 + 并发上限控制 + 上游乱序返回 data 按 index 归位且跨批保序', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const seenUrls: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    seenUrls.push(String(input));
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await delay(25);

    const body = JSON.parse(String(init?.body)) as { model: string; input: string[]; dimensions: number };
    assert.equal(body.model, 'embedding-3');
    assert.equal(body.dimensions, 4);

    // 故意把响应 data 倒序返回，验证必须按 item.index 归位！
    const data = body.input
      .map((text, idx) => ({
        index: idx,
        embedding: [Number(text.replace('T', '')), 0, 0, 1],
      }))
      .reverse();

    inFlight--;
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const texts = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6'];
  const vectors = await embedTexts(texts, {
    apiKey: 'sk-mock',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4/',
    dimensions: 4,
    batchSize: 2,
    concurrency: 2,
    baseDelayMs: 5,
    fetchImpl: mockFetch,
  });

  // 7 条按 batchSize=2 应拆成 4 批，且并发上限严格 <= 2
  assert.equal(seenUrls.length, 4);
  assert.equal(seenUrls[0], 'https://open.bigmodel.cn/api/paas/v4/embeddings');
  assert.ok(maxInFlight <= 2, `最大并发 ${maxInFlight} 超过了 concurrency=2`);

  // 结果必须严格与输入 T0..T6 一一对应
  assert.deepEqual(
    vectors.map((v) => v[0]),
    [0, 1, 2, 3, 4, 5, 6],
  );
});

test('embedTexts: 遇到 429/503 自动重试成功，遇到 401 客户端错误不重试立刻失败', async () => {
  // 场景 1：前 2 次返回 429 和 503，第 3 次成功
  let attempts1 = 0;
  const retryableFetch: typeof fetch = async (_input, init) => {
    attempts1++;
    if (attempts1 === 1) return new Response('rate limited', { status: 429 });
    if (attempts1 === 2) return new Response('service unavailable', { status: 503 });
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    return new Response(
      JSON.stringify({ data: body.input.map((_, i) => ({ index: i, embedding: [1, 2] })) }),
      { status: 200 },
    );
  };

  const res = await embedTexts(['hello'], {
    apiKey: 'sk-mock',
    dimensions: 2,
    maxRetries: 3,
    baseDelayMs: 5,
    fetchImpl: retryableFetch,
  });
  assert.equal(attempts1, 3);
  assert.deepEqual(res, [[1, 2]]);

  // 场景 2：401 鉴权失败绝不能浪费重试次数，必须 1 次就抛错
  let attempts2 = 0;
  const authFailFetch: typeof fetch = async () => {
    attempts2++;
    return new Response('unauthorized', { status: 401 });
  };

  await assert.rejects(
    () =>
      embedTexts(['hello'], {
        apiKey: 'sk-bad',
        dimensions: 2,
        maxRetries: 3,
        baseDelayMs: 5,
        fetchImpl: authFailFetch,
      }),
    /401/,
  );
  assert.equal(attempts2, 1, '401 属于不可重试客户端错误，应只请求 1 次');
});

test('embedTexts: AbortSignal 已中止时立即抛错且不发起请求', async () => {
  let called = 0;
  const ac = new AbortController();
  ac.abort(new Error('user cancelled'));

  await assert.rejects(() =>
    embedTexts(['hello'], {
      apiKey: 'sk-mock',
      baseDelayMs: 5,
      signal: ac.signal,
      fetchImpl: async () => {
        called++;
        return new Response('{}', { status: 200 });
      },
    }),
  );
  assert.equal(called, 0);
});
