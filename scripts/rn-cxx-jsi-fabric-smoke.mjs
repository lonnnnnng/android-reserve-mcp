// long: 只安装调用者明确提供的自有/隔离 RN APK；UI 文本和新架构页共同作为运行时证据。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, tool, checked } from '../src/core/process.js';
import { correlateRnNativeFabricCausal, selectRnInspectorPage } from '../src/core/rn-cdp.js';
import { createContext,device,framework } from '../src/actions.js';
import { completeJob } from './smoke-utils.mjs';

const [serial, apkArg, workspaceArg, metroBase = 'http://127.0.0.1:8081'] = process.argv.slice(2);
if (!serial || !apkArg || !workspaceArg) {
  throw new Error('用法: node scripts/rn-cxx-jsi-fabric-smoke.mjs SERIAL APK WORKSPACE [METRO_URL]');
}
if (!/^[A-Za-z0-9._:-]+$/.test(serial)) throw new Error('设备serial无效');
const apk = path.resolve(apkArg), workspace = path.resolve(workspaceArg);
const apkStat = await fs.stat(apk).catch(() => null);
if (!apkStat?.isFile() || apkStat.size > 1024 * 1024 * 1024) throw new Error('APK不存在或超过1GiB');
const metro = new URL(metroBase);
if (!['http:', 'https:'].includes(metro.protocol)) throw new Error('METRO_URL必须是HTTP(S)');
const adbPath = await tool('adb');
const adb = async args => { const result=checked(await run(adbPath, ['-s', serial, ...args], { timeoutMs: 60000, maxBytes: 2 * 1024 * 1024 }), 'RN JSI/Fabric设备操作'); if(result.truncated)throw new Error('设备证据截断');return result; };

function boundsCenter(bounds) {
  const match = String(bounds || '').match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  if (!match) throw new Error(`UI节点bounds无效: ${bounds}`);
  return [Math.round((Number(match[1]) + Number(match[3])) / 2), Math.round((Number(match[2]) + Number(match[4])) / 2)];
}

function nodesFromXml(xml) {
  return [...String(xml).matchAll(/<node\b[^>]*>/g)].map(match => {
    const attrs = {};
    for (const item of match[0].matchAll(/([\w:-]+)='([^']*)'/g)) attrs[item[1]] = item[2];
    for (const item of match[0].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[item[1]] = item[2];
    return attrs;
  });
}

async function dumpUi(label) {
  const safeLabel = String(label).replace(/[^A-Za-z0-9_-]/g, '_');
  const remote = `/sdcard/android-reserve-rn-jsi-${process.pid}-${safeLabel}.xml`;
  await adb(['shell', 'uiautomator', 'dump', remote]);
  return (await adb(['shell', 'cat', remote])).stdout;
}

async function readLogcat(tag) {
  return (await adb(['logcat', '-d', '-v', 'brief', '-s', `${tag}:I`])).stdout;
}

function parseCxxCausal(texts) {
  const value = texts.find(text => text.includes('RN_RESERVE_CAUSAL_CXX JSI_CALL_ID='));
  if (!value) return null;
  const match = value.match(/JSI_CALL_ID=([A-Za-z0-9._:-]+) NATIVE_ECHO=(RN_NATIVE_MARKER:[A-Za-z0-9._:-]+)/);
  return match ? { raw: value, jsiCallId: match[1], nativeMarker: match[2] } : null;
}

function parseFabricCausal(xml) {
  const match = nodesFromXml(xml).map(node => node.text || '').join(' ').match(/RN_CHAIN_V2 operation=(\d+) commit=(\d+)/);
  return match ? { operationId: 'rn-operation-' + match[1], commitSequence: Number(match[2]) } : null;
}

function findNode(xml, predicate, label) {
  const node = nodesFromXml(xml).find(predicate);
  if (!node) throw new Error(`未找到RN UI节点: ${label}`);
  return node;
}

async function tapNode(xml, predicate, label) {
  const foreground=(await adb(['shell','dumpsys','activity','activities'])).stdout;
  assert.ok(foreground.split('\n').some(line=>/ResumedActivity/.test(line)&&line.includes(packageName+'/')),'目标不在前台');
  const node = findNode(xml, predicate, label);
  const [x, y] = boundsCenter(node.bounds);
  await adb(['shell', 'input', 'tap', String(x), String(y)]);
  return { label, x, y, bounds: node.bounds };
}

async function clearSearch() {
  const xml = await dumpUi('search-field');
  await tapNode(xml, node => node.class === 'android.widget.EditText', 'search field');
}

async function openSearchResult(query, matcher, label) {
  await clearSearch();
  await adb(['shell', 'input', 'text', query]);
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    const xml = await dumpUi(`search-${label}`);
    const node = nodesFromXml(xml).find(matcher);
    if (node) {
      await tapNode(xml, matcher, label);
      await new Promise(resolve => setTimeout(resolve, 700));
      return;
    }
  }
  throw new Error(`RN搜索结果未出现: ${label}`);
}

const packageName = 'com.facebook.react.uiapp';
const evidence = {
  schema: 2,
  framework: 'react-native',
  sample: { kind: 'owned-build-of-rn-new-architecture-shape', apk, apkSha256: crypto.createHash('sha256').update(await fs.readFile(apk)).digest('hex'), packageName, abi: 'arm64-v8a' },
  device: { serial },
  build: { newArchEnabled: true, cxxModule: 'NativeCxxModuleExample', fabricComponent: 'RNTMyNativeView' },
  cxx: { passed: false, results: {}, causal: { passed: false } },
  fabric: { passed: false, results: {}, causal: { passed: false } },
  limitation: 'POCO debug fixture运行证据；不代表任意第三方APK自动注入、任意RN版本或完整Fabric事件图。',
};

try {
  await adb(['get-state']);
  // long: POCO Android 16 偶发让增量流式安装长时间无回包；固定关闭增量，避免设备传输假失败污染因果回归。
  await adb(['install', '-r', '--no-incremental', apk]);
  await adb(['shell', 'am', 'force-stop', packageName]);
  await adb(['shell', 'am', 'start', '-W', '-n', `${packageName}/.RNTesterActivity`]);
  await new Promise(resolve => setTimeout(resolve, 2500));

  const pageResponse = await fetch(new URL('/json/list', metro));
  if (!pageResponse.ok) throw new Error(`Metro inspector列表HTTP ${pageResponse.status}`);
  const page = selectRnInspectorPage(await pageResponse.json(), packageName);
  evidence.build.inspector = { pageId: page.id, description: page.description || null, capabilities: page.capabilities };
  assert.match(String(page.description || ''), /C\+\+ connection|Bridgeless/);

  let xml = await dumpUi('home');
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, 'ui-home.xml'), xml);
  await openSearchResult('New', node => node['resource-id'] === 'New Architecture Examples', 'New Architecture Examples');
  xml = await dumpUi('fabric-before');
  await fs.writeFile(path.join(workspace, 'ui-before.xml'), xml);
  assert.ok(nodesFromXml(xml).some(node => node.text === 'Fabric View'));
  const beforeCommit = parseFabricCausal(xml);
  assert.ok(beforeCommit, '缺少点击前提交标记');
  const pid = Number((await adb(['shell','pidof',packageName])).stdout.trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const captureId = crypto.randomUUID();
  const beforeLogs = (await adb(['logcat','-d','--pid='+pid,'-v','threadtime','-s','RNReserveCausal:I','RNReserveFabric:I','ReactNativeJS:I'])).stdout;
  const trigger = await tapNode(xml, node => node['content-desc'] === 'SET OPACITY' || node.text === 'SET OPACITY', 'SET OPACITY');
  let committed;
  for(let attempt=0;attempt<20;attempt++) {
    await new Promise(resolve=>setTimeout(resolve,500));
    xml=await dumpUi('fabric-after'); committed=parseFabricCausal(xml);
    if(committed?.commitSequence>0 && committed.operationId!=='rn-operation-0')break;
  }
  assert.ok(committed?.commitSequence>0,'没有收到Fabric回执后的提交');
  const afterPid=Number((await adb(['shell','pidof',packageName])).stdout.trim());
  assert.equal(afterPid,pid,'同一次操作期间进程发生变化');
  const logs=(await adb(['logcat','-d','--pid='+pid,'-v','threadtime','-s','RNReserveCausal:I','RNReserveFabric:I','ReactNativeJS:I'])).stdout;
  assert.ok(!beforeLogs.includes(committed.operationId),'操作ID已出现在点击前日志，拒绝复用');
  const events=[];
  for(const [index,line] of logs.split('\n').entries()) {
    if(!line.includes(committed.operationId))continue;
    const js=line.match(/RN_CHAIN_STAGE (jsi-call|native-echo|fabric-ack|render-commit) (rn-operation-\d+)(?: sequence=(\d+))?/);
    const marker=line.match(/native-marker=(RN_NATIVE_MARKER:(rn-operation-\d+))/);
    const fabric=line.match(/fabric-operation=(rn-operation-\d+) view=(\d+)/);
    const common={captureId,pid,sequence:index+1,raw:line};
    if(js)events.push({...common,stage:js[1],operationId:js[2],...(js[3]?{commitSequence:Number(js[3])}:{})});
    else if(marker)events.push({...common,stage:'native-marker',operationId:marker[2],marker:marker[1]});
    else if(fabric)events.push({...common,stage:'fabric-event',operationId:fabric[1],viewId:Number(fabric[2])});
  }
  assert.ok(committed.commitSequence > beforeCommit.commitSequence, '提交序号未前进');
  assert.equal(events.find(row=>row.stage==='render-commit')?.commitSequence,committed.commitSequence,'UI与日志提交序号不符');
  evidence.events=events;
  evidence.causal=correlateRnNativeFabricCausal({events});
  evidence.trigger=trigger; evidence.pid=pid; evidence.captureId=captureId;
  await fs.writeFile(path.join(workspace,'events.json'),JSON.stringify({events},null,2));
  await fs.writeFile(path.join(workspace,'logcat.txt'),logs);
  await fs.writeFile(path.join(workspace,'ui-after.xml'),xml);
  assert.equal(evidence.causal.status,'passed',JSON.stringify(evidence.causal));
  // long: 用正式只读logcat任务再次取得同一操作，验证Agent无需手工解析或复制事件。
  const context=await createContext({workspace:path.join(workspace,'mcp-work'),allowedRoots:[workspace],disabled:true}),jobs=[];
  try {
    const capture=await completeJob(context,device(context,{action:'logcat',serial,pid,packageName,captureProfile:'rn-owned-v2',limit:500}),jobs);
    const linked=await completeJob(context,framework(context,{action:'correlate',profile:'react-native',sourceJobId:capture.job.id,operationId:committed.operationId}),jobs);
    assert.equal(linked.value.status,'passed',JSON.stringify(linked.value.reasons));evidence.mcpCorrelation={sourceJobId:capture.job.id,jobId:linked.job.id,result:linked.value,jobs};
  }finally{evidence.mcpCleanup=await context.close();assert.equal(evidence.mcpCleanup.closed,true);}
  evidence.cxx={passed:true};evidence.fabric={passed:true};evidence.passed=true;
  console.log(JSON.stringify({passed:true,pid,operationId:committed.operationId,events:events.length}));

} catch (error) {
  await fs.mkdir(workspace, { recursive: true });
  evidence.error = String(error?.stack || error);
  await fs.writeFile(path.join(workspace, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  throw error;
} finally {
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  await adb(['shell', 'am', 'force-stop', packageName]).catch(() => {});
}
