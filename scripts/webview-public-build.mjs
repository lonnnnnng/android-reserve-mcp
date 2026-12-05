// long: 公网页面及脚本来自保存的源码，只有自有origin被拦截，外部HTTPS走设备真实网络。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fixtureApp } from './fixture-app.mjs';
const destination = process.argv[2];
if (!destination) throw new Error('用法: webview-public-build.mjs NEW_DIRECTORY');
const root=path.resolve(destination);
if(await fs.stat(root).catch(()=>null))throw new Error('保留已有目录: '+root);
const html=await fs.readFile(new URL('../examples/fixtures/webview/public.html',import.meta.url),'utf8');
const mainJs=await fs.readFile(new URL('../examples/fixtures/webview/public.js',import.meta.url),'utf8');
const apk=await fixtureApp(root,{webviewAssets:{html,mainJs,api:'{}',binary:''}});
await fs.writeFile(path.join(root,'build-evidence.json'),JSON.stringify({apk:path.basename(apk),sha256:createHash('sha256').update(await fs.readFile(apk)).digest('hex'),htmlSha256:createHash('sha256').update(html).digest('hex'),scriptSha256:createHash('sha256').update(mainJs).digest('hex'),publicUrl:'https://raw.githubusercontent.com/android/views-widgets-samples/main/WebView/sampleData/weather.json'},null,2));
console.log(JSON.stringify({apk}));
