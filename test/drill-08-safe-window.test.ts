import test from 'node:test';
import assert from 'node:assert/strict';
import { sliceSafeWindow } from '../src/drills/drill-08-safe-window.ts';
import type { WindowMessage } from '../src/drills/drill-08-safe-window.ts';

test('drill-08 SafeWindow: 非法 maxMessages 抛 RangeError，空数组返回 []', () => {
  assert.throws(() => sliceSafeWindow([], 0), RangeError);
  assert.throws(() => sliceSafeWindow([], -3), RangeError);
  assert.throws(() => sliceSafeWindow([], 2.5), RangeError);
  assert.deepEqual(sliceSafeWindow([], 5), []);
});

test('drill-08 SafeWindow: 永远保留 system 提示词，并剥离窗口开头连续孤立的 role=tool 防 400', () => {
  const history: WindowMessage[] = [
    { role: 'system', content: '你是严谨的企业客服助手' },
    { role: 'user', content: '查订单1和2' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'c1', name: 'get_order' },
        { id: 'c2', name: 'get_order' },
      ],
    },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    { role: 'tool', tool_call_id: 'c2', content: '{"ok":true}' },
    { role: 'assistant', content: '两个订单都已发货' },
    { role: 'user', content: '好的谢谢' },
  ];

  // maxMessages = 5 -> system 占 1 条，对话 budget = 4 -> 原始末尾 4 条是 [tool(c1), tool(c2), assistant, user]
  // 必须连续剥离 2 条孤立 tool，最终剩 [system, assistant, user]！
  const sliced = sliceSafeWindow(history, 5);
  assert.deepEqual(sliced, [
    { role: 'system', content: '你是严谨的企业客服助手' },
    { role: 'assistant', content: '两个订单都已发货' },
    { role: 'user', content: '好的谢谢' },
  ]);

  // 确认没有污染原数组
  assert.equal(history.length, 7);
});

test('drill-08 SafeWindow: 窗口足够大时完整保留 assistant(tool_calls) 与其配对 tool', () => {
  const history: WindowMessage[] = [
    { role: 'user', content: '查时间' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'get_time' }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"time":"14:00"}' },
    { role: 'assistant', content: '现在14点' },
  ];

  // 末尾 3 条开头是 assistant(tool_calls)，完整配对，绝不能误删！
  const sliced = sliceSafeWindow(history, 3);
  assert.equal(sliced.length, 3);
  assert.equal(sliced[0]?.role, 'assistant');
  assert.equal(sliced[1]?.role, 'tool');
  assert.equal(sliced[2]?.role, 'assistant');
});

test('drill-08 SafeWindow: system 条数本身大于等于 maxMessages 时安全截断不越界', () => {
  const history: WindowMessage[] = [
    { role: 'system', content: '规则1' },
    { role: 'system', content: '规则2' },
    { role: 'user', content: '你好' },
  ];

  assert.deepEqual(sliceSafeWindow(history, 1), [{ role: 'system', content: '规则1' }]);
  assert.deepEqual(sliceSafeWindow(history, 2), [
    { role: 'system', content: '规则1' },
    { role: 'system', content: '规则2' },
  ]);
});
