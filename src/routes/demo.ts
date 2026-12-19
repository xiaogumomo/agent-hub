/**
 * 工单 07（下）- 文件 1/2：极简演示台托管路由（GET / 返回 public/demo.html）
 *
 * 【在系统中的作用】
 *   面试共享屏幕演示时，直接打开 http://127.0.0.1:3000/ 即可可视化体验 SSE 打字机、
 *   工具调用卡片、前端中断级联取消、以及 HTTP 202 异步文档入库！
 *   （前端 HTML 页面 public/demo.html 已替你写好，你只需要写约 20 行的 Fastify 路由插件！）
 *
 * 【统一锁定的导出契约（严禁使用 any，不包 fp）】
 * - 导出路由插件：export const demoRoutes: FastifyPluginAsync
 * - 在插件内注册 GET / ：
 *   - 使用 node:fs/promises 的 readFile 读取项目根目录下的 public/demo.html
 *     （推荐用 new URL('../../public/demo.html', import.meta.url) 精准定位，绝不受当前启动目录 cwd 影响！）
 *     （说明：import.meta.url 是当前 ESM 模块文件的绝对 file:// URL；new URL('相对路径', import.meta.url) 可可靠解析出同仓库其他文件的路径）
 *   - 设置响应头 reply.type('text/html; charset=utf-8') 并返回 HTML 字符串。
 *
 * 【别忘了同步微调 2 处】
 * 1. src/server.ts：注册 app.register(demoRoutes)（同时在 securityPlugin 默认白名单里把 '/' 也加上，确保打开演示页免鉴权！）；
 * 2. src/config.ts：补齐 4 个可选生产环境变量（均带安全默认值，保持兼容全部旧测试！）：
 *    - API_AUTH_KEY: z.string().default('')（非空时启用 Bearer 鉴权）
 *    - DATABASE_URL: z.string().default('')（非空时连接 PG + 启用混合 RAG search_knowledge 工具与会话库）
 *    - REDIS_URL: z.string().default('')（非空时连接 Redis + 启用限流 + 启用异步入库队列与后台 Worker）
 *    - RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60)
 */

import type { FastifyPluginAsync } from "fastify";
import {readFile} from 'node:fs/promises' ;

// TODO: 这份插件只有约 15 行，直接开敲，然后把 src/index.ts 的真全链路接线也一并收尾！

export const demoRoutes : FastifyPluginAsync = async(fastify,opts)=>{
      fastify.get('/',async(request,reply)=>{
            const html = await readFile(new URL('../../public/demo.html',import.meta.url))
            reply.type('text/html; charset=utf-8');
            return html ;
      })
     
       
}
