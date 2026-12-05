// long: 用真实R8同次生成mapping与多DEX；手写mapping不能证明构建产物和原名投影相符。
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { run, tool, checked } from '../src/core/process.js';
import { createContext, dex } from '../src/actions.js';
import { completeJob } from './smoke-utils.mjs';
import { verifyMappingBody } from './r8-mapping-integrity.mjs';
const [r8Arg, destination] = process.argv.slice(2);
if (!r8Arg || !destination) throw new Error('用法: r8-multidex-smoke.mjs R8_JAR NEW_DIRECTORY');
const root=path.resolve(destination),r8=path.resolve(r8Arg);
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有样本目录: '+root);
await fs.mkdir(root,{recursive:true});
let report={passed:false,deviceAccessed:false},context;
try {
await fs.mkdir(path.join(root,'src'),{recursive:true});await fs.mkdir(path.join(root,'classes'));await fs.mkdir(path.join(root,'dex'));
const exec=async(name,args)=>checked(await run(await tool(name),args,{cwd:root,timeoutMs:300000,maxBytes:2*1024*1024}),name);
const sources=[];
for(let i=0;i<660;i++) {
  const name='Owned'+String(i).padStart(3,'0'),file=path.join(root,'src',name+'.java');
  await fs.writeFile(file,'package owned.production;\npublic class '+name+' {\n'+Array.from({length:100},(_,j)=>`public static int method${j}(int value) { return value + ${i*100+j}; }`).join('\n')+'\n}\n');sources.push(file);
}
await fs.writeFile(path.join(root,'sources.txt'),sources.map(file=>'"'+file+'"').join('\n'));
await exec('javac',['--release','8','-d','classes','@sources.txt']);await exec('jar',['cf','input.jar','-C','classes','.']);
await fs.writeFile(path.join(root,'rules.pro'),'-keep,allowobfuscation class owned.production.** { *; }\n-dontwarn **\n');
const sdk=process.env.ANDROID_HOME||path.join(os.homedir(),'Library/Android/sdk');
const version=(await exec('java',['-cp',r8,'com.android.tools.r8.R8','--version'])).stdout.trim();
await exec('java',['-Xmx2048m','-cp',r8,'com.android.tools.r8.R8','--release','--min-api','24','--lib',path.join(sdk,'platforms/android-36/android.jar'),'--pg-conf','rules.pro','--pg-map-output','mapping.txt','--output','dex','input.jar']);
const dexFiles=(await fs.readdir(path.join(root,'dex'))).filter(file=>/^classes\d*\.dex$/.test(file));assert.ok(dexFiles.length>=2,'未生成真实多DEX');
await exec('python3',['-c','import zipfile,sys,pathlib\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n for p in sorted(pathlib.Path("dex").glob("*.dex")): z.write(p,p.name)','owned-r8.apk']);
context=await createContext({allowedRoots:[root],workspace:path.join(root,'work'),disabled:true});const records=[];
const query=async args=>{const result=await completeJob(context,dex(context,args),records);return JSON.parse(await fs.readFile(path.join(result.job.dir,result.value.report)));};
  const mappingPath=path.join(root,'mapping.txt'),apk=path.join(root,'owned-r8.apk');
  const classes=await query({action:'classes',path:apk,mappingPath,query:'owned.production.Owned'});
  assert.equal(classes.classes.length,660);
  const selectedByDex=[];
  // long: 多DEX存在本身不足以验证选择逻辑；每个DEX都独立选择原名、方法及definitionId。
  for (const dexEntry of dexFiles) {
    const raw=classes.classes.find(row=>row.identity.dexEntry===dexEntry);assert.ok(raw,'未返回DEX内类: '+dexEntry);
    assert.ok(raw.mapping.originalClassNames[0].startsWith('owned.production.Owned'));assert.notEqual(raw.className,raw.mapping.originalClassNames[0]);
    const methods=await query({action:'class',path:apk,mappingPath,className:raw.className});
    const method=methods.methods.find(row=>row.mapping?.originalMethodName==='method99');assert.ok(method,'真实mapping未投影方法原名');
    const selected=await query({action:'method',path:apk,mappingPath,methodId:method.methodId,definitionId:method.definitionId});
    assert.equal(selected.resolution.status,'unique');assert.equal(selected.methods[0].mapping.originalMethodName,'method99');assert.equal(selected.methods[0].identity.dexEntry,dexEntry);
    selectedByDex.push(selected.methods[0]);
  }
  const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const files=['input.jar','rules.pro','mapping.txt','owned-r8.apk',...dexFiles.map(file=>'dex/'+file)];
  const sourceDigest=createHash('sha256');for(const file of sources)sourceDigest.update(path.basename(file)).update(await fs.readFile(file));
  report={mappingIntegrity:verifyMappingBody(await fs.readFile(mappingPath)),sourceContentSha256:sourceDigest.digest('hex'),passed:true,deviceAccessed:false,version,r8Sha256:await hash(r8),classCount:660,methodCount:66000,dexFiles,selectedByDex,files:await Promise.all(files.map(async file=>({file,sha256:await hash(path.join(root,file))}))),records,limitation:'自有生产形状压力样本，真实R8混淆及自动多DEX；不代表第三方生产APK或多版本R8覆盖'};
} catch(error) { report.error=String(error.stack||error);throw error; }
finally {
 if(context){try{report.cleanup=await context.close();report.passed&&=report.cleanup.closed;}catch(error){report.passed=false;report.cleanupError=String(error);}}
 await fs.writeFile(path.join(root,'validation.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({passed:report.passed,version:report.version,dexFiles:report.dexFiles}));
 if(!report.passed)process.exitCode=1;
}
