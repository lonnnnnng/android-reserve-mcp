// long: Release业务样本必须先核对同次构建标记，再从原始DEX生成混淆后的运行selector。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createContext, dex } from '../src/actions.js';
import { parseMapping } from '../src/core/mapping.js';
import { verifyMappingBody } from './r8-mapping-integrity.mjs';
import { completeJob } from './smoke-utils.mjs';
import { run, checked, tool } from '../src/core/process.js';
const [buildArg, r8Arg, wrongArg, destination] = process.argv.slice(2);
if (!destination) throw new Error('用法: kmp-release-mapping-smoke.mjs BUILD_DIRECTORY R8_JAR OTHER_MAPPING NEW_DIRECTORY');
const build=path.resolve(buildArg),root=path.resolve(destination),apk=path.join(build,'app/build/outputs/apk/release/app-release.apk'),mappingPath=path.join(build,'app/build/outputs/mapping/release/mapping.txt');
if (await fs.stat(root).catch(()=>null)) throw new Error('保留已有目录: '+root);
await fs.mkdir(root,{recursive:true});
let report={passed:false},context;
try {
  const bytes=await fs.readFile(mappingPath), mapping=parseMapping(bytes.toString('utf8')), wrong=parseMapping(await fs.readFile(wrongArg,'utf8'));
  const integrity=verifyMappingBody(bytes);
  const marker=checked(await run(await tool('java'),['-cp',path.resolve(r8Arg),'com.android.tools.r8.ExtractMarker',apk],{timeoutMs:60000}),'Release DEX标记');
  const markers=[...marker.stdout.matchAll(/~~R8(\{[^\n]*\})/g)].map(match=>JSON.parse(match[1]));
  assert.ok(markers.length); assert.ok(markers.every(row=>row['pg-map-id']===mapping.metadata.mapId));
  assert.ok(wrong.metadata.mapId && markers.every(row=>row['pg-map-id']!==wrong.metadata.mapId));
  context=await createContext({allowedRoots:[build],workspace:path.join(root,'work'),disabled:true});const records=[];
  const query=async args=>{const result=await completeJob(context,dex(context,{path:apk,mappingPath,...args}),records);return JSON.parse(await fs.readFile(path.join(result.job.dir,result.value.report)));};
  const classMethods=async original=>(await query({action:'class',className:mapping.aliases.get(original)})).methods;
  const pricing=await classMethods('owned.kmp.PricingKt'), quote=pricing.find(row=>row.mapping?.originalMethodName==='quote');assert.ok(quote);
  assert.ok(quote.mapping.inlinedFrames.some(row=>row.originalName==='checkedGross'));
  assert.ok(quote.mapping.inlinedFrames.some(row=>row.originalName==='applyDiscount'));
  assert.notEqual(quote.runtimeSelector.className,'owned.kmp.PricingKt');
  const exact=await query({action:'method',methodId:quote.methodId,definitionId:quote.definitionId});assert.equal(exact.resolution.status,'unique');
  const stateMethods=await classMethods('owned.kmp.PricingKt$quote$1'),resume=stateMethods.find(row=>row.mapping?.originalMethodName==='invokeSuspend');assert.ok(resume);
  const references=await query({action:'references',methodId:quote.methodId,definitionId:quote.definitionId});
  assert.ok(references.references.some(row=>row.sourceMethod.methodId===resume.methodId),'协程恢复必须实际调用残留quote方法');
  const activity=await classMethods('owned.kmp.app.MainActivity'),submit=activity.find(row=>row.mapping?.originalMethodName==='submit'),rendered=activity.find(row=>row.mapping?.originalMethodName==='rendered');assert.ok(submit && rendered);
  const config={maxEvents:40,maxTrackedObjects:32,objectTtlMs:120000,smokeExpectedReplies:1,smokeRequestHook:'submit',smokeReplyHook:'rendered',smokeExpectedReplyArgument:2300,smokeObservedExitHook:'resume',smokeTapSequence:[{text:'CALCULATE RELEASE ORDER'}],javaHooks:[
    {id:'submit',...submit.runtimeSelector,correlation:{group:'order',role:'request',argumentIndex:0}},
    {id:'rendered',...rendered.runtimeSelector,correlation:{group:'order',role:'reply',argumentIndex:0}},
    {id:'resume',...resume.runtimeSelector,captureReceiver:true}
  ]};
  await fs.writeFile(path.join(root,'trace-config.json'),JSON.stringify(config,null,2));
  const hash=async file=>({path:path.relative(process.cwd(),file),sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')});
  report={passed:true,inputs:await Promise.all([apk,mappingPath,path.resolve(r8Arg),path.resolve(wrongArg)].map(hash)),mapping: mapping.metadata,integrity,markers,wrongBuildRejected:true,quote,resume,submit,rendered,references,records,limitations:['自有业务Release，固定R8版本；不是第三方生产APK','同构建marker不是签名认证','多DEX压力样本单独验证，此业务APK不人为填充方法数']};
} catch(error) { report.error=String(error.stack||error);throw error; }
finally {
  if(context){report.cleanup=await context.close();report.passed&&=report.cleanup.closed;}
  await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,mapping:report.mapping}));if(!report.passed)process.exitCode=1;
}
