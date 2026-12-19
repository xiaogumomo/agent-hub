import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

function makeTestApp() {
  return buildServer(loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }));
}

test('POST /mcp: initialize 握手 + tools/list 发现工具 + tools/call 正常与报错调用 + 标准 JSON-RPC 错误码', async (t) => {
  const app = makeTestApp();
  t.after(async () => {
    await app.close();
  });

  // 1) initialize 握手
  const initRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    },
  });
  assert.equal(initRes.statusCode, 200);
  const initBody = initRes.json<{
    jsonrpc: string;
    id: number;
    result: { protocolVersion: string; capabilities: Record<string, unknown>; serverInfo: { name: string } };
  }>();
  assert.equal(initBody.jsonrpc, '2.0');
  assert.equal(initBody.id, 1);
  assert.equal(initBody.result.protocolVersion, '2025-03-26');
  assert.equal(initBody.result.serverInfo.name, 'agent-hub');

  // 2) tools/list 动态发现工具（包含标准 inputSchema）
  const listRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  assert.equal(listRes.statusCode, 200);
  const listBody = listRes.json<{
    result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> };
  }>();
  const taskTool = listBody.result.tools.find((tool) => tool.name === 'task_board');
  assert.ok(taskTool, 'tools/list 应暴露内置工具 task_board');
  assert.equal(taskTool.inputSchema['type'], 'object');

  // 3) tools/call 正常调用 task_board 添加任务
  const callRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'task_board',
        arguments: { action: 'add', title: '完成MCP服务端', priority: 'high' },
      },
    },
  });
  assert.equal(callRes.statusCode, 200);
  const callBody = callRes.json<{
    result: { content: Array<{ type: string; text: string }>; isError: boolean };
  }>();
  assert.equal(callBody.result.isError, false);
  const parsedData = JSON.parse(callBody.result.content[0]?.text ?? '{}') as { title?: string; priority?: string };
  assert.equal(parsedData.title, '完成MCP服务端');
  assert.equal(parsedData.priority, 'high');

  // 4) tools/call 参数非法时走 ToolRegistry 拦截 -> 返回 isError: true（不崩溃！）
  const badToolRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'task_board', arguments: { action: 'add' } }, // 缺少 title
    },
  });
  const badToolBody = badToolRes.json<{ result: { content: Array<{ text: string }>; isError: boolean } }>();
  assert.equal(badToolBody.result.isError, true);
  assert.ok(badToolBody.result.content[0]?.text.length);

  // 5) 未知方法 -> -32601；非法 JSON-RPC 信封 -> -32600；tools/call 缺 name -> -32602
  const unknownMethod = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 5, method: 'prompts/unknown' },
  });
  assert.equal(unknownMethod.json<{ error: { code: number } }>().error.code, -32601);

  const invalidEnvelope = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { hello: 'world' },
  });
  assert.equal(invalidEnvelope.json<{ error: { code: number } }>().error.code, -32600);

  const missingName = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 6, method: 'tools/call', params: {} },
  });
  assert.equal(missingName.json<{ error: { code: number } }>().error.code, -32602);
});
