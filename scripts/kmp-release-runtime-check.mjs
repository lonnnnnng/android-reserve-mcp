// long: generic group smoke只证明请求回复；Release专项额外要求两次挂起恢复属于同一continuation。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const [runtimePath,analysisPath,outputPath]=process.argv.slice(2);
if(!outputPath)throw new Error('用法: kmp-release-runtime-check.mjs RUNTIME_REPORT STATIC_REPORT NEW_OUTPUT');
if(await fs.stat(outputPath).catch(()=>null))throw new Error('保留旧验收报告');
let report={passed:false};
try {
 const runtime=JSON.parse(await fs.readFile(runtimePath)),analysis=JSON.parse(await fs.readFile(analysisPath));
 assert.equal(runtime.passed,true);assert.equal(runtime.alive,true);assert.equal(runtime.cleanup.closed,true);assert.equal(runtime.restoration.matched,true);assert.equal(analysis.passed,true);
 const rows=runtime.captured;
 assert.ok(rows.length>0);assert.ok(rows.every((row,index)=>row.pid===runtime.pid&&row.traceId===rows[0].traceId&&row.sequence===index+1&&!row.partial&&!/budget|error|timeout/.test(row.event)));
 const enters=rows.filter(row=>row.event==='java-enter'),exit=enter=>rows.find(row=>row.event==='java-exit'&&row.invocationId===enter.invocationId);
 const submit=enters.filter(row=>row.hookId==='submit'),rendered=enters.filter(row=>row.hookId==='rendered'),resume=enters.filter(row=>row.hookId==='resume');
 assert.equal(submit.length,1);assert.equal(rendered.length,1);assert.equal(resume.length,2);
 assert.ok(enters.every(row=>exit(row)?.outcome==='return'&&exit(row).sequence>row.sequence));
 assert.equal(rendered[0].correlation.association,'jni-isSameObject');assert.equal(rendered[0].correlation.requestId,submit[0].invocationId);assert.equal(rendered[0].correlation.objectId,submit[0].correlation.objectId);assert.equal(rendered[0].arguments[1].value,2300);
 assert.deepEqual(resume.map(row=>row.arguments[0].value),[1250,200]);
 assert.ok(resume.every(row=>row.receiverIdentity?.association==='jni-object-identity-history'));
 assert.equal(resume[0].receiverIdentity.objectId,resume[1].receiverIdentity.objectId);
 assert.ok(exit(resume[0]).sequence<resume[1].sequence&&exit(resume[1]).sequence<rendered[0].sequence);assert.equal(exit(resume[1]).returnValue.value,2300);
 const selector=analysis.resume.runtimeSelector;assert.equal(resume[0].methodKey,selector.className+'.'+selector.methodName+'('+selector.argumentTypes.join(',')+'):'+selector.returnType);
 report={passed:true,sourceReports:await Promise.all([runtimePath,analysisPath].map(async file=>({path:path.resolve(file),sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')}))),pid:runtime.pid,resumeInvocations:resume.map(row=>row.invocationId),continuationObject:resume[0].receiverIdentity.objectId,requestObject:submit[0].correlation.objectId,result:2300,cleanup:runtime.cleanup,restoration:runtime.restoration.matched,limitation:'自有Release固定R8；两个恢复同continuation与submit/rendered同订单分别验证，未声称跨线程hook或完整任意协程语义'};
}catch(error){report.error=String(error.stack||error);throw error;}
finally{await fs.writeFile(outputPath,JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,result:report.result}));if(!report.passed)process.exitCode=1;}
