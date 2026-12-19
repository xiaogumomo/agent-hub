import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Redis } from 'ioredis';
import { createRedisLock } from '../src/drills/drill-03-redis-lock.ts';
import type { LockRedisClient } from '../src/drills/drill-03-redis-lock.ts';

async function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

test('drill-03 RedisLock: 非法参数抛 RangeError + 完整互斥与 Lua 防误删（单元测试）', async () => {
  const kv = new Map<string, string>();
  let capturedLua = '';

  const mockRedis: LockRedisClient = {
    async set(...args) {
      const [key, val, mode1, ttl, mode2] = args;
      assert.equal(mode1, 'PX');
      assert.equal(typeof ttl, 'number');
      assert.equal(mode2, 'NX');
      const k = String(key);
      if (kv.has(k)) return null;
      kv.set(k, String(val));
      return 'OK';
    },
    async eval(script, numkeys, ...args) {
      capturedLua = script;
      assert.equal(numkeys, 1);
      const k = String(args[0]);
      const expectedToken = String(args[1]);
      if (kv.get(k) === expectedToken) {
        kv.delete(k);
        return 1;
      }
      return 0;
    },
  };

  const lock = createRedisLock(mockRedis);

  await assert.rejects(() => lock.acquire('   ', 1000), RangeError);
  await assert.rejects(() => lock.acquire('doc:1', 0), RangeError);
  await assert.rejects(() => lock.acquire('doc:1', -10), RangeError);
  await assert.rejects(() => lock.acquire('doc:1', 1.5), RangeError);
  assert.equal(await lock.release('', 'abc'), false);
  assert.equal(await lock.release('doc:1', ''), false);

  const tokenA = await lock.acquire('doc:1', 500);
  assert.ok(typeof tokenA === 'string' && tokenA.length >= 16);

  // 互斥：未释放前 B 无法获取
  assert.equal(await lock.acquire('doc:1', 500), null);

  // 模拟 A 锁超时失效，B 成功抢到新锁
  kv.delete('lock:doc:1');
  const tokenB = await lock.acquire('doc:1', 500);
  assert.ok(tokenB && tokenB !== tokenA);

  // A 拿旧 token 来释放，必须被拦截返回 false，且 B 的锁完好无损
  assert.equal(await lock.release('doc:1', tokenA), false);
  assert.equal(kv.get('lock:doc:1'), tokenB);

  // 验证 Lua 脚本包含核心原子判断
  assert.match(capturedLua, /KEYS\[1\]/);
  assert.match(capturedLua, /ARGV\[1\]/);
  assert.match(capturedLua, /DEL/i);

  // B 拿自己的 token 正常释放
  assert.equal(await lock.release('doc:1', tokenB), true);
  assert.equal(kv.has('lock:doc:1'), false);
});

test('drill-03 RedisLock: 真 Redis 7 集成测试（真实 PX 过期 + Lua 原子防误删）', async (t) => {
  if (!(await isPortOpen(6380))) {
    t.skip('本地 Redis 7 容器（127.0.0.1:6380）未启动，跳过真集成测试');
    return;
  }

  const redis = new Redis('redis://127.0.0.1:6380');
  try {
    const lock = createRedisLock(redis);
    const key = `drill-lock-${Date.now()}`;

    // A 抢锁，真实 TTL 仅 120ms
    const tokenA = await lock.acquire(key, 120);
    assert.ok(tokenA);
    assert.equal(await lock.acquire(key, 5000), null);

    // 等 180ms 让 A 的锁真实自然过期
    await new Promise((r) => setTimeout(r, 180));

    // B 抢到新锁
    const tokenB = await lock.acquire(key, 5000);
    assert.ok(tokenB && tokenB !== tokenA);

    // A 延迟醒来尝试删锁：真 Redis 执行 Lua，绝不能误删 B 的锁！
    assert.equal(await lock.release(key, tokenA), false);
    assert.equal(await redis.get(`lock:${key}`), tokenB);

    // B 正常释放
    assert.equal(await lock.release(key, tokenB), true);
    assert.equal(await redis.get(`lock:${key}`), null);
  } finally {
    await redis.quit();
  }
});
