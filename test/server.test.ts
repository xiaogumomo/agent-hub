import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

function makeTestConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    LOG_LEVEL: 'silent',
    PRETTY_PRINT: 'false',
    ...overrides,
  });
}

test('GET /health 返回 200 及服务状态，并自动附带 x-request-id 响应头', async (t) => {
  const app = buildServer(makeTestConfig());
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.ok(res.headers['x-request-id'], '响应头必须回写 x-request-id');

  const body = res.json<{ ok: boolean; service: string; uptimeSec: number }>();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'agent-hub');
  assert.equal(typeof body.uptimeSec, 'number');
  assert.ok(body.uptimeSec >= 0);
});

test('TRUST_PROXY 控制是否信任并透传外部传入的 x-request-id', async (t) => {
  // TRUST_PROXY = false：必须忽略外部伪造的 x-request-id
  const appUntrusted = buildServer(makeTestConfig({ TRUST_PROXY: 'false' }));
  t.after(async () => {
    await appUntrusted.close();
  });
  const r1 = await appUntrusted.inject({
    method: 'GET',
    url: '/health',
    headers: { 'x-request-id': 'spoofed-id-123' },
  });
  assert.notEqual(r1.headers['x-request-id'], 'spoofed-id-123');

  // TRUST_PROXY = true：信任网关透传的 x-request-id
  const appTrusted = buildServer(makeTestConfig({ TRUST_PROXY: 'true' }));
  t.after(async () => {
    await appTrusted.close();
  });
  const r2 = await appTrusted.inject({
    method: 'GET',
    url: '/health',
    headers: { 'x-request-id': 'gw-trace-999' },
  });
  assert.equal(r2.headers['x-request-id'], 'gw-trace-999');
});

test('setErrorHandler: 4xx 透传明确客户端错误，5xx 严格隐藏内部敏感细节', async (t) => {
  const app = buildServer(makeTestConfig());
  t.after(async () => {
    await app.close();
  });

  // 注册两条测试专用故障路由
  app.get('/test-400', async () => {
    const err = new Error('参数 title 不能为空') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  });

  app.get('/test-500', async () => {
    throw new Error('PG_SECRET_PASSWORD_LEAK_XYZ');
  });

  // 4xx 应原样返回客户端可读错误 + requestId
  const r400 = await app.inject({ method: 'GET', url: '/test-400' });
  assert.equal(r400.statusCode, 400);
  const b400 = r400.json<{ error: string; requestId: string }>();
  assert.equal(b400.error, '参数 title 不能为空');
  assert.ok(b400.requestId);

  // 5xx 绝不能泄露底层敏感错误文案
  const r500 = await app.inject({ method: 'GET', url: '/test-500' });
  assert.equal(r500.statusCode, 500);
  const b500 = r500.json<{ error: string; requestId: string }>();
  assert.equal(b500.error, 'Internal Server Error');
  assert.equal(JSON.stringify(b500).includes('PG_SECRET_PASSWORD_LEAK_XYZ'), false);
  assert.ok(b500.requestId);
});

test('app.config 已被 decorate 挂载且类型为强类型 AppConfig', async (t) => {
  const cfg = makeTestConfig({ PORT: '4321' });
  const app = buildServer(cfg);
  t.after(async () => {
    await app.close();
  });
  assert.equal(app.config.PORT, 4321);
});
