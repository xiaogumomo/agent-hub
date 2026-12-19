# 工单 06（下）- 文件 2/2：生产级多阶段构建 Dockerfile（Node 24 Alpine 原生直跑 TypeScript）
#
# 请你自己编写完整 Dockerfile（对照模块 7《Linux-Fastify5-Docker-完整速查手册》）：
#
# 1. Stage 1（名称 deps）：
#    - 基于本机已缓存的镜像：FROM node:24-alpine AS deps
#    - WORKDIR /app
#    - 启用 pnpm：RUN corepack enable && corepack prepare pnpm@10 --activate
#      （说明：Node 官方镜像内置 corepack 工具，enable 后即可直接使用 pnpm；若本机网络慢也可改用 npm install -g pnpm）
#    - 利用构建缓存层：先只拷贝 package.json 和 pnpm-lock.yaml（COPY package.json pnpm-lock.yaml ./）
#    - 只装生产依赖：RUN pnpm install --prod --frozen-lockfile
#
# 2. Stage 2（名称 runner）：
#    - FROM node:24-alpine AS runner
#    - WORKDIR /app
#    - ENV NODE_ENV=production
#    - 从 deps 阶段只拷贝生产 node_modules（带上 --chown=node:node）：
#      COPY --from=deps --chown=node:node /app/node_modules ./node_modules
#    - 拷贝运行时必需的 package.json 和 src 目录（同样带上 --chown=node:node）：
#      COPY --chown=node:node package.json ./
#      COPY --chown=node:node src ./src
#    - 切换非 root 用户：USER node
#    - 声明端口：EXPOSE 3000
#    - 容器内健康检查（每 10s 用 Node 原生 fetch 探活 /health）：
#      HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
#        CMD node -e "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
#    - 启动命令（⚠️ 必须用 exec 数组形式，绝不能用 shell 字符串形式！）：
#      CMD ["node", "src/index.ts"]
#
# 3. 别忘了同步在 docker-compose.yml 里加上 app 服务：
#    - build: .
#    - image: agent-hub-app:latest
#    - container_name: agent-hub-app
#    - depends_on: postgres (condition: service_healthy) 与 redis (condition: service_healthy)
#    - ports: ["127.0.0.1:3000:3000"]
#    - environment: HOST=0.0.0.0、PORT=3000、LOG_LEVEL=info、PRETTY_PRINT=false、
#                   DATABASE_URL=postgres://postgres:postgres@postgres:5432/agent_hub、
#                   REDIS_URL=redis://redis:6379
#      （注意：容器间通过 Compose 服务名 postgres:5432 / redis:6379 通信，绝不是 127.0.0.1！）

# TODO: 先用 3 句大白话回答导师的 3 个 Docker 面试必问为什么，然后直接开写！


#划定为deps阶段
FROM node:24-alpine AS deps 
#docker 版 cd 
WORKDIR /app 
#corepack 包管理器 enable（启用）  --activate并启动

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund 

FROM node:24-alpine AS runner 
WORKDIR /app 
#设置环境变量设置一个环境标签，告诉NODE现在是正式部署，但NODE不会自动改变逻辑，靠人为代码改变逻辑
ENV  NODE_ENV=production 
#--chown 指定复制文件的所有者：所有组
COPY --from=deps --chown=node:node /app/node_modules ./node_modules 
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src 
USER node 
EXPOSE 3000

#HEALTHCHECK 捕获退出码看健不健康 --start-period 开始5s不检查 --retries 3次不健康判定为不健康
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
   CMD node -e  "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node" , "src/index.ts"] 



 