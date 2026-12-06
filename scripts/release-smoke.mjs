// long: 从实际tarball安装再启动服务，验证npm白名单没有漏掉运行文件，协议入口也与源码安装一致。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { run, checked, tool } from '../src/core/process.js';
import { VERSION } from '../src/version.js';
import {catalogFixture} from '../test/fixtures/catalog.js';
import {okhttpEvents} from '../test/fixtures/okhttp.js';
import {waitForJob} from '../test/job-wait.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const full=process.argv.includes('--full');
if(process.argv.slice(2).some(arg=>arg!=='--full'))throw new Error('仅支持--full完整安装验收');
// long: macOS的/var与/private/var指向同一目录；统一真实路径，避免npm把本地依赖写成越出安装根的相对路径。
const temporary=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'android-reserve-release-')));
const client=new Client({name:'android-reserve-release-smoke',version:'1.0.0'});
const report={mode:full?'full-install':'protocol-only',temporary,startedAt:new Date().toISOString(),checks:{}};
let connected=false;
try{
  const packed=checked(await run(await tool('npm'),['pack','--ignore-scripts','--pack-destination',temporary,'--json'],{cwd:root,timeoutMs:60000,maxBytes:1024*1024}),'生成发行tarball');
  const metadata=JSON.parse(packed.stdout)[0];
  if(metadata.name!=='android-reserve-mcp'||metadata.version!==VERSION)throw new Error('tarball包名或版本不匹配');
  const archive=path.join(temporary,metadata.filename);
  await fs.writeFile(path.join(temporary,'package.json'),JSON.stringify({name:'android-reserve-release-validation',private:true,type:'module'}));
  const installed=await run(await tool('npm'),['install','--ignore-scripts','--no-audit','--no-fund','--prefix',temporary,archive,...(full?['rea-agents@6.9.0']:[])],{cwd:temporary,timeoutMs:180000,maxBytes:2*1024*1024});
  await fs.writeFile(path.join(temporary,'install.log'),installed.stdout+'\n'+installed.stderr);checked(installed,'安装发行tarball');
  if(full){
    const lock=JSON.parse(await fs.readFile(path.join(temporary,'package-lock.json'),'utf8'));
    const bindings=Object.entries(lock.packages).filter(([name])=>name.endsWith('/frida'));
    if(!bindings.length||bindings.some(([name,pkg])=>!name.startsWith('node_modules/')||name.split('/').includes('..')||!['17.26.3','17.23.2'].includes(pkg.version)||!pkg.integrity))throw new Error('Frida路径、版本或registry integrity与完整安装基线不符');
    const versions=new Set(bindings.map(([,pkg])=>pkg.version));if(!versions.has('17.26.3')||!versions.has('17.23.2'))throw new Error('宿主编译与REA两套Frida binding未同时安装');
    // long: 宿主项目不会继承依赖包的安装脚本许可；只批准已核实版本的Frida，不执行其他依赖的安装脚本。
    const project=JSON.parse(await fs.readFile(path.join(temporary,'package.json'),'utf8'));
    project.allowScripts=Object.fromEntries([...versions].map(version=>['frida@'+version,true]));
    await fs.writeFile(path.join(temporary,'package.json'),JSON.stringify(project,null,2));
    const policy=await run(await tool('npm'),['install-scripts','ls','--json','--prefix',temporary],{cwd:temporary,timeoutMs:30000});
    await fs.writeFile(path.join(temporary,'install-policy.log'),policy.stdout+'\n'+policy.stderr);checked(policy,'核对安装脚本授权');
    const rebuilt=await run(await tool('npm'),['rebuild','frida','--ignore-scripts=false','--prefix',temporary],{cwd:temporary,timeoutMs:300000,maxBytes:2*1024*1024});
    await fs.writeFile(path.join(temporary,'binding-build.log'),rebuilt.stdout+'\n'+rebuilt.stderr);checked(rebuilt,'安装Frida原生binding');
    report.checks.bindings=bindings.map(([name,pkg])=>({path:name,version:pkg.version,integrity:pkg.integrity}));
    report.checks.bindingImports=await Promise.all(bindings.map(async ([name,pkg])=>{
      const entry=createRequire(import.meta.url).resolve(path.join(temporary,name));
      // long: 两套Frida原生模块分别在独立进程加载，避免版本间全局状态干扰，也不枚举或附加手机。
      const code=`const binding=await import(${JSON.stringify(pathToFileURL(entry).href)});if(typeof binding.getDeviceManager!=='function')throw new Error('binding API不完整');process.stdout.write('verified');`;
      const imported=await run(process.execPath,['--max-old-space-size=128','--input-type=module','-e',code],{cwd:temporary,timeoutMs:30000,maxBytes:32000});
      await fs.writeFile(path.join(temporary,'binding-import-'+pkg.version+'.log'),imported.stdout+'\n'+imported.stderr);checked(imported,'Frida '+pkg.version+'导入');
      if(imported.stdout!=='verified')throw new Error('Frida '+pkg.version+'未返回导入确认');
      return {version:pkg.version,status:'verified',deviceConnected:false};
    }));
  }
  const cli=path.join(temporary,'node_modules/android-reserve-mcp/src/cli.js');
  await fs.access(cli);
  // long: 用安装包登记确定性来源任务，再从真实stdio入口消费；不连接设备，也不把协议样本当真机证据。
  const installedActions=await import(pathToFileURL(path.join(path.dirname(cli),'actions.js')).href);
  const seed=await installedActions.createContext({workspace:path.join(temporary,'workspace'),allowedRoots:[temporary],disabled:true}),fixture=catalogFixture(),sourceJobs={body:[],dom:[]};
  try{
    for(const [role,record]of Object.entries(fixture.records)){
      const label=role==='frida'?'Frida status':role==='dex'?'原始DEX class':'WebView '+role.replace(/\d+$/,'');
      const job=await waitForJob(seed.jobs,await seed.jobs.start(label,async(_,dir)=>{if(record.text!==undefined)await fs.writeFile(path.join(dir,record.artifact.artifact),record.text);return record.value;}));
      if(job.state!=='succeeded')throw new Error('发行包来源任务登记失败');
      if(/^(body|dom)/.test(role))sourceJobs[role.replace(/\d+$/,'')].push(job.id);else sourceJobs[role]=job.id;
    }
  }finally{await seed.close();}
  const transport=new StdioClientTransport({command:process.execPath,args:[cli,'--allowedRoots',temporary,'--workspace',path.join(temporary,'workspace'),...(full?[]:['--no-rea'])],cwd:temporary,stderr:'pipe'});
  let serverLog='';transport.stderr?.on('data',chunk=>{serverLog=(serverLog+String(chunk)).slice(-32000);});
  await client.connect(transport);connected=true;
  const tools=await client.listTools();
  if(tools.tools.length!==20)throw new Error(`发行包MCP工具数量错误：${tools.tools.length}`);
  if(client.getServerVersion().version!==VERSION)throw new Error('发行包stdio版本与源码版本不一致');
  report.checks.protocol={version:VERSION,tools:tools.tools.length};
  const recipesResponse=await client.callTool({name:'guidance',arguments:{action:'recipes'}});
  const recipes=JSON.parse(recipesResponse.content[0].text);if(recipesResponse.isError||recipes.recipes.length!==8||!recipes.recipes.some(row=>row.id==='rn-fresh-capture'))throw new Error('发行包内置工作流缺失');
  const follow=recipes.nextSteps[0],recipeResponse=await client.callTool({name:follow.tool,arguments:follow.arguments});
  if(recipeResponse.isError||JSON.parse(recipeResponse.content[0].text).id!=='apk-triage')throw new Error('发行包工作流nextSteps不可执行');
  report.checks.recipes={count:recipes.recipes.length,personalSkillsRequired:false};
  const doctor=await client.callTool({name:'doctor',arguments:{}});
  if(doctor.isError)throw new Error('发行包doctor调用失败：'+JSON.stringify(doctor.content));
  const payload=doctor.structuredContent||JSON.parse(doctor.content[0].text);
  if(payload.rea.started!==false)throw new Error('基础doctor意外启动REA');
  // long: 新关联入口必须从实际安装包执行，源码目录测试不能发现npm白名单遗漏。
  const capture=path.join(temporary,'owned-rn-events.json');
  const events=['jsi-call','native-marker','native-echo','fabric-event','fabric-ack','render-commit'].map((stage,index)=>({stage,sequence:index+1,captureId:'tarball-owned-capture',pid:42,operationId:'rn-operation-123',...(stage==='native-marker'?{marker:'RN_NATIVE_MARKER:rn-operation-123'}:{}),...(stage==='fabric-event'?{viewId:7}:{}),...(stage==='render-commit'?{commitSequence:1}:{})}));
  await fs.writeFile(capture,JSON.stringify({events}));
  const correlation=await client.callTool({name:'framework',arguments:{action:'correlate',profile:'react-native',path:capture}});
  const startedCorrelation=JSON.parse(correlation.content[0].text);
  if(correlation.isError||!startedCorrelation.id)throw new Error('发行包关联入口不可用');
  let correlatedJob;
  const correlationDeadline=Date.now()+10000;
  do {
    correlatedJob=JSON.parse((await client.callTool({name:'jobs',arguments:{action:'status',jobId:startedCorrelation.id}})).content[0].text);
    if(!['running','queued'].includes(correlatedJob.state))break;
    await new Promise(resolve=>setTimeout(resolve,30));
  } while(Date.now()<correlationDeadline);
  if(correlatedJob.state!=='succeeded')throw new Error('发行包关联回归失败: '+JSON.stringify(correlatedJob));
  const causal=JSON.parse(await fs.readFile(path.join(temporary,'workspace/jobs',correlatedJob.id,'result.json')));
  if(causal.status!=='passed'||causal.chain.length!==5)throw new Error('发行包没有完整验证显式六阶段');
  report.checks.frameworkCorrelation={status:causal.status,contract:causal.contract,edges:causal.chain.length};
  const complete=async(name,args)=>{
    const response=await client.callTool({name,arguments:args});
    // long: schema失败返回协议错误文本，先报告原错误，避免JSON解析异常遮住真正的验收阻塞。
    if(response.isError)throw new Error(name+'调用失败：'+JSON.stringify(response.content));
    const started=JSON.parse(response.content[0].text);
    if(!started.id)throw new Error(name+'调用缺少任务ID：'+JSON.stringify(started));
    let job;const deadline=Date.now()+15000;
    do{job=JSON.parse((await client.callTool({name:'jobs',arguments:{action:'status',jobId:started.id}})).content[0].text);if(!['queued','running'].includes(job.state))break;await new Promise(resolve=>setTimeout(resolve,30));}while(Date.now()<deadline);
    if(job.state!=='succeeded')throw new Error(name+'验收失败：'+JSON.stringify(job));
    return {job,result:JSON.parse(await fs.readFile(path.join(temporary,'workspace/jobs',job.id,'result.json')))};
  };
  const plan=await complete('dex',{action:'observe-plan',sourceJobId:sourceJobs.dex,methodIds:[fixture.methodId]});
  if(plan.result.templates.length!==1)throw new Error('发行包观测计划缺少精确方法模板');
  report.checks.observePlan={templates:plan.result.templates.length,automaticInjection:false};
  const okhttpFile=path.join(temporary,'owned-okhttp-events.json');await fs.writeFile(okhttpFile,JSON.stringify({events:okhttpEvents()}));
  report.checks.business=[];
  for(const args of [{action:'correlate',profile:'webview',contract:fixture.contract,scriptId:fixture.scriptId,methodId:fixture.methodId,sourceJobs},{action:'correlate',profile:'okhttp',path:okhttpFile}]){
    const linked=await complete('framework',args),exported=await complete('evidence',{action:'report',sourceJobId:linked.job.id});
    if(linked.result.status!=='passed'||linked.result.operations.length!==(args.profile==='okhttp'?3:2)||linked.result.chain.length!==6)throw new Error('发行包业务结果数量或状态不符');
    const replayed=await complete('framework',{action:'correlate',profile:args.profile,path:exported.result.replayPath});
    if(!replayed.result.replay.matchedExpected)throw new Error('发行包业务重算不一致');
    let read={action:'read',jobId:exported.job.id,path:'report.md',limit:512},pages=0,markdown='';
    while(read){const response=await client.callTool({name:'artifacts',arguments:read});if(response.isError)throw new Error('报告分页失败');const page=JSON.parse(response.content[0].text);markdown+=page.text;read=page.nextSteps?.[0]?.arguments;if(++pages>100)throw new Error('报告分页超预算');}
    if(pages<2||!markdown.includes(linked.result.contract))throw new Error('发行包报告正文不完整');
    if(args.profile==='okhttp'&&(!markdown.includes('503')||!markdown.includes('ConnectException')))throw new Error('发行包报告遗漏HTTP错误或传输失败');
    report.checks.business.push({contract:linked.result.contract,operations:linked.result.operations.length,edges:linked.result.chain.length,replayMatched:true,reportPages:pages});
  }
  if(full){
    const response=await client.callTool({name:'doctor',arguments:{deep:true,timeoutSeconds:120}}),started=JSON.parse(response.content[0].text);
    if(response.isError||!started.id)throw new Error('无法启动发行包深度检查');
    let job;
    const deadline=Date.now()+150000;
    while(Date.now()<deadline){
      const state=await client.callTool({name:'jobs',arguments:{action:'status',jobId:started.id}});job=JSON.parse(state.content[0].text);
      if(!['running','queued'].includes(job.state))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(job?.state!=='succeeded')throw new Error('发行包深度检查未通过：'+JSON.stringify(job));
    const result=JSON.parse(await fs.readFile(path.join(temporary,'workspace/jobs',job.id,'result.json'),'utf8'));
    report.checks.deep=result.deep;
    if(result.deep?.partial||Object.values(result.deep?.checks||{}).some(check=>check.status!=='verified'))throw new Error('完整安装验收存在未通过检查');
    await fs.writeFile(path.join(temporary,'server.log'),serverLog);
  }
  report.passed=true;
}catch(error){
  report.passed=false;report.error=String(error.message);throw error;
}finally{
  let cleanupError;
  if(connected){try{await client.close();}catch(error){cleanupError=error.message;}}
  if(connected){
    const workspace=path.join(temporary,'workspace');
    // long: client.close() 返回后 sidecar 仍可能在写 shutdown 账本；等待有界时间再判定清理，避免 Ubuntu runner 的退出调度造成假失败。
    let records=[];
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){
      const files=(await fs.readdir(workspace)).filter(name=>/^shutdown-[0-9a-f-]+\.json$/.test(name));
      records=await Promise.all(files.map(async name=>({file:name,...JSON.parse(await fs.readFile(path.join(workspace,name),'utf8'))})));
      if(records.length>0&&records.every(record=>record.closed===true&&record.state==='finished'))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    report.checks.cleanup={records:records.length,confirmed:records.length>0&&records.every(record=>record.closed===true&&record.state==='finished')};
    if(!report.checks.cleanup.confirmed)cleanupError='MCP退出未留下全部确认的清理终态';
  }
  if(cleanupError){report.passed=false;report.cleanupError=cleanupError;}
  report.finishedAt=new Date().toISOString();
  await fs.writeFile(path.join(temporary,'validation.json'),JSON.stringify(report,null,2));
  // long: 完整安装、原生构建和深度诊断需要可复核原件；保留隔离目录，失败时同样不删除现场。
  if(!report.passed)console.error('验收现场：'+temporary);
  else console.log(`发行包${full?'完整安装':'协议'}验收通过：android-reserve-mcp@${VERSION}，20个工具；报告 ${path.join(temporary,'validation.json')}`);
  if(cleanupError&&!report.error)throw new Error(cleanupError);
}
