import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  streamDeepSeekChat,
  type ChatMessage,
  type LlmStreamEvent,
  type LlmToolDefinition,
} from '../src/llm/deepseek-client.ts';

function makeStream(text: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(text));
      controller.close();
    },
  });
}

const weatherTool: LlmToolDefinition = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: '查询城市实时天气',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  },
};

test('streamDeepSeekChat: 透传 tools 并将单工具流式碎片按 index 完整拼接', async () => {
  // 复刻真实 DeepSeek 抓包：id 与 name 只在首帧出现，arguments 被拆成 7 片碎片
  const sseBody = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_01","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\""}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"city"}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\": \\""}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"上海"}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"}"}}]},"finish_reason":null}],"usage":null}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":282,"completion_tokens":38,"total_tokens":320}}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  let sentBody: Record<string, unknown> = {};
  const mockFetch: typeof fetch = async (_url, init) => {
    sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(makeStream(sseBody), { status: 200 });
  };

  const events: LlmStreamEvent[] = [];
  for await (const ev of streamDeepSeekChat({
    apiKey: 'sk-test',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '查上海天气' }],
    tools: [weatherTool],
    fetchImpl: mockFetch,
  })) {
    events.push(ev);
  }

  assert.deepEqual(sentBody.tools, [weatherTool]);
  assert.deepEqual(events, [
    {
      type: 'tool_calls',
      calls: [{ id: 'call_01', name: 'get_weather', arguments: '{"city": "上海"}' }],
    },
    { type: 'finish', reason: 'tool_calls' },
    { type: 'usage', usage: { promptTokens: 282, completionTokens: 38, totalTokens: 320 } },
  ]);
});

test('streamDeepSeekChat: 多个并发 tool_calls 交错到达时按 index 严格排序且不串台', async () => {
  // 故意让 index 1 先发首帧、index 0 后发，碎片交错穿插
  const sseBody = [
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_time","type":"function","function":{"name":"get_time","arguments":"{\\"tz"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_weather","type":"function","function":{"name":"get_weather","arguments":"{\\"city"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"function":{"arguments":"\\":\\"Asia/Shanghai\\"}"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\":\\"北京\\"}"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  const mockFetch: typeof fetch = async () => new Response(makeStream(sseBody), { status: 200 });

  const events: LlmStreamEvent[] = [];
  for await (const ev of streamDeepSeekChat({
    apiKey: 'sk-test',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '查北京天气和上海时间' }],
    tools: [weatherTool],
    fetchImpl: mockFetch,
  })) {
    events.push(ev);
  }

  const toolEvent = events.find((e) => e.type === 'tool_calls');
  assert.ok(toolEvent && toolEvent.type === 'tool_calls');
  assert.deepEqual(toolEvent.calls, [
    { id: 'call_weather', name: 'get_weather', arguments: '{"city":"北京"}' },
    { id: 'call_time', name: 'get_time', arguments: '{"tz":"Asia/Shanghai"}' },
  ]);
});

test('streamDeepSeekChat: 支持多轮 assistant(tool_calls) 与 role=tool 历史消息透传', async () => {
  const history: ChatMessage[] = [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '查上海天气' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'call_01',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"上海"}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_01', content: '{"temp":18,"desc":"晴"}' },
  ];

  const sseBody = [
    'data: {"choices":[{"index":0,"delta":{"content":"上海今天晴，18度。"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  let sentMessages: unknown;
  const mockFetch: typeof fetch = async (_url, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sentMessages = parsed.messages;
    return new Response(makeStream(sseBody), { status: 200 });
  };

  const texts: string[] = [];
  for await (const ev of streamDeepSeekChat({
    apiKey: 'sk-test',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: history,
    fetchImpl: mockFetch,
  })) {
    if (ev.type === 'delta') texts.push(ev.text);
  }

  assert.deepEqual(sentMessages, history);
  assert.equal(texts.join(''), '上海今天晴，18度。');
});
