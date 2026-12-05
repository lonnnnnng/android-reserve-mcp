// long: 复用已保存的Flutter真实release产物，校验优化后的内联/重载以及R8构建标记；不按文件名认定同构建。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createContext,dex} from '../src/actions.js';
import {verifyMappingBody} from './r8-mapping-integrity.mjs';
import {parseMapping} from '../src/core/mapping.js';
import {run,tool,checked} from '../src/core/process.js';
const [apkArg,mappingArg,r8Arg,wrongMappingArg,destination]=process.argv.slice(2);
if(!destination)throw new Error('用法: r8-real-mapping-smoke.mjs OWNED_FLUTTER_APK MAPPING R8_JAR OTHER_BUILD_MAPPING NEW_DIRECTORY');
const root=path.resolve(destination),apk=path.resolve(apkArg),mappingPath=path.resolve(mappingArg),r8=path.resolve(r8Arg);
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有目录: '+root);
await fs.mkdir(root,{recursive:true});
let report={passed:false};
try {
const identity=async file=>({name:path.basename(file),sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')});
const integrity=verifyMappingBody(await fs.readFile(mappingPath));
const map=parseMapping(await fs.readFile(mappingPath,'utf8')),wrong=parseMapping(await fs.readFile(wrongMappingArg,'utf8'));
const markerRun=checked(await run(await tool('java'),['-cp',r8,'com.android.tools.r8.ExtractMarker',apk],{timeoutMs:60000,maxBytes:256000}),'提取DEX构建标记');
assert.equal(markerRun.truncated,false);
await fs.writeFile(path.join(root,'markers.txt'),markerRun.stdout);
const markers=[...markerRun.stdout.matchAll(/~~R8(\{[^\n]*\})/g)].map(m=>JSON.parse(m[1]));
assert.ok(markers.length);assert.ok(map.metadata.mapId);assert.ok(markers.every(m=>m['pg-map-id']===map.metadata.mapId));
assert.ok(wrong.metadata.mapId);assert.ok(markers.every(m=>m['pg-map-id']!==wrong.metadata.mapId));
const c=await createContext({allowedRoots:[path.dirname(apk),path.dirname(mappingPath)],workspace:path.join(root,'work'),disabled:true}),checks=[];
const query=async methodId=>{
 const start=await dex(c,{action:'method',path:apk,mappingPath,methodId});const deadline=Date.now()+60000;
 while(Date.now()<deadline){const job=await c.jobs.get(start.id);if(!['queued','running'].includes(job.state)){assert.equal(job.state,'succeeded',job.error);const result=JSON.parse(await fs.readFile(path.join(job.dir,'result.json'))),report=JSON.parse(await fs.readFile(path.join(job.dir,result.report)));assert.equal(report.resolution.status,'unique');return{jobId:job.id,method:report.methods[0]};}await new Promise(r=>setTimeout(r,50));}
 throw new Error('真实mapping查询超时');
};
try{
 const inline=await query('LC/a;->s(LC/a;Lorg/json/JSONArray;)Ljava/util/ArrayList;');
 assert.equal(inline.method.mapping.originalMethodName,'access$300');assert.ok(inline.method.mapping.inlinedFrames.some(frame=>frame.originalName==='decodeSystemUiOverlays'));checks.push(inline);
 for(const [methodId,expected]of [['LC/a;-><init>(I)V','io.flutter.embedding.android.MotionEventTracker'],['LC/a;-><init>(LE/t;)V','io.flutter.embedding.engine.systemchannels.KeyboardChannel$1']]){const row=await query(methodId);assert.equal(row.method.mapping.originalClassName,expected);assert.equal(row.method.runtimeSelector.methodName,'<init>');checks.push(row);}
 report={passed:true,mappingIntegrity:integrity,inputs:await Promise.all(Object.entries({apk,mapping:mappingPath,extractMarker:r8,otherBuildMapping:wrongMappingArg}).map(async([role,file])=>({role,...await identity(file)}))),mappingMetadata:map.metadata,markers,wrongMapId:wrong.metadata.mapId,negative:'different-build-marker-rejected',checks,limitation:'构建marker相等仅是构建标记证据，不能认证APK来源；静态投影不证明运行因果'};
}finally{report.cleanup=await c.close();report.passed&&=report.cleanup.closed;}

} catch(error) { report.error=String(error.stack||error);throw error; }
finally { await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,mapId:report.mappingMetadata?.mapId}));if(!report.passed)process.exitCode=1; }
