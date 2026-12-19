import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSseDataLines } from '../src/llm/sse-parser.ts';
import { streamDeepSeekChat, type LlmStreamEvent } from '../src/llm/deepseek-client.ts';

function makeStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

test('parseSseDataLines: 正确解析多帧、忽略注释行且冒号后最多剥 1 个空格', async () => {
  const enc = new TextEncoder();
  const raw = [
    ': ping\n\n',
    'data: {"n":1}\n\n',
    'data:  leading-space\n\n',
    'event: custom\ndata: line1\ndata: line2\n\n',
    'data: [DONE]\n\n',
  ].join('');

  const out: string[] = [];
  for await (const line of parseSseDataLines(makeStream([enc.encode(raw)]))) {
    out.push(line);
  }
  assert.deepEqual(out, ['{"n":1}', ' leading-space', 'line1\nline2', '[DONE]']);
});

test('parseSseDataLines: 处理 TCP 粘包、半包与 3 字节中文汉字跨包劈断无乱码', async () => {
  const enc = new TextEncoder();
  // "超" 的 UTF-8 字节是 [0xE8, 0xB6, 0x85]
  const full = enc.encode('data: 超\r\n\r\ndata: 文本\r\n\r\n');
  // 故意在 "超" 的第 2 个字节后硬劈成两半（index = 6 + 2 = 8）
  const part1 = full.slice(0, 8);
  const part2 = full.slice(8, 15);
  const part3 = full.slice(15);

  const out: string[] = [];
  for await (const line of parseSseDataLines(makeStream([part1, part2, part3]))) {
    out.push(line);
  }
  assert.deepEqual(out, ['超', '文本']);
  assert.equal(out.join('').includes('\uFFFD'), false, '绝不允许出现 UTF-8 截断乱码 U+FFFD');
});

test('streamDeepSeekChat: 完整解析真实 DeepSeek 帧序列并正确跳过 [DONE]', async () => {
  const enc = new TextEncoder();
  const sseBody = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"你好"},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"世界"},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}],"usage":{"prompt_tokens":21,"completion_tokens":4,"total_tokens":25,"prompt_cache_hit_tokens":10}}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  let capturedAuth = '';
  let capturedBody: Record<string, unknown> = {};
  const mockFetch: typeof fetch = async (_input, init) => {
    const headers = init?.headers as Record<string, string>;
    capturedAuth = headers?.Authorization ?? '';
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(makeStream([enc.encode(sseBody)]), {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  };

  const events: LlmStreamEvent[] = [];
  for await (const ev of streamDeepSeekChat({
    apiKey: 'sk-test-key',
    baseUrl: 'https://api.deepseek.com/',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: mockFetch,
  })) {
    events.push(ev);
  }

  assert.equal(capturedAuth, 'Bearer sk-test-key');
  assert.equal(capturedBody.stream, true);
  assert.deepEqual(capturedBody.stream_options, { include_usage: true });
  assert.deepEqual(events, [
    { type: 'delta', text: '你好' },
    { type: 'delta', text: '世界' },
    { type: 'finish', reason: 'stop' },
    {
      type: 'usage',
      usage: { promptTokens: 21, completionTokens: 4, totalTokens: 25, cacheHitTokens: 10 },
    },
  ]);
});

test('streamDeepSeekChat: 缺 apiKey 或上游返回非 2xx 时抛出清晰错误', async () => {
  await assert.rejects(async () => {
    for await (const _ of streamDeepSeekChat({
      apiKey: '   ',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      // no-op
    }
  }, /DEEPSEEK_API_KEY/);

  const mockFailFetch: typeof fetch = async () =>
    new Response('rate limit exceeded', { status: 429 });

  await assert.rejects(async () => {
    for await (const _ of streamDeepSeekChat({
      apiKey: 'sk-test',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: mockFailFetch,
    })) {
      // no-op
    }
  }, /429/);
});
