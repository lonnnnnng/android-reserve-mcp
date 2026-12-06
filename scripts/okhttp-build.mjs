import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {run,checked} from '../src/core/process.js';
const [destination,gradle]=process.argv.slice(2);
if(!destination||!gradle)throw new Error('用法: okhttp-build.mjs NEW_DIRECTORY GRADLE');
const root=path.resolve(destination),source=fileURLToPath(new URL('../examples/fixtures/okhttp/',import.meta.url));
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有目录');
await fs.cp(source,root,{recursive:true});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),sources=[];
async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await walk(file);else sources.push({path:path.relative(root,file),sha256:sha(await fs.readFile(file))});}}
await walk(root);
if(!/^Gradle 9\.5\.1$/m.test(checked(await run(path.resolve(gradle),['--version']),'Gradle').stdout))throw new Error('要求Gradle9.5.1');
// long: 优先使用已固定缓存离线构建，避免验收中依赖版本漂移。
const built=await run(path.resolve(gradle),['-p',root,'--offline','--no-daemon',':app:assembleRelease'],{timeoutMs:300000,maxBytes:2*1024*1024});
await fs.writeFile(path.join(root,'build.log'),built.stdout+built.stderr);checked(built,'OkHttp Release构建');
const deps=checked(await run(path.resolve(gradle),['-p',root,'--offline','--no-daemon',':app:dependencyInsight','--configuration','releaseRuntimeClasspath','--dependency','okhttp'],{timeoutMs:120000}),'依赖版本核对');await fs.writeFile(path.join(root,'dependencies.txt'),deps.stdout);
if(!/^com\.squareup\.okhttp3:okhttp:4\.12\.0\s*$/m.test(deps.stdout)||/com\.squareup\.okhttp3:okhttp:4\.12\.0\s*->/.test(deps.stdout))throw new Error('实际依赖版本不符');
const artifacts=[];for(const file of ['app/build/outputs/apk/release/app-release.apk','app/build/outputs/mapping/release/mapping.txt']){const bytes=await fs.readFile(path.join(root,file));artifacts.push({path:file,bytes:bytes.length,sha256:sha(bytes)});}
await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({packageName:'dev.androidreserve.network',okhttp:'4.12.0',sources,artifacts},null,2));console.log('OkHttp4.12.0 Release构建通过');
