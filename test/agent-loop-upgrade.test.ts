import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { runAgentLoop } from '../src/agent/agent-loop.ts';
import type { AgentEvent } from '../src/agent/agent-loop.ts';
import { createToolRegistry, defineTool } from '../src/agent/tools.ts';
import type { ChatMessage, LlmStreamEvent, StreamChatOptions } from '../src/llm/deepseek-client.ts';

test('agent-loop 升级1: maxHistoryMessages 保留 system 并剥离孤立 tool，防止上下文爆炸与 400', async () => {
  const registry = createToolRegistry([]);
  const capturedBatches: ChatMessage[][] = [];

  async function* mockLlm(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent> {
    capturedBatches.push([...opts.messages]);
    yield { type: 'delta', text: '收到' };
    yield { type: 'finish', reason: 'stop' };
  }

  // 非法参数抛 RangeError
  await assert.rejects(async () => {
    for await (const _ of runAgentLoop({
      apiKey: 'sk-test',
      baseUrl: 'http://mock',
      model: 'mock',
      messages: [{ role: 'user', content: 'hi' }],
      registry,
      maxHistoryMessages: 0,
      streamChat: mockLlm,
    })) {
      // noop
    }
  }, RangeError);

  // 构造带 system + 工具调用历史的长上下文，maxHistoryMessages = 4
  const longHistory: ChatMessage[] = [
    { role: 'system', content: '你是严谨的客服' },
    { role: 'user', content: '查订单1' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_order', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'c1', content: '{"status":"ok"}' },
    { role: 'assistant', content: '订单1已发货' },
    { role: 'user', content: '好的谢谢' },
  ];

  for await (const _ of runAgentLoop({
    apiKey: 'sk-test',
    baseUrl: 'http://mock',
    model: 'mock',
    messages: longHistory,
    registry,
    maxHistoryMessages: 4,
    streamChat: mockLlm,
  })) {
    // noop
  }

  // system 占 1 条，对话预算 3 条 -> 末尾 3 条原为 [tool(c1), assistant, user]
  // 剥离孤立 tool(c1) 后，发给 LLM 的必须是 [system, assistant, user]！
  assert.deepEqual(capturedBatches[0], [
    { role: 'system', content: '你是严谨的客服' },
    { role: 'assistant', content: '订单1已发货' },
    { role: 'user', content: '好的谢谢' },
  ]);
});

test('agent-loop 升级2: toolTimeoutMs 超时熔断走 role=tool 回喂自纠不崩溃，并记录 durationMs', async () => {
  const slowTool = defineTool({
    name: 'slow_api',
    description: '模拟卡死 500ms 的外部接口',
    parameters: z.object({}),
    execute: async () => {
      await new Promise((r) => setTimeout(r, 500));
      return { ok: 'too-late' };
    },
  });
  const registry = createToolRegistry([slowTool]);

  let round = 0;
  const llmReceived: ChatMessage[][] = [];

  async function* mockLlm(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent> {
    llmReceived.push([...opts.messages]);
    round += 1;
    if (round === 1) {
      yield {
        type: 'tool_calls',
        calls: [{ id: 'call_slow', name: 'slow_api', arguments: '{}' }],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    yield { type: 'delta', text: '外部接口暂时超时，请稍后重试。' };
    yield { type: 'finish', reason: 'stop' };
  }

  // 非法 toolTimeoutMs 抛 RangeError
  await assert.rejects(async () => {
    for await (const _ of runAgentLoop({
      apiKey: 'sk-test',
      baseUrl: 'http://mock',
      model: 'mock',
      messages: [{ role: 'user', content: '查接口' }],
      registry,
      toolTimeoutMs: -10,
      streamChat: mockLlm,
    })) {
      // noop
    }
  }, RangeError);

  const events: AgentEvent[] = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-test',
    baseUrl: 'http://mock',
    model: 'mock',
    messages: [{ role: 'user', content: '帮我查外部接口' }],
    registry,
    toolTimeoutMs: 40,
    streamChat: mockLlm,
  })) {
    events.push(ev);
  }

  const toolResultEv = events.find((e) => e.type === 'tool_result');
  assert.ok(toolResultEv && toolResultEv.type === 'tool_result');
  assert.equal(toolResultEv.result.ok, false);
  assert.match(toolResultEv.result.error, /timed out/i);
  assert.equal(typeof toolResultEv.durationMs, 'number');
  assert.ok((toolResultEv.durationMs ?? 0) >= 30);

  // 验证超时错误被回喂给了第 2 轮 LLM，模型优雅降级答复而未崩溃
  const secondRoundMsgs = llmReceived[1]!;
  const lastMsg = secondRoundMsgs[secondRoundMsgs.length - 1]!;
  assert.equal(lastMsg.role, 'tool');
  assert.equal(JSON.parse(lastMsg.content).ok, false);

  const doneEv = events.find((e) => e.type === 'done');
  assert.ok(doneEv && doneEv.type === 'done');
  assert.equal(doneEv.steps, 2);
});
