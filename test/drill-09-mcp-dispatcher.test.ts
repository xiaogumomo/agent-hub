import test from 'node:test';
import assert from 'node:assert/strict';
import { createMiniMcpDispatcher } from '../src/drills/drill-09-mcp-dispatcher.ts';

test('drill-09 MCP Dispatcher: 完整覆盖 initialize / tools/list / tools/call 正常与业务报错 + 标准错误码', async () => {
  const dispatch = createMiniMcpDispatcher([
    {
      name: 'add',
      description: '两数相加',
      inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } },
      execute: async (args) => {
        const a = Number(args.a);
        const b = Number(args.b);
        if (Number.isNaN(a) || Number.isNaN(b)) {
          throw new Error('a 和 b 必须是数字');
        }
        return { sum: a + b };
      },
    },
  ]);

  // 1. 非法信封 -> -32600
  const badEnv = await dispatch({ jsonrpc: '1.0', method: 'initialize' });
  assert.equal(badEnv.error?.code, -32600);

  // 2. initialize 握手
  const initRes = await dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initRes.id, 1);
  assert.equal(initRes.error, undefined);
  assert.equal((initRes.result as { protocolVersion: string }).protocolVersion, '2025-03-26');

  // 3. tools/list 动态发现（确认不暴露 execute 函数）
  const listRes = await dispatch({ jsonrpc: '2.0', id: 'req-2', method: 'tools/list' });
  const tools = (listRes.result as { tools: Record<string, unknown>[] }).tools;
  assert.equal(tools.length, 1);
  assert.equal(tools[0]?.name, 'add');
  assert.equal('execute' in tools[0]!, false);

  // 4. tools/call 正常执行
  const okCall = await dispatch({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'add', arguments: { a: 7, b: 8 } },
  });
  const okResult = okCall.result as { content: { type: string; text: string }[]; isError: boolean };
  assert.equal(okResult.isError, false);
  assert.deepEqual(JSON.parse(okResult.content[0]!.text), { sum: 15 });

  // 5. tools/call 业务执行报错 -> 必须放 result.isError = true，不放外层 error！
  const bizErrCall = await dispatch({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'add', arguments: { a: 'oops', b: 1 } },
  });
  assert.equal(bizErrCall.error, undefined);
  const bizResult = bizErrCall.result as { content: { type: string; text: string }[]; isError: boolean };
  assert.equal(bizResult.isError, true);
  assert.match(bizResult.content[0]!.text, /数字/);

  // 6. tools/call 未知工具 -> -32602
  const unknownTool = await dispatch({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'nope' },
  });
  assert.equal(unknownTool.error?.code, -32602);

  // 7. 未知方法 -> -32601
  const unknownMethod = await dispatch({ jsonrpc: '2.0', id: 6, method: 'resources/read' });
  assert.equal(unknownMethod.error?.code, -32601);
});
