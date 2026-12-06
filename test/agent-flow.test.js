import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createContext,guidance,artifacts,jobAction} from '../src/actions.js';
import {waitForJob} from './job-wait.js';

test('内置流程无个人Skill依赖，任务nextSteps可以直接执行并分页还原UTF-8 JSON',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-flow-')),c=await createContext({workspace:root,allowedRoots:[root],skillRoots:[],disabled:true});
 try{
  const catalog=await guidance(c,{action:'recipes'});assert.equal(catalog.recipes.length,8);
  for(const step of catalog.nextSteps){const recipe=await guidance(c,step.arguments);assert.ok(recipe.steps.length&&recipe.completeWhen.length);}
  const initial=await c.jobs.start('utf8 fixture',async()=>({中文:'库存🧭已更新',amount:7}));
  const followed=await jobAction(c,initial.nextSteps[0].arguments);assert.equal(followed.id,initial.id);
  const terminal=c.jobs.summary(await waitForJob(c.jobs,initial));assert.equal(terminal.nextSteps[0].tool,'artifacts');
  for(const limit of [1,2,3,5,17]){
   let args={...terminal.nextSteps[0].arguments,limit},text='',position=0;
   for(let i=0;i<200;i++){const page=await artifacts(c,args);assert.equal(page.offset,position);position+=page.bytes;text+=page.text;if(!page.nextSteps.length)break;assert.ok(page.nextOffset>page.offset);args=page.nextSteps[0].arguments;}
   assert.deepEqual(JSON.parse(text),{中文:'库存🧭已更新',amount:7});
  }
  const failed=c.jobs.summary(await waitForJob(c.jobs,await c.jobs.start('failure',async()=>{throw Object.assign(new Error('owned failure'),{diagnostic:{reason:'owned'}});})));assert.equal(failed.nextSteps[0].arguments.path,'error.json');assert.equal(JSON.parse((await artifacts(c,failed.nextSteps[0].arguments)).text).reason,'owned');
  assert.deepEqual(c.jobs.summary({id:initial.id,state:'canceled'}).nextSteps,[]);assert.deepEqual(c.jobs.summary({id:initial.id,state:'interrupted'}).nextSteps,[]);
 }finally{await c.close();}
});

test('二进制分页可还原，UTF8短读补齐且截断不返回死循环nextOffset',async()=>{
 const {readArtifactPage}=await import('../src/core/utf8-page.js');
 const bytes=Buffer.from('中🧭文'),handle={stat:async()=>({size:bytes.length}),read:async(buffer,offset,length,position)=>{const count=Math.min(1,bytes.length-position);bytes.copy(buffer,offset,position,position+count);return{bytesRead:count};}};
 let position=0,text='';do{const page=await readArtifactPage(handle,position,1);text+=page.text;position=page.nextOffset;}while(position!==null);assert.equal(text,'中🧭文');
 const binary=Buffer.from([0xff,0,0x80,1]),raw={stat:async()=>({size:binary.length}),read:async(buffer,offset,length,position)=>{const count=Math.min(length,binary.length-position);binary.copy(buffer,offset,position,position+count);return{bytesRead:count};}};
 const pages=[];position=0;do{const page=await readArtifactPage(raw,position,1,'base64');pages.push(Buffer.from(page.text,'base64'));position=page.nextOffset;}while(position!==null);assert.deepEqual(Buffer.concat(pages),binary);
 await assert.rejects(readArtifactPage({...raw,read:async()=>({bytesRead:0})},0,1),/缩短/);
});

test('内置Java流程枚举卸载后可继续追踪，不触发重复observer',async()=>{
 const {frida}=await import('../src/actions.js'),{identityAdb}=await import('./fixtures/process-identity.js');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-recipe-java-'));let script=0;
 const c=await createContext({workspace:root,allowedRoots:[root],adb:identityAdb,javaCompiler:async()=>'/mock.js',backend:{async call(name,args){
  if(name==='start_frida_session')return{structuredContent:{session_id:'session',device_id:'owned',pid:42,state:'running'}};
  if(name==='frida_session_status')return{structuredContent:{normalized_result:{session_id:'session',device_id:'owned',pid:42,state:'running',messages:[]}}};
  if(name==='load_frida_script')return{structuredContent:{normalized_result:{script_id:'script-'+ ++script}}};return{structuredContent:{}};
 },async close(){}}});
 try{
  const recipe=await guidance(c,{action:'recipe',recipeId:'java-observe'}),inputs={serial:'owned',pid:42,className:'Owned',methodName:'compute',argumentTypes:['int'],returnType:'int'};
  for(const step of recipe.steps){const args=Object.fromEntries(Object.entries(step.arguments).map(([key,value])=>[key,typeof value==='string'&&value.startsWith('$')?inputs[value.slice(1)]:value]));const job=await waitForJob(c.jobs,await frida(c,args));assert.equal(job.state,'succeeded',job.error);const result=JSON.parse(await fs.readFile(path.join(job.dir,'result.json')));for(const [key,selector]of Object.entries(step.saveResult||{}))inputs[key]=selector.split('.').reduce((value,name)=>value[name],result);}
  assert.equal(script,2);assert.equal(c.sessions.size,0);assert.equal(c.javaObservers.size,0);
 }finally{await c.close();}
});

test('APK流程按结果续读容器清单并取得可供后续工具读取的提取路径',async()=>{
 const {artifact}=await import('../src/actions.js'),{run,tool,checked}=await import('../src/core/process.js');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reserve-recipe-extract-')),c=await createContext({workspace:path.join(root,'work'),allowedRoots:[root],disabled:true,skillRoots:[]}),apkPath=path.join(root,'fixture.apk');
 try{
  checked(await run(await tool('python3'),['-c',"import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z:z.writestr('classes.dex',b'dex\\n035\\0'+b'\\0'*104)",apkPath]),'fixture');
  const recipe=await guidance(c,{action:'recipe',recipeId:'apk-triage'}),inputs={apkPath};
  for(const step of recipe.steps.filter(row=>row.tool==='artifact')){
   const args=Object.fromEntries(Object.entries(step.arguments).map(([key,value])=>[key,typeof value==='string'&&value.startsWith('$')?inputs[value.slice(1)]:value]));
   const job=await waitForJob(c.jobs,await artifact(c,args));assert.equal(job.state,'succeeded',job.error);
   const result=JSON.parse((await artifacts(c,c.jobs.summary(job).nextSteps[0].arguments)).text),report=JSON.parse((await artifacts(c,result.nextSteps[0].arguments)).text);
   if(args.action==='inspect')inputs.dexChain=report.entries.find(row=>row.chain.at(-1)==='classes.dex').chain;
   for(const [key,selector]of Object.entries(step.saveResult||{}))inputs[key]=result[selector];
  }
  assert.ok(path.isAbsolute(inputs.dexPath));assert.equal((await fs.readFile(await c.paths.input(inputs.dexPath))).subarray(0,4).toString(),'dex\n');
 }finally{await c.close();}
});
