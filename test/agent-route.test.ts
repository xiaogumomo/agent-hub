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

function parseSseFrames(body: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const rawBlock of body.split('\n\n')) {
    const block = rawBlock.trim();
    if (!block || block.startsWith(':')) continue;
    let event = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (event && data) {
      frames.push({ event, data: JSON.parse(data) as Record<string, unknown> });
    }
  }
  return frames;
}

test('POST /v1/agent/run: 非法请求体在 hijack 前返回 400 JSON 错误', async (t) => {
  const app = buildServer(makeTestConfig());
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/agent/run',
    payload: { messages: [], maxSteps: 999 },
  });
  assert.equal(res.statusCode, 400);
  const body = res.json<{ error: string; requestId: string }>();
  assert.ok(body.error);
  assert.ok(body.requestId);
});

test('POST /v1/agent/run: 端到端推送 tool_call -> tool_result -> delta -> done 且可连续多次请求', async (t) => {
  let llmCallCount = 0;

  async function* mockStream(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    llmCallCount++;
    // 第 1 次请求的第 1 轮：让模型调内置工具 task_board 添加任务
    if (llmCallCount === 1) {
      assert.ok(opts.tools && opts.tools.some((tool) => tool.function.name === 'task_board'));
      yield {
        type: 'tool_calls',
        calls: [
          {
            id: 'call_add_1',
            name: 'task_board',
            arguments: JSON.stringify({ action: 'add', title: '完成检索接口联调', priority: 'high' }),
          },
        ],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      yield { type: 'usage', usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 } };
      return;
    }

    // 第 1 次请求的第 2 轮：模型拿到工具结果后输出最终答复
    if (llmCallCount === 2) {
      yield { type: 'delta', text: '已添加高优先级任务。' };
      yield { type: 'finish', reason: 'stop' };
      yield { type: 'usage', usage: { promptTokens: 40, completionTokens: 8, totalTokens: 48 } };
      return;
    }

    // 第 2 次独立 HTTP 请求：验证内置 registry 多次调用 toLlmDefinitions 不报错
    yield { type: 'delta', text: '第二次请求正常' };
    yield { type: 'finish', reason: 'stop' };
    yield { type: 'usage', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
  }

  const app = buildServer(makeTestConfig(), { streamChat: mockStream });
  t.after(async () => {
    await app.close();
  });

  // 发起第 1 次 HTTP 请求
  const res1 = await app.inject({
    method: 'POST',
    url: '/v1/agent/run',
    payload: {
      messages: [{ role: 'user', content: '帮我加个高优任务：完成检索接口联调' }],
      maxSteps: 4,
    },
  });

  assert.equal(res1.statusCode, 200);
  assert.match(String(res1.headers['content-type']), /text\/event-stream/);
  assert.equal(res1.headers['x-accel-buffering'], 'no');
  assert.ok(res1.headers['x-request-id'], 'hijack 后必须手动补回 x-request-id 响应头');

  const frames = parseSseFrames(res1.body);
  assert.deepEqual(
    frames.map((f) => f.event),
    ['tool_call', 'tool_result', 'delta', 'done'],
  );
  assert.equal((frames[1]?.data['result'] as { ok?: boolean })?.ok, true);
  assert.equal(frames[2]?.data['text'], '已添加高优先级任务。');
  assert.equal(frames[3]?.data['steps'], 2);

  // 发起第 2 次独立 HTTP 请求，确保 registry.toLlmDefinitions() 可幂等重复调用
  const res2 = await app.inject({
    method: 'POST',
    url: '/v1/agent/run',
    payload: {
      messages: [{ role: 'user', content: '你好' }],
    },
  });
  assert.equal(res2.statusCode, 200);
  const frames2 = parseSseFrames(res2.body);
  assert.deepEqual(
    frames2.map((f) => f.event),
    ['delta', 'done'],
  );
});

test('POST /v1/agent/run: 执行中途上游报错时推送 event: error 且不泄露内部敏感异常', async (t) => {
  async function* failingStream(): AsyncGenerator<LlmStreamEvent, void, void> {
    yield { type: 'delta', text: '半截回答' };
    throw new Error('SECRET_DB_PASSWORD_XYZ');
  }

  const app = buildServer(makeTestConfig(), { streamChat: failingStream });
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({
    method: 'POST',
    url: '/v1/agent/run',
    payload: { messages: [{ role: 'user', content: '触发错误' }] },
  });

  assert.equal(res.statusCode, 200);
  assert.match(res.body, /event: delta\n/);
  assert.match(res.body, /event: error\n/);
  assert.equal(res.body.includes('SECRET_DB_PASSWORD_XYZ'), false, '严禁向前端泄露内部报错细节');
});

test('POST /v1/agent/run: 真实 TCP 客户端中途断连必须级联触发上游 AbortSignal（且不误杀）', async (t) => {
  let upstreamSignalAborted = false;
  let abortedAtStart = false;
  let startedResolve!: () => void;
  const started = new Promise<void>((r) => {
    startedResolve = r;
  });

  async function* slowStream(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    abortedAtStart = Boolean(opts.signal?.aborted);
    yield { type: 'delta', text: '正在思考' };
    startedResolve();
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
  const url = `http://127.0.0.1:${addr.port}/v1/agent/run`;

  const clientAc = new AbortController();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '慢一点' }] }),
    signal: clientAc.signal,
  });
  assert.equal(res.status, 200);

  await started;
  assert.equal(abortedAtStart, false, 'POST body 读完绝不能误触发 abort！');

  const reader = res.body!.getReader();
  await reader.read();
  clientAc.abort();
  reader.releaseLock();

  for (let i = 0; i < 15 && !upstreamSignalAborted; i++) {
    await delay(20);
  }
  assert.equal(upstreamSignalAborted, true, '客户端提前断连必须触发服务端 controller.abort()！');
});
