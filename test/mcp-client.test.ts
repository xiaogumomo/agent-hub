import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { createMcpClientRegistry } from '../src/mcp/mcp-client.ts';
import { runAgentLoop } from '../src/agent/agent-loop.ts';
import type { LlmStreamEvent, StreamChatOptions } from '../src/llm/deepseek-client.ts';

test('MCP 双向真 HTTP 闭环: Client 连接 Server 动态发现工具 -> 零改造接入 runAgentLoop 完成多轮调用与自纠', async (t) => {
  await assert.rejects(() => createMcpClientRegistry('   '), RangeError);

  // 1) 启动真实本地 HTTP Fastify 服务（内含你刚写好的 POST /mcp 端点）
  const app = buildServer(loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await app.close();
  });

  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

  // 2) 用 MCP Client 跨真实 HTTP 握手并动态发现远端工具
  const mcpRegistry = await createMcpClientRegistry(mcpUrl);
  const defs = mcpRegistry.toLlmDefinitions();
  assert.ok(defs.some((d) => d.function.name === 'get_current_time'));
  assert.ok(defs.some((d) => d.function.name === 'task_board'));

  // 3) 坏 JSON 参数在 Client 侧优雅拦截不崩溃
  const badJsonRes = await mcpRegistry.executeToolCall({
    id: 'c0',
    name: 'task_board',
    arguments: '{broken',
  });
  assert.equal(badJsonRes.ok, false);

  // 4) 直接塞进工单 03 的 runAgentLoop（一行代码不改！）：
  //    第 1 步模型传缺参数 -> 远端 MCP 返回 isError:true -> Client 返回 ok:false 回喂模型 -> 第 2 步自纠成功！
  let step = 0;
  async function* mockLlm(_opts: StreamChatOptions): AsyncGenerator<LlmStreamEvent, void, void> {
    step++;
    if (step === 1) {
      yield {
        type: 'tool_calls',
        calls: [{ id: 'call_1', name: 'task_board', arguments: JSON.stringify({ action: 'add' }) }],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    if (step === 2) {
      yield {
        type: 'tool_calls',
        calls: [
          {
            id: 'call_2',
            name: 'task_board',
            arguments: JSON.stringify({ action: 'add', title: 'MCP双向闭环成功', priority: 'high' }),
          },
        ],
      };
      yield { type: 'finish', reason: 'tool_calls' };
      return;
    }
    yield { type: 'delta', text: '已通过远端 MCP 工具成功创建高优任务！' };
    yield { type: 'finish', reason: 'stop' };
  }

  const events = [];
  for await (const ev of runAgentLoop({
    apiKey: 'sk-mock',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: '用远端 MCP 帮我加个任务' }],
    registry: mcpRegistry,
    streamChat: mockLlm,
  })) {
    events.push(ev);
  }

  const toolResults = events.filter((e) => e.type === 'tool_result');
  assert.equal(toolResults.length, 2);
  assert.equal(toolResults[0]?.type === 'tool_result' && toolResults[0].result.ok, false, '第1步缺 title 应透传远端 isError');
  assert.equal(toolResults[1]?.type === 'tool_result' && toolResults[1].result.ok, true, '第2步自纠后远端 MCP 应执行成功');
  assert.match(
    toolResults[1]?.type === 'tool_result' && toolResults[1].result.ok ? String(toolResults[1].result.data) : '',
    /MCP双向闭环成功/,
  );
});
