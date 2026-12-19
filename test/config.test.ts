import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';

test('loadConfig: 空环境变量应返回安全的生产默认值', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.PORT, 3000);
  assert.equal(cfg.HOST, '0.0.0.0');
  assert.equal(cfg.LOG_LEVEL, 'info');
  assert.equal(cfg.PRETTY_PRINT, false, '生产安全红线：PRETTY_PRINT 默认必须为 false');
  assert.equal(cfg.TRUST_PROXY, false);
  assert.equal(cfg.LLM_BASE_URL, 'https://api.deepseek.com');
  assert.equal(cfg.LLM_MODEL, 'deepseek-chat');
});

test('loadConfig: 布尔字符串 "false" 绝不能被误转为 true', () => {
  const cfg = loadConfig({
    PORT: '8080',
    PRETTY_PRINT: 'false',
    TRUST_PROXY: 'true',
    LOG_LEVEL: 'debug',
  });
  assert.equal(cfg.PORT, 8080);
  assert.equal(cfg.PRETTY_PRINT, false);
  assert.equal(cfg.TRUST_PROXY, true);
  assert.equal(cfg.LOG_LEVEL, 'debug');
});

test('loadConfig: 非法 PORT 或非法 LOG_LEVEL 必须 Fail-Fast 抛错', () => {
  assert.throws(() => loadConfig({ PORT: 'not-a-number' }));
  assert.throws(() => loadConfig({ PORT: '70000' }));
  assert.throws(() => loadConfig({ LOG_LEVEL: 'verbose' }));
  assert.throws(() => loadConfig({ PRETTY_PRINT: 'yes' }));
});
