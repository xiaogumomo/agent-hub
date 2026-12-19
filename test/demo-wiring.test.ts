import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

test('GET /: 返回可视化 HTML 演示台且在开启鉴权时免鉴权放行', async (t) => {
  const app = buildServer(
    loadConfig({ LOG_LEVEL: 'silent', PRETTY_PRINT: 'false' }),
    { security: { apiKey: 'demo-secret' } },
  );
  t.after(async () => {
    await app.close();
  });

  const res = await app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/html/);
  assert.match(res.body, /Agent Hub/);
});

test('loadConfig: 新增可选生产环境变量带安全默认值', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.API_AUTH_KEY, '');
  assert.equal(cfg.DATABASE_URL, '');
  assert.equal(cfg.REDIS_URL, '');
  assert.equal(cfg.RATE_LIMIT_MAX, 60);
});
