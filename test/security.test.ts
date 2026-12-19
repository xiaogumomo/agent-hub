import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

async function connectTestRedis() {
  const redisUrl = process.env['REDIS_URL'] ?? 'redis://127.0.0.1:6380';
  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 1500,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  try {
    await redis.connect();
    await redis.ping();
    return redis;
  } catch {
    redis.disconnect();
    return null;
  }
}

test('securityPlugin: Bearer timingSafeEqual 鉴权保护业务路由且放行 /health', async (t) => {
  const app = buildServer(
    loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }),
    { security: { apiKey: 'secret-token-2026' } },
  );
  t.after(async () => {
    await app.close();
  });

  // 1) /health 永远免鉴权
  const health = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);

  // 2) 未带 Authorization 头调用 /mcp -> 401
  const noAuth = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(noAuth.statusCode, 401);
  assert.equal(noAuth.json<{ error: string }>().error, 'Unauthorized');

  // 3) 错误密钥（长度不同 & 长度相同但字符不同）-> 均返 401 不崩溃
  const shortKey = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { authorization: 'Bearer bad' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(shortKey.statusCode, 401);

  const sameLenBadKey = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { authorization: 'Bearer secret-token-2025' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(sameLenBadKey.statusCode, 401);

  // 4) 正确 Bearer 密钥 -> 正常 200 通过
  const okRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { authorization: 'Bearer secret-token-2026' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(okRes.statusCode, 200);
});

test('securityPlugin: Redis Lua 原子限流（429 + Retry-After + 窗口过期恢复）', async (t) => {
  const redis = await connectTestRedis();
  if (!redis) {
    t.skip('本地 Redis 7 容器（127.0.0.1:6380）尚未就绪，跳过 Redis 限流集成测试');
    return;
  }

  const keyPrefix = `test:rl:${randomUUID().slice(0, 8)}`;
  const app = buildServer(
    loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }),
    {
      security: {
        apiKey: 'rl-secret',
        redis,
        maxRequests: 2,
        windowMs: 300,
        keyPrefix,
      },
    },
  );

  t.after(async () => {
    await app.close();
    const keys = await redis.keys(`${keyPrefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  const headers = { authorization: 'Bearer rl-secret' };
  const payload = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

  // 第 1 次：放行，剩余 1
  const r1 = await app.inject({ method: 'POST', url: '/mcp', headers, payload });
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.headers['x-ratelimit-limit'], '2');
  assert.equal(r1.headers['x-ratelimit-remaining'], '1');

  // 第 2 次：放行，剩余 0
  const r2 = await app.inject({ method: 'POST', url: '/mcp', headers, payload });
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.headers['x-ratelimit-remaining'], '0');

  // 第 3 次：超限直接 429 并附带 Retry-After
  const r3 = await app.inject({ method: 'POST', url: '/mcp', headers, payload });
  assert.equal(r3.statusCode, 429);
  assert.equal(r3.headers['x-ratelimit-remaining'], '0');
  assert.ok(Number(r3.headers['retry-after']) >= 1);

  // /health 即使在限流触发后也必须继续放行 200
  const health = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);

  // 等待 350ms 窗口过期后，恢复正常 200 放行
  await delay(350);
  const r4 = await app.inject({ method: 'POST', url: '/mcp', headers, payload });
  assert.equal(r4.statusCode, 200);
});
