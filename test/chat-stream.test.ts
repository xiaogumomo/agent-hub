import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import type { LlmStreamEvent, StreamChatOptions } from '../src/llm/deepseek-client.ts';

function makeTestConfig() {
  return loadConfig({
    LOG_LEVEL: 'silent',
    PRETTY_PRINT: 'false',
    DEEPSEEK_API_KEY: 'sk-mock',
  });
}

test('POST /v1/chat/stream: 非法请求体在 hijack 前返回 400 JSON 错误', async (t) => {
  const app = buildServer(makeTestConfig());
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/chat/stream',
    payload: { messages: [] },
  });
  assert.equal(res.statusCode, 400);
  const body = res.json<{ error: string; requestId: string }>();
  assert.ok(body.error);
  assert.ok(body.requestId);
});

test('POST /v1/chat/stream: 正常流式返回 text/event-stream、x-request-id、delta 与 done 帧', async (t) => {
  async function* mockStream(_opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    yield { type: 'delta', text: '流式' };
    yield { type: 'delta', text: '成功' };
    yield { type: 'finish', reason: 'stop' };
    yield { type: 'usage', usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 } };
  }

  const app = buildServer(makeTestConfig(), { streamChat: mockStream });
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/chat/stream',
    payload: { messages: [{ role: 'user', content: '你好' }] },
  });

  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/event-stream/);
  assert.equal(res.headers['x-accel-buffering'], 'no');
  assert.ok(res.headers['x-request-id'], 'hijack 后必须手动补回 x-request-id 响应头');
  assert.match(res.body, /event: delta\ndata: \{"text":"流式"\}\n\n/);
  assert.match(res.body, /event: delta\ndata: \{"text":"成功"\}\n\n/);
  assert.match(res.body, /event: done\ndata: .*"finishReason":"stop"/);
});

test('POST /v1/chat/stream: 流中途上游报错时推送 event: error 且不泄露内部敏感异常', async (t) => {
  async function* failingStream(): AsyncGenerator<LlmStreamEvent, void, void> {
    yield { type: 'delta', text: '第一段' };
    throw new Error('SECRET_UPSTREAM_STACK_999');
  }

  const app = buildServer(makeTestConfig(), { streamChat: failingStream });
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/chat/stream',
    payload: { messages: [{ role: 'user', content: '测试故障' }] },
  });

  assert.equal(res.statusCode, 200);
  assert.match(res.body, /event: delta\ndata: \{"text":"第一段"\}\n\n/);
  assert.match(res.body, /event: error\ndata: /);
  assert.equal(res.body.includes('SECRET_UPSTREAM_STACK_999'), false, '严禁将内部异常文本发给客户端');
});

test('POST /v1/chat/stream: 真实 TCP 客户端中途断连必须级联触发上游 AbortSignal（且不误杀）', async (t) => {
  let upstreamSignalAborted = false;
  let abortedAtStart = false;
  let startedResolve!: () => void;
  const started = new Promise<void>((r) => {
    startedResolve = r;
  });

  async function* slowStream(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    // 若错误监听了 request.raw.on('close')，这里一进来就已经是 true 了！
    abortedAtStart = Boolean(opts.signal?.aborted);
    yield { type: 'delta', text: '首字' };
    startedResolve();
    // 模拟上游慢生成，监听 signal 中止
    await new Promise<void>((resolve) => {
      if (opts.signal?.aborted) {
        upstreamSignalAborted = true;
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 5_000);
      opts.signal?.addEventListener(
        'abort',
        () => {
          upstreamSignalAborted = true;
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }

  const app = buildServer(makeTestConfig(), { streamChat: slowStream });
  await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await app.close();
  });

  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `http://127.0.0.1:${addr.port}/v1/chat/stream`;

  const clientAc = new AbortController();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '慢一点' }] }),
    signal: clientAc.signal,
  });
  assert.equal(res.status, 200);

  // 等服务端确认发出第一帧后，验证没有被 POST body 读完误杀
  await started;
  assert.equal(abortedAtStart, false, 'POST body 读完绝不能误触发 abort！');

  // 读到第一块数据后，客户端主动掐断连接
  const reader = res.body!.getReader();
  await reader.read();
  clientAc.abort();
  reader.releaseLock();

  // 给内核 TCP RST/FIN 传到服务端留 150ms
  for (let i = 0; i < 15 && !upstreamSignalAborted; i++) {
    await delay(20);
  }
  assert.equal(upstreamSignalAborted, true, '客户端提前断连必须触发服务端 controller.abort()！');
});
