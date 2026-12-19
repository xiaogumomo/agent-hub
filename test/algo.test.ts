import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, isValidBrackets } from '../src/utils/algo.ts';
import type { FlatNode } from '../src/utils/algo.ts';

test('buildTree: O(n) 构建多层树，支持乱序输入（子节点在父节点前）与孤儿节点兜底为根', () => {
  assert.deepEqual(buildTree([]), []);

  const input: FlatNode[] = [
    { id: '3', parentId: '2', name: '前端组' },
    { id: '2', parentId: '1', name: '研发部' },
    { id: '4', parentId: '1', name: '产品部' },
    { id: '1', parentId: null, name: '总公司' },
    { id: '99', parentId: 'not-exist', name: '独立分支' },
  ];

  const tree = buildTree(input);
  assert.equal(tree.length, 2);
  assert.equal(tree[0]?.id, '1');
  assert.equal(tree[1]?.id, '99');
  assert.deepEqual(
    tree[0]?.children.map((c) => c.id),
    ['2', '4'],
  );
  assert.deepEqual(
    tree[0]?.children[0]?.children.map((c) => c.id),
    ['3'],
  );
  // 确认未修改原输入对象
  assert.equal('children' in input[0]!, false);
});

test('isValidBrackets: 正确校验嵌套、并列、错配、未闭合与非法字符', () => {
  assert.equal(isValidBrackets(''), true);
  assert.equal(isValidBrackets('()[]{}'), true);
  assert.equal(isValidBrackets('({[()]})'), true);
  assert.equal(isValidBrackets('(]'), false);
  assert.equal(isValidBrackets('([)]'), false);
  assert.equal(isValidBrackets('((('), false);
  assert.equal(isValidBrackets(')))'), false);
  assert.equal(isValidBrackets('(a)'), false);
});
