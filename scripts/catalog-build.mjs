import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { run, checked } from '../src/core/process.js';
import { verifyMappingBody } from './r8-mapping-integrity.mjs';
const [destination,gradle]=process.argv.slice(2);
if(!destination||!gradle)throw new Error('用法: catalog-build.mjs NEW_DIRECTORY GRADLE_EXECUTABLE');
const root=path.resolve(destination),source=fileURLToPath(new URL('../examples/fixtures/catalog/',import.meta.url));
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有构建目录');
await fs.cp(source,root,{recursive:true});
const sources=[];
async function collect(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await collect(file);else sources.push({path:path.relative(root,file),sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')});}}
await collect(root);sources.sort((a,b)=>a.path.localeCompare(b.path));
const version=checked(await run(path.resolve(gradle),['--version']), 'Gradle版本').stdout;
if(!/^Gradle 9\.5\.1$/m.test(version))throw new Error('样本只验证Gradle 9.5.1');
const result=await run(path.resolve(gradle),['-p',root,'--offline','--no-daemon',':app:assembleRelease'],{timeoutMs:300000,maxBytes:2*1024*1024});
await fs.writeFile(path.join(root,'build.log'),result.stdout+result.stderr);checked(result,'Catalog Release构建');
const mapping=await fs.readFile(path.join(root,'app/build/outputs/mapping/release/mapping.txt'));
const manifest={applicationId:'dev.androidreserve.catalog',version:'1.0',build:{agp:'8.13.1',gradle:'9.5.1',minify:true,signing:'local Android debug keystore'},sources,mappingIntegrity:verifyMappingBody(mapping),artifacts:[]};
for(const file of ['app/build/outputs/apk/release/app-release.apk','app/build/outputs/mapping/release/mapping.txt']){const bytes=await fs.readFile(path.join(root,file));manifest.artifacts.push({path:file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest,null,2));console.log(JSON.stringify(manifest));
