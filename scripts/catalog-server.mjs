import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export async function startCatalogServer(assets, port = 18765) {
  const requests = [], attempts = new Map();
  const products = [{sku:41,name:'旅行保温杯',price:89,description:'轻便耐用，适合每日通勤。'},{sku:52,name:'桌面收纳盒',price:59,description:'整理常用物品，让桌面更清爽。'}];
  const files = new Map(await Promise.all([['/','index.html','text/html; charset=utf-8'],['/app.js','app.js','text/javascript; charset=utf-8']].map(async([url,file,type])=>[url,{body:await fs.readFile(path.join(assets,file)),type}])));
  const server = http.createServer((req,res)=>{
    const url = new URL(req.url,'http://127.0.0.1'), item = products.find(p=>String(p.sku)===url.pathname.split('/').at(-1));
    let status=200, value, type='application/json; charset=utf-8', body;
    if (req.method!=='GET') {status=405;value={message:'Only GET is supported'};}
    else if(files.has(url.pathname)) {({body,type}=files.get(url.pathname));}
    else if(url.pathname==='/api/products') value=products.map(({description,...product})=>product);
    else if(/^\/api\/products\/\d+$/.test(url.pathname)&&item) value=item;
    else if(/^\/api\/inventory\/\d+$/.test(url.pathname)&&item){
      const attempt=(attempts.get(item.sku)||0)+1;attempts.set(item.sku,attempt);
      // long: 每个商品首次查询模拟后端暂时不可用，实际HTTP 503用于验证错误页面及显式重试。
      if(attempt===1){status=503;value={message:'库存服务暂时不可用，请重试'};}else value={sku:item.sku,stock:item.sku===41?7:2};
    }else{status=404;value={message:'商品不存在'};}
    body ||= Buffer.from(JSON.stringify(value));
    const requestId=randomUUID();
    requests.push({requestId,index:requests.length+1,method:req.method,path:url.pathname,status,bytes:body.length,bodySha256:createHash('sha256').update(body).digest('hex')});
    res.writeHead(status,{'x-request-id':requestId,'content-type':type,'cache-control':'no-store','content-length':body.length});res.end(body);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return {requests,port:server.address().port,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
