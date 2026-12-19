import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { asyncPool } from '../src/utils/async-pool.ts';

test('asyncPool: 非法 limit 必须抛出 RangeError', async () => {
  await assert.rejects(() => asyncPool([1, 2], 0, async (x) => x), RangeError);
  await assert.rejects(() => asyncPool([1, 2], -3, async (x) => x), RangeError);
  await assert.rejects(() => asyncPool([1, 2], 1.5, async (x) => x), RangeError);
  await assert.rejects(() => asyncPool([1, 2], Number.NaN, async (x) => x), RangeError);
});

test('asyncPool: 空数组直接返回空数组且不调用 worker', async () => {
  let called = 0;
  const res = await asyncPool([], 3, async (x) => {
    called++;
    return x;
  });
  assert.deepEqual(res, []);
  assert.equal(called, 0);
});

test('asyncPool: 严格遵守并发上限且结果按输入顺序保序', async () => {
  const inputs = [40, 10, 30, 5, 25, 15, 20];
  let running = 0;
  let maxRunning = 0;

  const res = await asyncPool(inputs, 3, async (ms, idx) => {
    running++;
    if (running > maxRunning) maxRunning = running;
    await delay(ms);
    running--;
    return `${idx}:${ms}`;
  });

  assert.equal(maxRunning, 3, `最大并发应为 3，实际为 ${maxRunning}`);
  assert.deepEqual(
    res,
    inputs.map((ms, idx) => `${idx}:${ms}`),
  );
});

test('asyncPool: limit 大于 items.length 时正常工作', async () => {
  const res = await asyncPool(['a', 'b'], 10, async (s, i) => `${s}-${i}`);
  assert.deepEqual(res, ['a-0', 'b-1']);
});

test('asyncPool: 任意 worker 抛错立即 reject 且阻断新任务启动', async () => {
  const started: number[] = [];

  await assert.rejects(
    () =>
      asyncPool([0, 1, 2, 3, 4, 5], 2, async (n) => {
        started.push(n);
        if (n === 1) {
          await delay(10);
          throw new Error('boom-1');
        }
        await delay(50);
        return n;
      }),
    /boom-1/,
  );

  // 并发为 2：任务 0 和 1 启动后，任务 1 在 10ms 报错，此时不应再启动后面的任务 2/3/4/5
  await delay(80);
  assert.deepEqual(started.sort((a, b) => a - b), [0, 1]);
});
