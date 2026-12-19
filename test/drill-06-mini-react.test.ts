import test from 'node:test';
import assert from 'node:assert/strict';
import { runMiniReAct } from '../src/drills/drill-06-mini-react.ts';
import type { MiniLlmResponse, MiniMessage } from '../src/drills/drill-06-mini-react.ts';

test('drill-06 MiniReAct: 非法 maxSteps 抛 RangeError，AbortSignal 中止立即抛错', async () => {
  const noopLlm = async (): Promise<MiniLlmResponse> => ({ content: 'ok', toolCalls: [] });

  await assert.rejects(
    () => runMiniReAct({ userPrompt: 'hi', maxSteps: 0, callLlm: noopLlm, tools: {} }),
    RangeError,
  );

  const ac = new AbortController();
  ac.abort();
  let llmCalled = 0;
  await assert.rejects(
    () =>
      runMiniReAct({
        userPrompt: 'hi',
        signal: ac.signal,
        callLlm: async () => {
          llmCalled += 1;
          return { content: 'never', toolCalls: [] };
        },
        tools: {},
      }),
    Error,
  );
  assert.equal(llmCalled, 0);
});

test('drill-06 MiniReAct: 工具报错/坏 JSON 不崩溃，走 role=tool 回喂模型第 2 轮自纠成功', async () => {
  let round = 0;
  const seenHistories: MiniMessage[][] = [];

  const result = await runMiniReAct({
    userPrompt: '帮我查订单 1001',
    callLlm: async (messages) => {
      seenHistories.push(structuredClone(messages));
      round += 1;
      if (round === 1) {
        return {
          content: '先查一下',
          toolCalls: [
            { id: 'c1', name: 'not_exist', arguments: '{}' },
            { id: 'c2', name: 'get_order', arguments: '{坏JSON' },
          ],
        };
      }
      if (round === 2) {
        return {
          content: '刚才出错了，我修正参数重查',
          toolCalls: [{ id: 'c3', name: 'get_order', arguments: '{"orderId":"1001"}' }],
        };
      }
      return { content: '订单 1001 已发货！', toolCalls: [] };
    },
    tools: {
      get_order: async (args) => {
        const { orderId } = args as { orderId: string };
        return { orderId, status: 'shipped' };
      },
    },
  });

  assert.equal(result.stopReason, 'stop');
  assert.equal(result.steps, 3);
  assert.equal(result.finalAnswer, '订单 1001 已发货！');

  // 验证第 2 轮发给模型的历史严格包含 assistant(tool_calls) + 两条 role='tool' 回喂报错
  const secondRoundMsgs = seenHistories[1]!;
  assert.equal(secondRoundMsgs[1]?.role, 'assistant');
  assert.equal(secondRoundMsgs[2]?.role, 'tool');
  assert.equal(secondRoundMsgs[3]?.role, 'tool');
  assert.equal(JSON.parse(secondRoundMsgs[2]!.content).ok, false);
  assert.equal(JSON.parse(secondRoundMsgs[3]!.content).ok, false);

  // 验证第 3 轮收到正确工具返回 ok: true
  const thirdRoundMsgs = seenHistories[2]!;
  const lastToolMsg = thirdRoundMsgs[thirdRoundMsgs.length - 1]!;
  assert.equal(lastToolMsg.role, 'tool');
  assert.deepEqual(JSON.parse(lastToolMsg.content), {
    ok: true,
    data: { orderId: '1001', status: 'shipped' },
  });
});

test('drill-06 MiniReAct: 模型死循环调工具时触发 maxSteps 熔断安全退出', async () => {
  const result = await runMiniReAct({
    userPrompt: '死循环测试',
    maxSteps: 3,
    callLlm: async () => ({
      content: '继续调',
      toolCalls: [{ id: 'loop', name: 'ping', arguments: '{}' }],
    }),
    tools: {
      ping: async () => 'pong',
    },
  });

  assert.equal(result.stopReason, 'max_steps');
  assert.equal(result.steps, 3);
  assert.equal(result.finalAnswer, '');
});
