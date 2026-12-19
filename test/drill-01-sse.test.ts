import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSseStream } from '../src/drills/drill-01-sse.ts';

async function* toAsyncStream(chunks: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

test('drill-01 SSE: 抗 UTF-8 多字节汉字被劈断 + 粘包/半包 + \\r\\n 换行归一化', async () => {
  const full = new TextEncoder().encode(
    'data: {"text":"你好世界"}\r\n\r\n: ping\r\n\r\ndata: {"text":"第二条"}\n\n',
  );
  // 故意按极小 3 字节切块，强制把 UTF-8 中文和 \r\n\r\n 全部劈碎
  const tinyChunks: Uint8Array[] = [];
  for (let i = 0; i < full.length; i += 3) {
    tinyChunks.push(full.subarray(i, i + 3));
  }

  const out: string[] = [];
  for await (const payload of parseSseStream(toAsyncStream(tinyChunks))) {
    out.push(payload);
  }

  assert.deepEqual(out, ['{"text":"你好世界"}', '{"text":"第二条"}']);
});

test('drill-01 SSE: 支持同一事件多行 data 拼接、末尾无 \\n\\n 兜底、遇到 [DONE] 立即终止', async () => {
  const enc = new TextEncoder();
  const chunks = [
    enc.encode('event: message\ndata: 第一行\ndata: 第二行\n\n'),
    enc.encode('data: [DONE]\n\ndata: 这条绝不能被吐出来'),
  ];

  const out: string[] = [];
  for await (const payload of parseSseStream(toAsyncStream(chunks))) {
    out.push(payload);
  }
  assert.deepEqual(out, ['第一行\n第二行']);

  // 单独验证末尾没有 \n\n 的最后一条 data 也能正常吐出
  const tailOut: string[] = [];
  for await (const payload of parseSseStream(
    toAsyncStream([enc.encode('data: 末尾无双换行')]),
  )) {
    tailOut.push(payload);
  }
  assert.deepEqual(tailOut, ['末尾无双换行']);
});
