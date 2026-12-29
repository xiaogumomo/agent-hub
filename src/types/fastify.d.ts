/** Fastify 实例与请求对象类型扩展声明。 */



import type {AppConfig}from  '../config.ts';
import 'fastify' ;

//扩展fastify包属性 关于FastifyInstance 对象  所以说有fastify.config 
declare module 'fastify' {
    interface FastifyInstance {
       readonly config :  AppConfig ,
    };
    
};

