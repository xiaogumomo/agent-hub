/**
 * 工单 01 - 文件 1/4：启动期 Fail-Fast 环境变量配置校验（Zod 单源 Schema）
 *
 * 请你自己编写全部类型与函数头（严禁使用 any，遵循 verbatimModuleSyntax 与 erasableSyntaxOnly）：
 *
 * 1. 定义一个 Zod Schema，解析传入的环境变量对象（默认为 process.env），包含以下字段：
 *    - PORT: 端口整数，默认 3000，范围 0 ~ 65535（测试允许传 0；可用 z.coerce.number().int().min(0).max(65535).default(3000)）
 *    - HOST: 字符串，默认 '0.0.0.0'（Docker / 云服务器必须监听 0.0.0.0）
 *    - LOG_LEVEL: 枚举 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'，默认 'info'
 *    - PRETTY_PRINT: 布尔值，默认 false
 *      ⚠️ 避坑提醒：千万不要用 z.coerce.boolean()！在 JS 里 Boolean("false") === true！
 *      提示：可以写成 z.enum(['true', 'false']).default('false').transform((v) => v === 'true')
 *    - TRUST_PROXY: 布尔值，默认 false（同样避免 Boolean("false") 坑）
 *    - DEEPSEEK_API_KEY: 字符串，可选（工单 01 不强求填密钥，传空或省略均可，默认 ''）
 *    - LLM_BASE_URL: URL 字符串，默认 'https://api.deepseek.com'
 *    - LLM_MODEL: 字符串，默认 'deepseek-chat'
 *
 * 2. 导出配置类型：
 *    - 导出名称：AppConfig（通过 z.infer<typeof ...> 从上面的 Zod Schema 自动推导！）
 *
 * 3. 导出配置加载函数：
 *    - 导出名称：loadConfig
 *    - 参数：env: NodeJS.ProcessEnv = process.env
 *    - 返回值：AppConfig
 *    - 行为：使用 schema.safeParse(env)（或 schema.parse(env)），校验失败时立刻抛出包含清晰字段错误信息的 Error（Fail-Fast），校验成功返回解析后的强类型 AppConfig。
 *
 * 提示：可对照「模块 6 速查手册第 36 项」与「模块 7 速查手册第 21 项」。
 */

// TODO: 请从这里开始编写你的 TypeScript 代码

import {z} from  'zod';
//配置项汇总
const EnvSchema = z.object({
    PORT : z.coerce.number().int().min(0).max(65535).default(3000),//端口
    HOST : z.string().default('0.0.0.0'),//ip
    LOG_LEVEL : z.enum(['fatal','error','warn','info','debug','trace','silent']).default('info'),//日志等级
    PRETTY_PRINT :  z.enum(['false','true']).default('false').transform((v)=>v === 'true'),//模式 美化模式 是否需要日志美化
    TRUST_PROXY : z.enum(['true','false']).default('false').transform((v)=>v === 'true'),//信任代理  是否信任代理服务器传过来的客户端信息
    DEEPSEEK_API_KEY : z.string().default(''),
    LLM_BASE_URL : z.url().default('https://api.deepseek.com'),
    LLM_MODEL : z.string().default('deepseek-chat'),
    API_AUTH_KEY : z.string().default('') ,
    DATABASE_URL : z.string().default(''),
    REDIS_URL : z.string().default(''),
    RATE_LIMIT_MAX : z.coerce.number().int().min(1).default(60),
});
//  * 2. src/config.ts：补齐 4 个可选生产环境变量（均带安全默认值，保持兼容全部旧测试！）：
//  *    - API_AUTH_KEY: z.string().default('')（非空时启用 Bearer 鉴权）
//  *    - DATABASE_URL: z.string().default('')（非空时连接 PG + 启用混合 RAG search_knowledge 工具与会话库）
//  *    - REDIS_URL: z.string().default('')（非空时连接 Redis + 启用限流 + 启用异步入库队列与后台 Worker）
//  *    - RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60)
//  */

//把里面的文件拆开来保存在AppConfig文件中
export type AppConfig = z.infer<typeof EnvSchema> ;


//简单的校验并返回data 
export function loadConfig(env:NodeJS.ProcessEnv = process.env) : AppConfig {
    const res = EnvSchema.safeParse(env);
    if(!res.success){
        throw new Error(`Invalid environment config : \n${z.prettifyError(res.error)}`);
    }

    return res.data ;
}
