/** 启动期环境变量配置校验（基于 Zod 单源 Schema，Fail-Fast 拦截非法配置）。 */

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
