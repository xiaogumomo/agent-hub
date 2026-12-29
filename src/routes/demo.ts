/** GET / 可视化 SSE 演示控制台静态路由。 */

import type { FastifyPluginAsync } from "fastify";
import {readFile} from 'node:fs/promises' ;


export const demoRoutes : FastifyPluginAsync = async(fastify,opts)=>{
      fastify.get('/',async(request,reply)=>{
            const html = await readFile(new URL('../../public/demo.html',import.meta.url))
            reply.type('text/html; charset=utf-8');
            return html ;
      })
     
       
}
