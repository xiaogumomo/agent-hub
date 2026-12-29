# agent-hub

> **生产级原生 AI Agent 与混合 RAG 服务平台**（Node.js 24 + TypeScript 5.9 + Fastify 5 + PostgreSQL 16 `pgvector` + Redis 7 + Docker）  
> **零黑盒框架依赖**（不依赖 LangChain / OpenAI SDK），从原生 HTTP 流式字节解码到容器化部署全链路独立实现，配套 **106 项自动化单元与真实数据库/Redis 集成测试**。

---

## 核心特性

- **原生 SSE 流式网关与全链路取消**
  - 手写抗 UTF-8 多字节汉字跨包劈断（`TextDecoder({ stream: true })`）与 TCP 粘包/半包处理的 SSE 解析器；
  - 基于 Fastify 5 `reply.hijack()` 接管响应流，结合 `reply.raw.on('close')` 与 `!reply.raw.writableEnded` 级联触发 `AbortController`，客户端断连后即时掐断上游 LLM 请求止损 Token；附带 15s 注释帧心跳防网关断流。
- **受控 ReAct Agent 引擎与并发 Tool Calling**
  - 采用 `Map` 按 `index` 分桶拼装并发交错到达的流式 `tool_calls` 碎片，严格按数字升序还原防串台；
  - 基于 Zod v4 `z.toJSONSchema` 统一生成工具 Schema 与运行期强校验，坏 JSON / 参数校验失败 / 单工具超时均走 `role: 'tool'` 回喂自纠不崩溃；
  - 内置 `maxSteps` 步数熔断、保 `system` 防孤立 `role: 'tool'` 的安全滑动窗口截断（`maxHistoryMessages`）、基于 `withTimeout` 的单工具超时熔断与耗时统计（`durationMs`）。
- **混合 RAG 检索、RRF 融合与自动化 Eval**
  - 自然断句重叠切片（`chunkText`）+ 外层 `asyncPool` 限流 + 内层 `withRetry`（区分 `429/5xx` 退避重试与 `401` 快速失败）分批向量化；
  - PostgreSQL 16 事务原子入库（`BEGIN -> DELETE -> INSERT -> COMMIT`，异常 `ROLLBACK`，`finally` 释放连接）；
  - 并行召回 `pgvector` 余弦检索与 `pg_trgm`/`ILIKE` 字符检索，通过 **RRF（`1 / (k + rank)`）** 抹平不同量纲融合，并支持 PG JSONB `@>` 部门元数据权限过滤（配 GIN 索引与后端 `defaultFilter` 强注入防越权）；
  - 内置 `Recall@K` / `MRR` 自动化评测模块，量化验证含精确错误码数据集下混合检索严格优于纯向量检索。
- **异步长任务队列、多轮记忆与 MCP 双向协议**
  - 基于 Redis 7 Stream 消费组落地 `POST /v1/documents/async`（`202 Accepted`）与状态查询，`SET NX EX` 落地 `Idempotency-Key` 幂等防重，`PEL` + `XAUTOCLAIM` 实现 Worker 崩溃超时抢回自愈；
  - 基于 PostgreSQL 实现多轮会话持久化（外键 `ON DELETE CASCADE` + 自增 `id DESC` 防同事务时间碰撞 + 安全滑动窗口防孤立 `tool`）；
  - 原生实现 **MCP（Streamable HTTP / JSON-RPC 2.0）** 服务端与客户端双向闭环（`initialize` / `tools/list` / `tools/call` + 标准错误码 `-32600/-32601/-32602` + `result.isError`），外部工具通过适配器零改造挂载进 `runAgentLoop`。
- **生产安全与容器化一键交付**
  - 通过 `fastify-plugin` 封装全局 Bearer `crypto.timingSafeEqual` 常量时间鉴权与 Redis Lua 原子滑动限流（`429` + `Retry-After`）；
  - 多阶段生产 `Dockerfile`（非 root `USER node` + `HEALTHCHECK` + exec 数组 `CMD` 保障 PID 1 接收 `SIGTERM` 优雅退出）+ Docker Compose 三件套一键拉起；
  - 内置零依赖浏览器 SSE 演示控制台（`GET /`）。

---

## 系统架构

```mermaid
flowchart LR
    Client["浏览器控制台 / HTTP 客户端"] --> Sec["Fastify 5 + Security Plugin\nBearer timingSafeEqual + Redis Lua 限流"]
    Sec --> Chat["POST /v1/chat/stream\nSSE 劫持 + 断连级联 Abort"]
    Sec --> Agent["POST /v1/agent/run\nReAct Loop + 安全滑动窗口 + 超时熔断"]
    Sec --> Docs["POST /v1/documents/async\n202 + SET NX EX 幂等入队"]
    Sec --> McpS["POST /mcp\nJSON-RPC 2.0 MCP Server"]

    Agent --> LLM["DeepSeek / OpenAI 兼容 API\nSSE 拆包 + Map 按 index 分桶"]
    Agent --> Tools["ToolRegistry (Zod v4)\n本地工具 / search_knowledge / MCP Client"]
    Tools --> PG["PostgreSQL 16 + pgvector + pg_trgm\n向量/全文双路检索 & 多轮会话"]
    Docs --> Redis["Redis 7 Stream\n消费组 / PEL / XAUTOCLAIM 自愈"]
    Redis --> Worker["异步入库 Worker\nchunkText -> embedTexts -> PG 事务"]
    Worker --> PG
```

---

## 核心接口一览

- `GET /`：可视化 SSE 流式演示控制台（免鉴权）
- `GET /health`：服务健康检查（附 `x-request-id`，免鉴权）
- `POST /v1/chat/stream`：原生 SSE 流式对话网关
- `POST /v1/agent/run`：多事件 SSE 受控 ReAct Agent 网关（`tool_call` / `tool_result` / `delta` / `done` / `error`）
- `POST /v1/documents/async`：异步长文档入库（支持 `Idempotency-Key`，返回 `202` + `jobId`）
- `GET /v1/jobs/:jobId`：查询异步入库任务实时状态
- `POST /mcp`：MCP Streamable HTTP（JSON-RPC 2.0）工具发现与调用端点

---

## 快速启动

### 方式一：Docker Compose 一键启动（PG `pgvector` + Redis 7 + App）

```bash
cp .env.example .env
# 在 .env 中填入你的 DEEPSEEK_API_KEY
docker compose up -d --build
```

启动后访问 `http://127.0.0.1:3000/` 即可体验浏览器 SSE 演示台，访问 `http://127.0.0.1:3000/health` 检查健康状态。

### 方式二：本地开发与全量测试（需 Node.js >= 24）

```bash
pnpm install
pnpm run typecheck
pnpm test
```

> 说明：默认单元测试不依赖外部服务直接全绿；若已通过 `docker compose up -d pg redis` 拉起本地 PG 与 Redis 容器，`pnpm test` 会自动额外执行全部真实数据库（`pgvector` / 会话持久化）与真实 Redis 7（Stream 消费组 / Lua 限流 / 分布式锁）集成测试。

---

## 项目目录结构

```text
src/
├── config.ts                 # Zod Fail-Fast 环境变量校验
├── server.ts / index.ts      # Fastify 5 实例组装与 SIGTERM/SIGINT 优雅退出
├── plugins/security.ts       # Bearer timingSafeEqual 鉴权 + Redis Lua 原子限流
├── llm/                      # 原生 SSE 拆包器 + DeepSeek 流式客户端（并发 tool_calls 拼装）
├── agent/                    # ToolRegistry（Zod JSON Schema + 自纠）+ ReAct Agent Loop
├── rag/                      # 切片 / 并发重试向量化 / PG pgvector 存储 / RRF 融合 / 总装服务
├── queue/ingest-queue.ts     # Redis Stream 消费组 + 幂等防重 + PEL/XAUTOCLAIM 自愈
├── session/session-store.ts  # PostgreSQL 多轮会话持久化与安全滑动窗口
├── mcp/                      # MCP JSON-RPC 2.0 服务端与动态发现客户端
├── eval/rag-eval.ts          # Recall@K 与 MRR 检索自动化评测
├── routes/                   # chat / agent / documents / demo 路由插件
└── utils/                    # asyncPool / withRetry / LRU / debounce / throttle / withTimeout / algo
```
