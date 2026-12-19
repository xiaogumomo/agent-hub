import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { createIngestQueue } from '../src/queue/ingest-queue.ts';
import type { IngestJobPayload } from '../src/queue/ingest-queue.ts';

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

test('Redis Stream 异步队列: 幂等防重 + 正常消费ACK + 失败标记failed + 崩溃PEL超时XAUTOCLAIM自愈', async (t) => {
  const redis = await connectTestRedis();
  if (!redis) {
    t.skip('本地 Redis 7 容器（127.0.0.1:6380）尚未就绪，请先启动 Docker Desktop 并 docker compose up -d redis');
    return;
  }

  const suffix = randomUUID().slice(0, 8);
  const streamKey = `test:rag:stream:${suffix}`;
  const groupName = `test-group-${suffix}`;
  const keyPrefix = `test:rag:${suffix}`;

  t.after(async () => {
    const keys = await redis.keys(`${keyPrefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.del(streamKey);
    await redis.quit();
  });

  const queue = createIngestQueue(redis, { streamKey, groupName, keyPrefix, jobTtlSec: 60, idempTtlSec: 60 });

  // 1) ensureGroup 必须幂等（重复调用遇 BUSYGROUP 不报错）
  await queue.ensureGroup();
  await queue.ensureGroup();

  // 2) 非法 payload 校验
  await assert.rejects(() => queue.enqueue({ docId: '  ', content: 'hello' }), RangeError);
  await assert.rejects(() => queue.enqueue({ docId: 'd1', content: '   ' }), RangeError);

  // 3) Idempotency-Key 幂等防重：同 key 连点两次返回同一 jobId 且只入队 1 条
  const payload1: IngestJobPayload = { docId: 'doc-1', content: '测试文档内容', metadata: { source: 'a.md' } };
  const first = await queue.enqueue(payload1, 'idemp-same-001');
  const second = await queue.enqueue(payload1, 'idemp-same-001');

  assert.equal(first.deduplicated, false);
  assert.equal(first.status, 'queued');
  assert.equal(second.deduplicated, true);
  assert.equal(second.jobId, first.jobId);
  assert.equal(await redis.xlen(streamKey), 1, '重复请求绝不能再次 XADD 写入队列');

  // 4) processOnce 正常消费并更新为 completed + XACK（PEL 清空）
  const processedDocs: string[] = [];
  const count1 = await queue.processOnce(
    'worker-1',
    async (p) => {
      processedDocs.push(p.docId);
      return { chunkCount: 7 };
    },
    { blockMs: 50, count: 5 },
  );
  assert.equal(count1, 1);
  assert.deepEqual(processedDocs, ['doc-1']);

  const job1 = await queue.getJob(first.jobId);
  assert.equal(job1?.status, 'completed');
  assert.equal(job1?.chunkCount, 7);

  const pendingAfterAck = (await redis.xpending(streamKey, groupName)) as unknown[];
  assert.equal(Number(pendingAfterAck[0]), 0, '消费完成后必须 XACK 清空 PEL');

  // 5) 处理函数报错时状态标记 failed 并 XACK（防止毒丸任务死循环）
  const badEnqueue = await queue.enqueue({ docId: 'doc-bad', content: '会触发报错的文档' });
  const countBad = await queue.processOnce(
    'worker-1',
    async () => {
      throw new Error('EMBED_PROVIDER_DOWN');
    },
    { blockMs: 50, count: 5 },
  );
  assert.equal(countBad, 1);
  const badJob = await queue.getJob(badEnqueue.jobId);
  assert.equal(badJob?.status, 'failed');
  assert.match(badJob?.error ?? '', /EMBED_PROVIDER_DOWN/);

  // 6) 崩溃自愈测试：模拟 worker-dead 领走消息后崩溃（不 XACK），由 worker-healthy 用 XAUTOCLAIM 抢回重做！
  const staleEnqueue = await queue.enqueue({ docId: 'doc-stale', content: '崩溃恢复测试文档' });
  // 直接用底层 XREADGROUP 模拟 worker-dead 刚领走消息就进程崩溃（既没改状态也没 XACK）
  await redis.xreadgroup('GROUP', groupName, 'worker-dead', 'COUNT', 1, 'STREAMS', streamKey, '>');

  const pendingBeforeClaim = (await redis.xpending(streamKey, groupName)) as unknown[];
  assert.equal(Number(pendingBeforeClaim[0]), 1, 'worker-dead 崩溃后 PEL 里应有 1 条未确认僵尸消息');

  await delay(80);
  const reclaimed = await queue.reclaimStale('worker-healthy', 40, async (p) => {
    assert.equal(p.docId, 'doc-stale');
    return { chunkCount: 3 };
  });
  assert.equal(reclaimed, 1, 'worker-healthy 应通过 XAUTOCLAIM 抢回并完成该僵尸任务');

  const staleJob = await queue.getJob(staleEnqueue.jobId);
  assert.equal(staleJob?.status, 'completed');
  assert.equal(staleJob?.chunkCount, 3);

  const pendingAfterClaim = (await redis.xpending(streamKey, groupName)) as unknown[];
  assert.equal(Number(pendingAfterClaim[0]), 0, '抢回处理完毕后必须 XACK 清空 PEL');
});
