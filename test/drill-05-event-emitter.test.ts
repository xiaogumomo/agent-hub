import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventEmitter } from '../src/drills/drill-05-event-emitter.ts';

test('drill-05 EventEmitter: 基础 on / emit 多参数透传与 listenerCount / 返回值', () => {
  const emitter = createEventEmitter();

  assert.equal(emitter.emit('missing', 1), false);
  assert.equal(emitter.listenerCount('data'), 0);

  const received: unknown[][] = [];
  const fn1 = (...args: unknown[]) => received.push(['fn1', ...args]);
  const fn2 = (...args: unknown[]) => received.push(['fn2', ...args]);

  emitter.on('data', fn1);
  emitter.on('data', fn2);
  assert.equal(emitter.listenerCount('data'), 2);

  assert.equal(emitter.emit('data', 'hello', 42), true);
  assert.deepEqual(received, [
    ['fn1', 'hello', 42],
    ['fn2', 'hello', 42],
  ]);

  emitter.off('data', fn1);
  assert.equal(emitter.listenerCount('data'), 1);
  emitter.off('data', fn2);
  assert.equal(emitter.listenerCount('data'), 0);
  assert.equal(emitter.emit('data', 'after-off'), false);
});

test('drill-05 EventEmitter: once 只触发 1 次、防内部重入死循环、且支持触发前 off 取消', () => {
  const emitter = createEventEmitter();
  let count = 0;

  // 在 once 回调内再次触发同名事件，若未先解绑再执行会导致无限递归爆栈！
  emitter.once('ping', () => {
    count += 1;
    emitter.emit('ping');
  });

  assert.equal(emitter.emit('ping'), true);
  assert.equal(count, 1);
  assert.equal(emitter.listenerCount('ping'), 0);
  assert.equal(emitter.emit('ping'), false);

  // 未触发前通过原始函数引用 off 取消 once
  let cancelledCalled = false;
  const toCancel = () => {
    cancelledCalled = true;
  };
  emitter.once('cancel-me', toCancel);
  assert.equal(emitter.listenerCount('cancel-me'), 1);
  emitter.off('cancel-me', toCancel);
  assert.equal(emitter.listenerCount('cancel-me'), 0);
  assert.equal(emitter.emit('cancel-me'), false);
  assert.equal(cancelledCalled, false);
});

test('drill-05 EventEmitter: emit 执行期间某个监听器内部调用 off，不影响本轮已注册快照', () => {
  const emitter = createEventEmitter();
  const order: string[] = [];

  const fn2 = () => order.push('fn2');
  const fn1 = () => {
    order.push('fn1');
    emitter.off('tick', fn1);
    emitter.off('tick', fn2);
  };

  emitter.on('tick', fn1);
  emitter.on('tick', fn2);

  // 第 1 次 emit 拿到快照 [fn1, fn2]，两者都应在本轮触发
  emitter.emit('tick');
  assert.deepEqual(order, ['fn1', 'fn2']);
  assert.equal(emitter.listenerCount('tick'), 0);

  // 第 2 次 emit 两个都已卸载，不再触发
  emitter.emit('tick');
  assert.deepEqual(order, ['fn1', 'fn2']);
});
