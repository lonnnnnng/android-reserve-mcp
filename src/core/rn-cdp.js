import { validProcessIdentity } from './process-identity.js';
import { windowBounds } from './logcat-window.js';
function decodeXml(value) {
  return String(value || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
}

function comparableUrl(value) {
  try { const url = new URL(value); if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.hostname = '__local__'; return url.toString(); } catch { return value; }
}

export function selectRnInspectorPage(pages, packageName) {
  if (!Array.isArray(pages)) throw new Error('RN inspector页面列表无效');
  const matches = pages.filter(page => {
    if (page?.appId !== packageName || page?.type !== 'node' || typeof page.webSocketDebuggerUrl !== 'string') return false;
    try {
      const url = new URL(page.webSocketDebuggerUrl);
      return url.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/inspector/debug' && url.searchParams.has('device') && url.searchParams.has('page');
    } catch {
      return false;
    }
  });
  if (matches.length !== 1) throw new Error(`RN inspector页面必须唯一匹配，实际${matches.length}个`);
  const page = matches[0], url = new URL(page.webSocketDebuggerUrl);
  return { id: String(page.id || ''), title: String(page.title || '').slice(0, 512), description: String(page.description || '').slice(0, 1024), appId: packageName, type: 'node', deviceName: String(page.deviceName || '').slice(0, 256), webSocketDebuggerUrl: url.toString(), capabilities: page.reactNative?.capabilities || {} };
}

export function parseJsCallerStack(value, functionName = 'rejectPromise') {
  const stack = decodeXml(value);
  const pattern = new RegExp(`at ${functionName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')} \\((.+?):(\\d+):(\\d+)\\)`);
  const match = stack.match(pattern);
  if (!match) return { raw: stack.slice(0, 8192), frame: null };
  return { raw: stack.slice(0, 8192), frame: { functionName, url: match[1].slice(0, 8192), lineNumber: Number(match[2]), columnNumber: Number(match[3]) } };
}

export function correlateRnInspector({ page, scriptParsed, stack, functionName = 'rejectPromise' }) {
  const parsed = parseJsCallerStack(stack, functionName);
  const scriptUrl = decodeXml(scriptParsed?.url || '');
  const sameBundle = !!parsed.frame && !!scriptParsed?.scriptId && comparableUrl(scriptUrl) === comparableUrl(parsed.frame.url);
  return { status: sameBundle ? 'passed' : 'partial', mechanism: 'same-cdp-script-url-and-fixture-js-stack', scriptId: scriptParsed?.scriptId ? String(scriptParsed.scriptId) : null, scriptUrl, jsFrame: parsed.frame, sameBundle, limitation: '只证明可修改debug fixture的CDP bundle与主动保存的JS stack同源；不证明任意第三方APK自动注入或Java业务身份' };
}

export function classifyRnThirdPartyTarget({ page, scriptCount = 0, debuggable = null }) {
  if (!page) return { status: 'unsupported', reason: 'rn-inspector-not-open', injection: { attempted: false, policy: 'fail-closed' }, limitation: '目标未开放Metro inspector，MCP不启用静默注入' };
  const bridgeless = /Bridgeless|C\+\+ connection/i.test(String(page.description || ''));
  if (!bridgeless) return { status: 'partial', reason: 'rn-architecture-unclassified', scriptCount, injection: { attempted: false, policy: 'debug-session-only' }, limitation: '页面可连接但未证明新架构Cxx/Fabric；不推断JSI/Fabric因果' };
  return { status: scriptCount === 1 && debuggable !== false ? 'open-debug-session' : 'partial', reason: 'open-rn-debug-inspector', scriptCount, bridgeless, injection: { attempted: false, policy: 'debug-session-only' }, limitation: '只证明目标自行开放的debug inspector可读；不代表任意第三方APK自动注入或完整原生因果' };
}

// long: 仅同一采集窗口中按相同操作ID串联原始分层事件；旧两段汇总缺少中间证据时不再通过。
export function correlateRnNativeFabricCausal(input = {}) {
  const events = input.events, reasons = [], chain = [];
  const fail = reason => { if (!reasons.includes(reason)) reasons.push(reason); };
  const stages = ['jsi-call', 'native-marker', 'native-echo', 'fabric-event', 'fabric-ack', 'render-commit'];
  if (!Array.isArray(events) || events.length !== stages.length) return { status: 'partial', partial: true, reasons: ['explicit-stage-events-required'], chain, contract: 'rn-owned-v2' };
  const first = events[0] || {}, operationId = first.operationId;
  if (!/^rn-operation-[1-9][0-9]{0,9}$/.test(operationId || '') || Number(operationId.slice(13)) >= 1073741824) fail('operation-id-invalid');
  if (!/^[A-Za-z0-9][A-Za-z0-9:._-]{2,199}$/.test(first.captureId || '') || !Number.isSafeInteger(first.pid) || first.pid < 1) fail('capture-or-process-missing');
  let previous = -1;
  for (let i = 0; i < events.length; i++) {
    const row = events[i];
    if (!row || row.stage !== stages[i]) { fail('missing-duplicate-or-out-of-order-stage'); continue; }
    if (row.operationId !== operationId) fail('operation-id-mismatch');
    if (row.captureId !== first.captureId || row.pid !== first.pid) fail('mixed-capture-or-process');
    if (!Number.isSafeInteger(row.sequence) || row.sequence <= previous) fail('event-sequence-invalid');
    previous = row.sequence;
    if (row.partial) fail('capture-incomplete');
    if (row.stage === 'native-marker' && row.marker !== 'RN_NATIVE_MARKER:' + operationId) fail('native-marker-mismatch');
    if (row.stage === 'fabric-event' && (!Number.isSafeInteger(row.viewId) || row.viewId < 1)) fail('fabric-view-missing');
    if (row.stage === 'render-commit' && (!Number.isSafeInteger(row.commitSequence) || row.commitSequence <= 0)) fail('render-commit-missing');
    if (i) chain.push({ from: stages[i - 1], to: row.stage, operationId, fromSequence: events[i - 1]?.sequence, toSequence: row.sequence });
  }
  return { status: reasons.length ? 'partial' : 'passed', partial: reasons.length > 0, contract: 'rn-owned-v2', reasons,
    scope: { captureId: first.captureId, pid: first.pid }, operationId, chain: reasons.length ? [] : chain,
    limitation: '仅校验自有fixture单次操作的JSI回显、Fabric原生属性事件、JS回执与提交证据；不推断第三方因果或任意Fabric内部图' };
}

export function parseRnLogcatCapture(value,{operationId,captureId}) {
  const reasons=[],events=[],fail=reason=>{if(!reasons.includes(reason))reasons.push(reason);};
  if(!/^rn-operation-[1-9][0-9]{0,9}$/.test(operationId||''))throw new Error('RN必须指定合法operationId');
  const capture=value?.capture;
  if(!['rn-owned-v2','rn-owned-v3'].includes(capture?.profile)||capture.packageName!=='com.facebook.react.uiapp'||capture.format!=='threadtime'||!Number.isSafeInteger(capture.pid)||capture.pid<1||typeof value?.stdout!=='string')throw new Error('来源不是固定格式的RN logcat采集');
  if (!validProcessIdentity(capture.processIdentity) || capture.processIdentity.pid !== capture.pid || capture.processIdentity.serial !== value.serial || capture.processIdentity.packageName !== capture.packageName) fail('logcat-process-identity-unverified');
  // long: 旧格式缓冲日志没有逐行代次证据，当前进程身份不能认证这些历史记录。
  let bounds;
  if (capture.profile === 'rn-owned-v2') fail('logcat-buffer-ownership-unverified');
  else { bounds = windowBounds(value); bounds.reasons.forEach(fail); }
  if(value.code!==0||value.truncated!==false||value.timedOut||value.canceled||value.exitSignal)fail('logcat-capture-incomplete');
  // long: PID和tag从原始threadtime行核对，不将调用方给的PID覆盖到来源不明的文本上。
  for(const [index,line]of value.stdout.split('\n').entries()) {
    // long: 窗口外即使PID和业务ID相同也只是历史上下文；保留原始行号供复核，不把它纳入本次链。
    if (bounds && (bounds.reasons.length || index <= bounds.begin || index >= bounds.end)) continue;
    if(![...line.matchAll(/\brn-operation-\d+\b/g)].some(match=>match[0]===operationId))continue;
    const row=/^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+(\d+)\s+(\d+)\s+[VDIWEF]\s+([^:]+):\s*(.*)$/.exec(line);
    if(!row){fail('logcat-line-format');continue;}
    const [,pid,,rawTag,message]=row,tag=rawTag.trim();
    const js=/^RN_CHAIN_STAGE (jsi-call|native-echo|fabric-ack|render-commit) (rn-operation-\d+)(?: sequence=(\d+))?$/.exec(message);
    const native=/^native-marker=(RN_NATIVE_MARKER:(rn-operation-\d+))$/.exec(message),fabric=/^fabric-operation=(rn-operation-\d+) view=(\d+)$/.exec(message);
    const selectedId=js?.[2]||native?.[2]||fabric?.[1];
    if(selectedId!==operationId){fail('logcat-unrecognized-operation-line');continue;}
    if(Number(pid)!==capture.pid||tag!==(js?'ReactNativeJS':native?'RNReserveCausal':'RNReserveFabric'))fail('logcat-pid-or-tag');
    const common={captureId,pid:Number(pid),operationId,sequence:index+1};
    events.push(js?{...common,stage:js[1],...(js[3]?{commitSequence:Number(js[3])}:{})}:native?{...common,stage:'native-marker',marker:native[1]}:{...common,stage:'fabric-event',viewId:Number(fabric[2])});
  }
  return {events,reasons};
}
