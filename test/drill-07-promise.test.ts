import test from 'node:test';
import assert from 'node:assert/strict';
import { myPromiseAll, myPromiseAllSettled } from '../src/drills/drill-07-promise.ts';

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function delayReject(ms: number, reason: Error): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(reason), ms));
}

test('drill-07 myPromiseAll: 空输入立刻 resolve []，支持混入原始值与 Set 且按输入顺序保序', async () => {
  assert.deepEqual(await myPromiseAll([]), []);

  // 故意让第 0 项最慢、第 2 项最快，且混入同步原始值，验证保序与计数器（防 results.length 稀疏数组坑）
  const out = await myPromiseAll<string>([
    delay(40, 'first-slow'),
    'second-sync',
    delay(5, 'third-fast'),
  ]);
  assert.deepEqual(out, ['first-slow', 'second-sync', 'third-fast']);

  // 验证支持 Set 等非数组 Iterable
  const fromSet = await myPromiseAll(new Set([delay(10, 1), 2]));
  assert.deepEqual(fromSet, [1, 2]);
});

test('drill-07 myPromiseAll: 任意一项失败立刻 reject 第一个错误（Fail-Fast）', async () => {
  const err1 = new Error('FIRST_BOOM');
  const err2 = new Error('SECOND_BOOM');

  await assert.rejects(
    () => myPromiseAll([delay(60, 'ok'), delayReject(10, err1), delayReject(30, err2)]),
    (err: unknown) => err === err1,
  );
});

test('drill-07 myPromiseAllSettled: 空输入返回 []，成败全部按输入顺序收集且永不 reject', async () => {
  assert.deepEqual(await myPromiseAllSettled([]), []);

  const boom = new Error('BAD');
  const out = await myPromiseAllSettled<number>([
    delay(35, 100),
    delayReject(10, boom),
    300,
  ]);

  assert.deepEqual(out, [
    { status: 'fulfilled', value: 100 },
    { status: 'rejected', reason: boom },
    { status: 'fulfilled', value: 300 },
  ]);
});
