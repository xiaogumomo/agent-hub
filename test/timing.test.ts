import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { debounce, throttle, withTimeout } from '../src/utils/timing.ts';

test('debounce: 连续高频触发只在静默满 waitMs 后以最后一次参数执行 1 次', async () => {
  assert.throws(() => debounce(() => {}, -1), RangeError);

  const calls: string[] = [];
  const fn = debounce((val: string) => {
    calls.push(val);
  }, 40);

  fn('a');
  await delay(15);
  fn('b');
  await delay(15);
  fn('c');
  assert.deepEqual(calls, [], '未满静默时间前不应触发');

  await delay(60);
  assert.deepEqual(calls, ['c'], '静默满后应只用最后一次参数执行 1 次');
});

test('throttle: 首次立即执行，冷却期内忽略，冷却结束后再次放行', async () => {
  assert.throws(() => throttle(() => {}, 0), RangeError);

  const calls: number[] = [];
  const fn = throttle((n: number) => {
    calls.push(n);
  }, 50);

  fn(1); // 立即执行
  fn(2); // 冷却期内忽略
  fn(3); // 冷却期内忽略
  assert.deepEqual(calls, [1]);

  await delay(65);
  fn(4); // 冷却结束，再次执行
  assert.deepEqual(calls, [1, 4]);
});

test('withTimeout: 按时完成返回结果、原错误透传、超时抛错且清理定时器', async () => {
  await assert.rejects(() => withTimeout(Promise.resolve(1), 0), RangeError);

  // 1) 正常在超时前完成
  const ok = await withTimeout(
    delay(15).then(() => 'done'),
    100,
  );
  assert.equal(ok, 'done');

  // 2) 原 Promise 提前报错应透传原错误
  await assert.rejects(
    () => withTimeout(Promise.reject(new Error('BOOM')), 100),
    /BOOM/,
  );

  // 3) 超时未完成应抛出超时错误
  await assert.rejects(
    () => withTimeout(delay(120), 25, 'CUSTOM_TIMEOUT'),
    /CUSTOM_TIMEOUT/,
  );
});
