import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolCallAssembler } from '../src/drills/drill-04-tool-assembler.ts';

test('drill-04 ToolCallAssembler: 空输入返回 []，非法 index 抛 RangeError', () => {
  const assembler = createToolCallAssembler();
  assert.deepEqual(assembler.finalize(), []);

  assert.throws(() => assembler.push({ index: -1, id: 'x', name: 'fn' }), RangeError);
  assert.throws(() => assembler.push({ index: 1.5, id: 'x', name: 'fn' }), RangeError);
});

test('drill-04 ToolCallAssembler: 多个并发 tool_calls 碎片交错到达，按 index 数字升序完整拼装不串台', () => {
  const assembler = createToolCallAssembler();

  // 故意让 index=10、index=2、index=0 交错到达，检验数字升序（防字典序把 10 排在 2 前面！）
  assembler.push({ index: 10, id: 'call_10', name: 'calc', argumentsDelta: '{"a":' });
  assembler.push({ index: 2, id: 'call_2', name: 'search_kb', argumentsDelta: '{"q":"报错' });
  assembler.push({ index: 0, id: 'call_0', name: 'get_time', argumentsDelta: '{}' });
  assembler.push({ index: 10, argumentsDelta: '1,"b":2}' });
  assembler.push({ index: 2, argumentsDelta: '码401"}' });

  const calls = assembler.finalize();
  assert.deepEqual(calls, [
    { id: 'call_0', name: 'get_time', arguments: '{}' },
    { id: 'call_2', name: 'search_kb', arguments: '{"q":"报错码401"}' },
    { id: 'call_10', name: 'calc', arguments: '{"a":1,"b":2}' },
  ]);
});

test('drill-04 ToolCallAssembler: 缺失 id 或 name 的残缺工具调用在 finalize 时抛 Error 拦截', () => {
  const missingName = createToolCallAssembler();
  missingName.push({ index: 0, id: 'call_1', argumentsDelta: '{}' });
  assert.throws(() => missingName.finalize(), Error);

  const missingId = createToolCallAssembler();
  missingId.push({ index: 0, name: 'get_time', argumentsDelta: '{}' });
  assert.throws(() => missingId.finalize(), Error);
});
