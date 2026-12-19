import test from 'node:test';
import assert from 'node:assert/strict';
import { deepClone } from '../src/drills/drill-02-deep-clone.ts';

test('drill-02 deepClone: 原始值、null、函数与嵌套普通对象/数组深拷贝互不污染', () => {
  assert.equal(deepClone(42), 42);
  assert.equal(deepClone('hi'), 'hi');
  assert.equal(deepClone(null), null);
  assert.equal(deepClone(undefined), undefined);

  const fn = (x: number) => x + 1;
  assert.equal(deepClone(fn), fn);

  const src = {
    name: 'agent-hub',
    nested: { count: 1, items: [1, { ok: true }] },
  };
  const copy = deepClone(src);

  assert.deepEqual(copy, src);
  assert.notEqual(copy, src);
  assert.notEqual(copy.nested, src.nested);
  assert.notEqual(copy.nested.items, src.nested.items);

  copy.nested.count = 99;
  (copy.nested.items[1] as { ok: boolean }).ok = false;
  assert.equal(src.nested.count, 1);
  assert.equal((src.nested.items[1] as { ok: boolean }).ok, true);
});

test('drill-02 deepClone: 正确克隆 Date、RegExp、Map、Set 特殊内建对象', () => {
  const src = {
    at: new Date('2026-12-17T08:00:00.000Z'),
    pattern: /agent-\d+/gi,
    map: new Map<string, { score: number }>([['a', { score: 10 }]]),
    set: new Set<{ id: number }>([{ id: 1 }]),
  };

  const copy = deepClone(src);

  assert.ok(copy.at instanceof Date);
  assert.notEqual(copy.at, src.at);
  assert.equal(copy.at.getTime(), src.at.getTime());

  assert.ok(copy.pattern instanceof RegExp);
  assert.notEqual(copy.pattern, src.pattern);
  assert.equal(copy.pattern.source, src.pattern.source);
  assert.equal(copy.pattern.flags, src.pattern.flags);

  assert.ok(copy.map instanceof Map);
  assert.notEqual(copy.map, src.map);
  assert.notEqual(copy.map.get('a'), src.map.get('a'));
  assert.deepEqual(copy.map.get('a'), { score: 10 });

  assert.ok(copy.set instanceof Set);
  assert.notEqual(copy.set, src.set);
  const [srcItem] = [...src.set];
  const [copyItem] = [...copy.set];
  assert.notEqual(copyItem, srcItem);
  assert.deepEqual(copyItem, { id: 1 });
});

test('drill-02 deepClone: WeakMap 完美处理对象与数组循环引用且不爆栈', () => {
  interface LoopNode {
    name: string;
    self?: LoopNode;
    list: unknown[];
  }
  const node: LoopNode = { name: 'root', list: [] };
  node.self = node;
  node.list.push(node, node.list);

  const copy = deepClone(node);

  assert.notEqual(copy, node);
  assert.equal(copy.name, 'root');
  assert.equal(copy.self, copy);
  assert.equal(copy.list[0], copy);
  assert.equal(copy.list[1], copy.list);
  assert.notEqual(copy.list, node.list);
});
