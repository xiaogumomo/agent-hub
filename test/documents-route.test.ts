import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { createIngestQueue } from '../src/queue/ingest-queue.ts';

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

test('POST /v1/documents/async & GET /v1/jobs/:jobId: 400校验 + 202幂等防重 + Worker消费状态流转 + 404未找到', async (t) => {
  const redis = await connectTestRedis();
  if (!redis) {
    t.skip('本地 Redis 7 容器（127.0.0.1:6380）尚未就绪，跳过异步入库路由集成测试');
    return;
  }

  const suffix = randomUUID().slice(0, 8);
  const streamKey = `test:route:stream:${suffix}`;
  const groupName = `test-route-group-${suffix}`;
  const keyPrefix = `test:route:${suffix}`;

  const queue = createIngestQueue(redis, { streamKey, groupName, keyPrefix, jobTtlSec: 60, idempTtlSec: 60 });
  await queue.ensureGroup();

  const app = buildServer(
    loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }),
    { ingestQueue: queue },
  );

  t.after(async () => {
    await app.close();
    const keys = await redis.keys(`${keyPrefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.del(streamKey);
    await redis.quit();
  });

  // 1) 非法请求体返回 400
  const badRes = await app.inject({
    method: 'POST',
    url: '/v1/documents/async',
    payload: { docId: '', content: '' },
  });
  assert.equal(badRes.statusCode, 400);

  // 2) 带 Idempotency-Key 连续发两次，均返回 202 且同一 jobId
  const firstRes = await app.inject({
    method: 'POST',
    url: '/v1/documents/async',
    headers: { 'idempotency-key': `key-${suffix}` },
    payload: { docId: 'hr-2026', content: '杭州出差住宿限额480元', metadata: { source: 'hr.md' } },
  });
  assert.equal(firstRes.statusCode, 202);
  const firstBody = firstRes.json<{ jobId: string; status: string; deduplicated: boolean }>();
  assert.equal(firstBody.status, 'queued');
  assert.equal(firstBody.deduplicated, false);

  const dupRes = await app.inject({
    method: 'POST',
    url: '/v1/documents/async',
    headers: { 'idempotency-key': `key-${suffix}` },
    payload: { docId: 'hr-2026', content: '杭州出差住宿限额480元', metadata: { source: 'hr.md' } },
  });
  assert.equal(dupRes.statusCode, 202);
  const dupBody = dupRes.json<{ jobId: string; status: string; deduplicated: boolean }>();
  assert.equal(dupBody.jobId, firstBody.jobId);
  assert.equal(dupBody.deduplicated, true);

  // 3) 消费前 GET /v1/jobs/:jobId 返回 queued
  const jobBefore = await app.inject({ method: 'GET', url: `/v1/jobs/${firstBody.jobId}` });
  assert.equal(jobBefore.statusCode, 200);
  assert.equal(jobBefore.json<{ status: string }>().status, 'queued');

  // 4) 后台 Worker 消费完成后再查 -> completed + chunkCount
  await queue.processOnce('route-worker', async () => ({ chunkCount: 4 }), { blockMs: 50, count: 5 });
  const jobAfter = await app.inject({ method: 'GET', url: `/v1/jobs/${firstBody.jobId}` });
  assert.equal(jobAfter.statusCode, 200);
  const afterBody = jobAfter.json<{ status: string; chunkCount: number }>();
  assert.equal(afterBody.status, 'completed');
  assert.equal(afterBody.chunkCount, 4);

  // 5) 不存在的 jobId 返回 404
  const notFound = await app.inject({ method: 'GET', url: '/v1/jobs/does-not-exist' });
  assert.equal(notFound.statusCode, 404);
});
