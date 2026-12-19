import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLruCache } from '../src/utils/lru-cache.ts';

test('createLruCache: 非法 capacity 必须抛出 RangeError', () => {
  assert.throws(() => createLruCache(0), RangeError);
  assert.throws(() => createLruCache(-2), RangeError);
  assert.throws(() => createLruCache(1.5), RangeError);
});

test('createLruCache: 基础读写、容量满时淘汰最久未用项，get 命中必须刷新活跃顺序', () => {
  const cache = createLruCache<string, number>(2);
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.size(), 2);

  // 访问 a 后，b 变成最久未使用
  assert.equal(cache.get('a'), 1);

  // 写入 c 应淘汰 b，保留 a 和 c
  cache.set('c', 3);
  assert.equal(cache.size(), 2);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
});

test('createLruCache: 更新已存在 key 的值时不淘汰其他项，且刷新该 key 到最新位置', () => {
  const cache = createLruCache<string, string>(2);
  cache.set('k1', 'v1');
  cache.set('k2', 'v2');

  // 更新 k1，不应触发淘汰，且 k2 变为最久未使用
  cache.set('k1', 'v1-new');
  assert.equal(cache.size(), 2);
  assert.equal(cache.get('k1'), 'v1-new');

  // 写入 k3，应淘汰 k2 而不是 k1
  cache.set('k3', 'v3');
  assert.equal(cache.has('k2'), false);
  assert.equal(cache.get('k1'), 'v1-new');
  assert.equal(cache.get('k3'), 'v3');
});

test('createLruCache: 正确处理值为 0 / false / "" 等 falsy 缓存值', () => {
  const cache = createLruCache<string, number | boolean | string>(3);
  cache.set('zero', 0);
  cache.set('empty', '');
  cache.set('no', false);

  assert.equal(cache.get('zero'), 0);
  assert.equal(cache.get('empty'), '');
  assert.equal(cache.get('no'), false);
});
