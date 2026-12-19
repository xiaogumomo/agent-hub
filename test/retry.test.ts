import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/utils/retry.ts';

test('withRetry: 非法 maxRetries 或 baseDelayMs 抛出 RangeError', async () => {
  await assert.rejects(() => withRetry(async () => 1, { maxRetries: -1, baseDelayMs: 10 }), RangeError);
  await assert.rejects(() => withRetry(async () => 1, { maxRetries: 1.5, baseDelayMs: 10 }), RangeError);
  await assert.rejects(() => withRetry(async () => 1, { maxRetries: 1, baseDelayMs: 0 }), RangeError);
});

test('withRetry: 前两次失败、第 3 次成功，且传入递增的 attempt (1, 2, 3)', async () => {
  const attempts: number[] = [];
  const start = performance.now();

  const res = await withRetry(
    async (attempt) => {
      attempts.push(attempt);
      if (attempt < 3) throw new Error(`fail-${attempt}`);
      return 'ok';
    },
    { maxRetries: 3, baseDelayMs: 20 },
  );

  const elapsed = performance.now() - start;
  assert.equal(res, 'ok');
  assert.deepEqual(attempts, [1, 2, 3]);
  // 第 1 次重试等 20ms + 第 2 次重试等 40ms = 60ms（留少量计时器误差余量）
  assert.ok(elapsed >= 45, `指数退避总耗时应 >= 45ms，实际 ${elapsed.toFixed(1)}ms`);
});

test('withRetry: shouldRetry 返回 false 时不重试立刻抛原错误', async () => {
  let count = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          count++;
          throw new Error('400 Bad Request');
        },
        {
          maxRetries: 3,
          baseDelayMs: 50,
          shouldRetry: (err) => !(err instanceof Error && err.message.includes('400')),
        },
      ),
    /400 Bad Request/,
  );
  assert.equal(count, 1);
});

test('withRetry: 超过 maxRetries 后抛出最后一次错误', async () => {
  let count = 0;
  await assert.rejects(
    () =>
      withRetry(
        async (attempt) => {
          count++;
          throw new Error(`err-${attempt}`);
        },
        { maxRetries: 2, baseDelayMs: 10 },
      ),
    /err-3/,
  );
  assert.equal(count, 3);
});

test('withRetry: AbortSignal 预先中止或等待期间中止时立刻停止重试', async () => {
  // 场景 A：调用前已经 aborted，一次都不应执行
  const preAc = new AbortController();
  preAc.abort(new Error('already-aborted'));
  let called = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          called++;
          return 'never';
        },
        { maxRetries: 3, baseDelayMs: 10, signal: preAc.signal },
      ),
    /already-aborted/,
  );
  assert.equal(called, 0);

  // 场景 B：在退避等待 5000ms 期间被外部 abort，应在 100ms 内立刻中止
  const ac = new AbortController();
  const start = performance.now();
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(() =>
    withRetry(
      async () => {
        throw new Error('transient-503');
      },
      { maxRetries: 3, baseDelayMs: 5_000, signal: ac.signal },
    ),
  );
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 500, `收到 abort 应立刻中断等待，实际耗时 ${elapsed.toFixed(1)}ms`);
});
