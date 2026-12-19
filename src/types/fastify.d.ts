/**
 * 工单 01 - 文件 2/4：Fastify TypeScript 模块扩充（Declaration Merging）
 *
 * 需求：
 * 1. 给 fastify 模块里的 FastifyInstance 接口扩充一个只读或普通属性：
 *    - config: AppConfig
 * 2. ⚠️ TS 必踩坑提醒：
 *    - 顶部必须有 import 'fastify';（或 export {}）才能作为“模块扩充”，否则会覆盖原 fastify 类型！
 *    - 引入 AppConfig 必须使用 import type（开启了 verbatimModuleSyntax: true），且相对路径带 .ts 后缀（如 '../config.ts'）。
 *
 * 提示：可对照「模块 7 速查手册第 26 项」与「模块 6 速查手册第 30 项」。
 */

// TODO: 请在这里编写你的 declare module 'fastify' 代码


import type {AppConfig}from  '../config.ts';
import 'fastify' ;

//扩展fastify包属性 关于FastifyInstance 对象  所以说有fastify.config 
declare module 'fastify' {
    interface FastifyInstance {
       readonly config :  AppConfig ,
    };
    
};

