import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  createBuiltinTools,
  createToolRegistry,
  defineTool,
} from '../src/agent/tools.ts';
import { runAgentLoop, type AgentEvent } from '../src/agent/agent-loop.ts';
import type { LlmStreamEvent, StreamChatOptions } from '../src/llm/deepseek-client.ts';

test('ToolRegistry: 自动从 Zod 生成 JSON Schema，并优雅拦截未知工具/坏JSON/校验失败不崩溃', async () => {
  const searchTool = defineTool({
    name: 'search_tasks',
    description: '按优先级搜索任务',
    parameters: z.object({
      priority: z.enum(['low', 'medium', 'high']),
    }),
    execute: ({ priority }) => [{ id: 1, priority }],
  });

  const registry = createToolRegistry([searchTool]);
  const defs = registry.toLlmDefinitions();
  assert.equal(defs.length, 1);
  assert.equal(defs[0]?.function.name, 'search_tasks');
  assert.equal(defs[0]?.function.parameters.type, 'object');

  // 1. 未知工具
  const r1 = await registry.executeToolCall({ id: 'c1', name: 'not_exist', arguments: '{}' });
  assert.equal(r1.ok, false);
  assert.match(r1.error, /Unknown tool/);

  // 2. 畸形 JSON（模型抽风少右括号）
  const r2 = await registry.executeToolCall({ id: 'c2', name: 'search_tasks', arguments: '{"priority":"high"' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /Invalid JSON/i);

  // 3. Zod 校验失败（字段名拼错）
  const r3 = await registry.executeToolCall({ id: 'c3', name: 'search_tasks', arguments: '{"level":"high"}' });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /priority/);

  // 4. 合法参数正常执行
  const r4 = await registry.executeToolCall({ id: 'c4', name: 'search_tasks', arguments: '{"priority":"high"}' });
  assert.deepEqual(r4, { ok: true, data: [{ id: 1, priority: 'high' }] });
});

test('runAgentLoop: 完整 2 步 ReAct 闭环（调用工具 + 严格多轮协议 + 跨步 usage 累加）', async () => {
  const registry = createToolRegistry(createBuiltinTools());
  const receivedHistories: StreamChatOptions['messages'][] = [];

  let round = 0;
  async function* mockStream(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    round++;
    receivedHistories.push([...opts.messages]);

    if (round === 1) {
      yield {
        type: 'tool_calls',
        calls: [{ id: 'call_add', name: 'task_board', arguments: '{"action":"add","title":"写RAG","priority":"high"}' }],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      yield { type: 'usage', usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cacheHitTokens: 0 } };
      return;
    }

    yield { type: 'delta', text: '已为你创建高优先级任务：' };
    yield { type: 'delta', text: '写RAG。' };
    yield { type: 'finish', reason: 'stop' };
    yield { type: 'usage', usage: { promptTokens: 150, completionTokens: 15, totalTokens: 165, cacheHitTokens: 80 } };
  }

  const events: AgentEvent[] = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-mock',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    systemPrompt: '你是任务助手',
    messages: [{ role: 'user', content: '帮我加一个高优先级任务：写RAG' }],
    registry,
    streamChat: mockStream,
  })) {
    events.push(ev);
  }

  // 验证第 2 轮发给模型的历史严格包含：system, user, assistant(tool_calls), tool(tool_call_id)
  const round2History = receivedHistories[1];
  assert.ok(round2History);
  assert.equal(round2History.length, 4);
  assert.equal(round2History[0]?.role, 'system');
  assert.equal(round2History[2]?.role, 'assistant');
  assert.equal(round2History[3]?.role, 'tool');
  if (round2History[3]?.role === 'tool') {
    assert.equal(round2History[3].tool_call_id, 'call_add');
    assert.match(round2History[3].content, /写RAG/);
  }

  const doneEv = events.at(-1);
  assert.ok(doneEv && doneEv.type === 'done');
  assert.equal(doneEv.steps, 2);
  assert.equal(doneEv.finishReason, 'stop');
  assert.deepEqual(doneEv.usage, {
    promptTokens: 250,
    completionTokens: 35,
    totalTokens: 285,
    cacheHitTokens: 80,
  });
});

test('runAgentLoop: 模型第 1 步传错参数 -> Zod 报错回喂 role=tool -> 第 2 步模型自纠成功', async () => {
  const weatherTool = defineTool({
    name: 'get_weather',
    description: '查天气',
    parameters: z.object({ city: z.string().min(1) }),
    execute: ({ city }) => ({ city, temp: 22 }),
  });
  const registry = createToolRegistry([weatherTool]);

  let round = 0;
  let seenCorrectionPrompt = false;
  async function* mockStream(opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    round++;
    if (round === 1) {
      // 第 1 步故意拼错字段名 location 而非 city
      yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'get_weather', arguments: '{"location":"上海"}' }] };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    if (round === 2) {
      // 校验上一轮确实把错误信息回喂进了 role: 'tool'
      const lastMsg = opts.messages.at(-1);
      if (lastMsg?.role === 'tool' && lastMsg.content.includes('city')) {
        seenCorrectionPrompt = true;
      }
      // 第 2 步模型看到报错后自纠，传出正确字段 city
      yield { type: 'tool_calls', calls: [{ id: 'c2', name: 'get_weather', arguments: '{"city":"上海"}' }] };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    yield { type: 'delta', text: '上海22度' };
    yield { type: 'finish', reason: 'stop' };
  }

  const events: AgentEvent[] = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-mock',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '上海天气？' }],
    registry,
    streamChat: mockStream,
  })) {
    events.push(ev);
  }

  assert.equal(seenCorrectionPrompt, true, '第 1 步 Zod 报错必须回喂到 role=tool');
  const doneEv = events.at(-1);
  assert.ok(doneEv && doneEv.type === 'done');
  assert.equal(doneEv.steps, 3);
  assert.equal(doneEv.finishReason, 'stop');
});

test('runAgentLoop: 模型死循环调工具时触发 maxSteps 熔断安全退出', async () => {
  const registry = createToolRegistry(createBuiltinTools());
  let calls = 0;

  async function* infiniteToolStream(): AsyncGenerator<LlmStreamEvent, void, void> {
    calls++;
    yield { type: 'tool_calls', calls: [{ id: `c_${calls}`, name: 'get_current_time', arguments: '{}' }] };
    yield { type: 'finish', reason: 'tool_calls' };
  }

  const events: AgentEvent[] = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-mock',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '一直查时间' }],
    registry,
    maxSteps: 3,
    streamChat: infiniteToolStream,
  })) {
    events.push(ev);
  }

  assert.equal(calls, 3);
  const doneEv = events.at(-1);
  assert.ok(doneEv && doneEv.type === 'done');
  assert.equal(doneEv.steps, 3);
  assert.equal(doneEv.finishReason, 'max_steps');
});

test('runAgentLoop: AbortSignal 中止后立刻抛错终止，不再发起下一轮 LLM 请求', async () => {
  const registry = createToolRegistry(createBuiltinTools());
  const ac = new AbortController();
  let rounds = 0;

  async function* mockStream(): AsyncGenerator<LlmStreamEvent, void, void> {
    rounds++;
    yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'get_current_time', arguments: '{}' }] };
    yield { type: 'finish', reason: 'tool_calls' };
    // 第 1 轮结束后客户端中止
    ac.abort(new Error('client-cancelled'));
  }

  await assert.rejects(async () => {
    for await (const _ of runAgentLoop({
      apiKey: 'sk-mock',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: '几点了' }],
      registry,
      signal: ac.signal,
      streamChat: mockStream,
    })) {
      // no-op
    }
  }, /client-cancelled/);

  assert.equal(rounds, 1, '第 1 轮中止后绝不能发起第 2 轮请求');
});
