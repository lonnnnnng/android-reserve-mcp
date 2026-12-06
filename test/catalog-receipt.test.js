import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source=await fs.readFile(new URL('../examples/fixtures/catalog/app/src/main/assets/app.js',import.meta.url),'utf8');
const requestId='00000000-0000-0000-0000-000000000001';
function fixture({ok=true,id=requestId,receipt,fetchGate}={}) {
  const nodes=Object.fromEntries(['page','load','stock','inventory','error'].map(key=>[key,{textContent:'',dataset:{},disabled:false}])),calls=[];
  const context=vm.createContext({document:{getElementById:id=>nodes[id]},window:{CatalogNative:{updateInventory(...args){calls.push(args);return JSON.stringify(receipt||{sku:args[0],stock:args[1],requestId:args[2]});}}},fetch:async()=>{
    if(fetchGate)await fetchGate;
    return {ok,headers:{get:()=>id},json:async()=>ok?{sku:41,stock:7}:{message:'库存服务暂时不可用'}};
  }});
  vm.runInContext(source,context);vm.runInContext('selected=41;pageVersion=1',context);
  return {nodes,calls,context,refresh:()=>vm.runInContext('refreshInventory()',context)};
}
test('库存页面只消费匹配的Java回执，HTTP失败和身份缺失不更新缓存',async()=>{
  const good=fixture();await good.refresh();assert.deepEqual(good.calls,[[41,7,requestId]]);assert.equal(good.nodes.stock.dataset.requestId,requestId);assert.equal(good.nodes.stock.textContent,'可售库存：7 件');
  for(const options of [{ok:false},{id:null},{id:'invalid'}]){
    const bad=fixture(options);await bad.refresh();assert.equal(bad.calls.length,0);assert.equal(bad.nodes.stock.dataset.requestId,undefined);assert.ok(bad.nodes.error.textContent);assert.equal(bad.nodes.inventory.disabled,false);
  }
  const mismatched=fixture({receipt:{sku:41,stock:7,requestId:'00000000-0000-0000-0000-000000000002'}});await mismatched.refresh();assert.equal(mismatched.nodes.stock.dataset.requestId,undefined);assert.equal(mismatched.nodes.error.textContent,'库存缓存回执不匹配');
});
test('导航后迟到的库存响应不会写Java缓存或污染新页面',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;}),f=fixture({fetchGate:gate});
  const pending=f.refresh();
  // long: 同SKU的新页面也必须有独立代次，不能仅靠商品ID接收离开前发出的旧响应。
  vm.runInContext('pageVersion=2',f.context);release();await pending;
  assert.equal(f.calls.length,0);assert.equal(f.nodes.stock.dataset.requestId,undefined);
});
