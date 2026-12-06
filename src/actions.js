import { bundledRecipes } from './core/recipes.js';
import { logcatWindow } from './core/logcat-window.js';
import { readUtf8Page, readArtifactPage } from './core/utf8-page.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Paths, within } from './core/paths.js';
import { Jobs } from './core/jobs.js';
import { Backend, jadxEngine } from './core/backend.js';
import { run, tool, locate, checked } from './core/process.js';
import { NativeTargets } from './core/native.js';
export { artifact, script } from './analysis.js';
export { framework } from './core/engines.js';
import { engineCatalog } from './core/engines.js';
import { runtimeScript, nativeTraceScript, validateNativeHook } from './core/frida-scripts.js';
import { VERSION } from './version.js';
import { compileJavaAgent, validateJavaGroup } from './core/java-agent.js';
import { monoTraceScript } from './core/mono-agent.js';
import { assertJavaCompatibility } from '../helpers/java-compatibility.js';
import { withDeadline } from './core/deadline.js';
import { deepDiagnostics } from './core/diagnostics.js';
import { rawDexQuery } from './core/dex-query.js';
import { observePlan } from './core/observe-plan.js';
import { prepareJavaCompatibility } from './core/java-profile.js';
import { deviceAdb, readProcessIdentity, readBootId, sameProcess, identityError, validPackage } from './core/process-identity.js';
import { WebViews } from './core/webview.js';
import { kotlinMetadata } from './core/kotlin.js';
export { webview } from './core/webview.js';
export { packages } from './core/packages.js';
export { managed } from './core/managed.js';
export { evidence } from './core/evidence.js';

const helper = fileURLToPath(new URL('../helpers/static.py', import.meta.url));
const viewEventsHelper = fileURLToPath(new URL('../helpers/view-events.py', import.meta.url));
const skillNames = ['apk-reverse', 'mobile-reverse', 'ida-reverse', 'protocol-reverse'];
const text = value => JSON.stringify(value, null, 2);
const required = (value, name) => { if (value === undefined || value === '') throw new Error(`必须提供 ${name}`); return value; };

export async function createContext(options = {}) {
  const paths = await Paths.create(options.allowedRoots || [process.cwd()], options.workspace || path.join(os.homedir(), '.local/share/android-reserve-mcp'));
  const jobs = new Jobs(paths.workspace, { closeTimeoutMs: options.jobCloseTimeoutMs || 10000 }); await jobs.init();
  const adb = options.adb || deviceAdb;
  return { paths, jobs, adb, processIdentity: (args, signal) => readProcessIdentity(adb, args, signal), bootIdentity: (args, signal) => readBootId(adb, args, signal), sessionIdentities: new Map(), blockedSessions: new Set(), backend: options.backend || new Backend(options), webviews: options.webviews || new WebViews(options.adb, paths.workspace), nativeTargets: new NativeTargets(options.nativeFactory || (() => new Backend({ ...options, nativeEngine: true }))), sessions: new Set(), sessionTargets: new Map(), scripts: new Map(), javaObservers: new Map(), javaBridgeRoot: options.javaBridgeRoot, compileJava: options.javaCompiler || ((args, dir, signal) => compileJavaAgent(args, dir, signal, { bridgeRoot: options.javaBridgeRoot })),
    skillRoots: options.skillRoots || [path.join(os.homedir(), '.config/opencode/skills')],
    logcatWindows: new Map(),
    async close() {
      if (this.closing) return this.closing;
      this.closing = (async () => {
        const timeoutMs = options.cleanupTimeoutMs || 5000, errors = [];
        const attempt = async (label, operation) => {
          try { return await withDeadline(operation, { timeoutMs, label }); }
          catch (error) { errors.push({ stage: label, error: String(error.message).slice(0, 500) }); }
        };
        const shutdownFile = path.join(paths.workspace, 'shutdown-' + jobs.instanceId + '.json');
        const saveShutdown = async record => {
          await fs.writeFile(shutdownFile + '.tmp', JSON.stringify(record, null, 2), { mode: 0o600 });
          await fs.rename(shutdownFile + '.tmp', shutdownFile);
        };
        // long: SIGKILL可能发生在清理中间；先记录未完成状态和拥有者，再写终态，不能只在失败后才尝试留账本。
        await attempt('保存退出开始状态', () => saveShutdown({ closed: false, state: 'closing',
          unresolvedFridaSessions: [...this.sessions], unresolvedNativeTargets: [...this.nativeTargets.targets.keys()],
          unconfirmedObservers: [...this.javaObservers].map(([sessionId, observer]) => ({ sessionId, scriptId: observer.scriptId, state: observer.state })) }));
        const taskCleanup = await jobs.close();
        this.logcatWindows.clear();
        await Promise.all([
          attempt('WebView清理', () => this.webviews.close()),
          attempt('Native清理', () => this.nativeTargets.close({ timeoutMs })),
          ...[...this.sessions].map(id => attempt('Frida会话清理', async signal => {
            await this.backend.call('close_frida_session', { session_id: id }, signal, { timeoutMs });
            this.sessions.delete(id); this.sessionIdentities.delete(id); this.blockedSessions.delete(id); this.sessionTargets.delete(id); this.scripts.delete(id); this.javaObservers.delete(id);
          })),
        ]);
        await attempt('REA退出', () => this.backend.close());
        const report = { closed: taskCleanup.closed && !errors.length, state: 'finished', tasks: taskCleanup, errors,
          unresolvedFridaSessions: [...this.sessions], unresolvedNativeTargets: [...this.nativeTargets.targets.keys()],
          unresolvedBackendConnections: [...(this.backend.connections || [])].map(connection => ({ pid: connection.pid ?? connection.transport?.pid, cleanupError: connection.cleanupError || null })),
          unconfirmedObservers: [...this.javaObservers].map(([sessionId, observer]) => ({ sessionId, scriptId: observer.scriptId, state: observer.state })) };
        // long: 退出期限结束不等于设备清理成功；持久化未确认的会话，供下一次启动核对，不自动接管或再次注入。
        await attempt('保存退出终态', () => saveShutdown(report));
        report.closed = taskCleanup.closed && !errors.length;
        if (!report.closed) process.stderr.write('退出清理未全部确认，请检查 ' + path.basename(shutdownFile) + ' 与 webview-forwards.jsonl\n');
        return report;
      })();
      return this.closing;
    } };
}

async function python(command, file, signal) {
  return JSON.parse(checked(await run(await tool('python3'), [helper, command, file], { signal }), command).stdout);
}

export async function doctor(context, args = {}) {
  const dependencies = {};
  for (const name of ['python3', 'java', 'javac', 'npx', 'jadx', 'apktool', 'adb', 'apkanalyzer', 'apksigner', 'zipalign', 'aapt2', 'd8', 'readelf', 'rg', 'frida']) {
    const executable = await locate(name);
    dependencies[name] = { available: !!executable, executable };
  }
  const engineRoot=path.join(os.homedir(),'.local/share/android-reserve-mcp/engines');
  const dependency=async file=>({path:file,absolute:path.isAbsolute(file),exists:path.isAbsolute(file)&&await fs.stat(file).then(s=>s.isFile()).catch(()=>false),validation:'path-only'});
  // long: 可选解析器必须独立报告，不能因基础Java/Python可用就让用户误以为store压缩或Kotlin依赖已齐全。
  const kotlinHome=process.env.ANDROID_RESERVE_KOTLIN_HOME||path.join(engineRoot,'kotlin');
  const analysisDependencies={
    bundletool:await dependency(process.env.ANDROID_RESERVE_BUNDLETOOL||path.join(engineRoot,'bundletool-all-1.18.3.jar')),
    kotlin:await Promise.all(['kotlin-metadata-jvm-2.3.21.jar','kotlin-stdlib-2.3.21.jar'].map(name=>dependency(path.join(kotlinHome,name)))),
    managedPython:await dependency(process.env.ANDROID_RESERVE_MANAGED_PYTHON||path.join(engineRoot,'managed-env/bin/python')),
    compressionModules:'未导入验证；LZ4/Zstd提取需要所选Python中的lz4与zstandard',
    webview:'需要ADB与目标已开放的WebView调试socket；此检查不连接设备',
  };
  const report = { workspace: context.paths.workspace, allowedRoots: context.paths.roots, dependencies, analysisDependencies,
    optionalEngines: await engineCatalog(),
    rea: { enabled: !context.backend.disabled, package: context.backend.packageName, started: !!context.backend.client, jadxEngine: await jadxEngine(), validation: '仅检查文件与路径；未启动后端、加载 Frida Node binding 或连接设备' },
    devicePolicy: '设备操作必须显式 serial/device_id，不自动选择手机或启动模拟器',
    server: 'android-reserve-mcp', version: VERSION };
  if (!args.deep) return report;
  return context.jobs.start('依赖深度检查', async (signal, dir) => {
    const deep = await deepDiagnostics(context, dir, signal, (args.timeoutSeconds || 90) * 1000);
    return { ...report, deep, partial: deep.partial };
  });
}

export async function apk(context, args) {
  const input = await context.paths.input(args.path);
  return context.jobs.start(`APK ${args.action}`, async (signal, dir) => {
    if (args.action === 'inspect') return python('apk', input, signal);
    if (args.action === 'signature') {
      return checked(await run(await tool('apksigner'), ['verify', '--verbose', '--print-certs', input], { signal }), '签名验证');
    }
    let xml = input;
    if (!input.endsWith('.xml')) {
      const result = checked(await run(await tool('apkanalyzer'), ['manifest', 'print', input], { signal, timeoutMs: 90000 }), 'Manifest 解码');
      if (result.truncated) throw new Error('Manifest 输出超过读取预算');
      xml = path.join(dir, 'AndroidManifest.xml'); await fs.writeFile(xml, result.stdout);
    }
    return python('manifest', xml, signal);
  });
}

export async function decode(context, args) {
  const input = await context.paths.input(args.path);
  const engines = args.engine === 'both' ? ['jadx', 'apktool'] : [args.engine];
  const commands = Object.fromEntries(await Promise.all(engines.map(async name => [name, await tool(name)])));
  return context.jobs.start(`解包 ${path.basename(input)}`, async (signal, dir) => {
    const results = [];
    for (const engine of engines) {
      if (signal.aborted) throw new Error('任务已取消');
      const output = path.join(dir, engine === 'jadx' ? 'java' : 'resources');
      const parameters = engine === 'jadx' ? ['--no-res', '--show-bad-code', '-j', '2', '-d', output, input] : ['d', input, '-o', output];
      const result = await run(commands[engine], parameters, { signal, timeoutMs: (args.timeoutSeconds || 300) * 1000 });
      await fs.writeFile(path.join(dir, `${engine}.log`), result.stdout + '\n' + result.stderr);
      results.push({ engine, code: result.code, timedOut: result.timedOut, canceled: result.canceled, truncated: result.truncated, output: path.basename(output), log: engine + '.log' });
    }
    // long: JADX 对部分坏方法可能非零退出但仍产出可读源码，必须把部分成功和全部成功区分开。
    if (results.every(r => r.code !== 0)) throw new Error('所有解包阶段均失败，请分页读取任务日志');
    return { input, stages: results, partial: results.some(r => r.code !== 0) };
  });
}

export async function dex(context, args) {
  if (args.action === 'observe-plan') return observePlan(context,args);
  if (args.action === 'kotlin') return kotlinMetadata(context, args);
  if (args.methodId || args.descriptor || args.definitionId || args.packageJobId || args.mappingPath || args.members || args.includeSource) return rawDexQuery(context, args);
  const input = await context.paths.input(args.path, { directory: null });
  if ((await fs.stat(input)).isDirectory() || input.toLowerCase().endsWith('.apks')) return rawDexQuery(context, args);
  const names = { classes: 'search_android_classes', class: 'inspect_android_class', method: 'inspect_android_method', references: 'trace_android_references' };
  const parameters = { path: input };
  if (args.action === 'classes') parameters.query = args.query || '';
  else parameters.class_name = required(args.className, 'className');
  if (args.action === 'method') parameters.method_name = required(args.methodName, 'methodName');
  if (args.action === 'references' && args.methodName) parameters.method_name = args.methodName;
  if (args.overloadIndex !== undefined) parameters.overload_index = args.overloadIndex;
  if (args.mappingPath) {
    if (!['class', 'method'].includes(args.action)) throw new Error('mappingPath仅用于class/method');
    parameters.mapping_path = await context.paths.input(args.mappingPath);
  }
  return context.jobs.start(`DEX ${args.action}`, signal => context.backend.call(names[args.action], parameters, signal));
}

export async function search(context, args) {
  const directory = await context.paths.input(args.directory, { directory: true });
  return context.jobs.start('源码文本检索', async signal => {
    const parameters = ['--json', '--max-count', '30', '--max-filesize', '2M'];
    if (!args.regex) parameters.push('--fixed-strings');
    parameters.push('--', args.query, directory);
    const result = await run(await tool('rg'), parameters, { signal, timeoutMs: 30000, maxBytes: 1024 * 1024 });
    if (![0, 1].includes(result.code)) checked(result, '文本检索');
    const matches = [];
    for (const line of result.stdout.split('\n')) {
      try { const row = JSON.parse(line); if (row.type === 'match') matches.push({ file: row.data.path.text, line: row.data.line_number, text: row.data.lines.text.slice(0, 1000) }); } catch {}
    }
    const offset = args.offset || 0, limit = args.limit || 30;
    return { kind: 'text-search-not-dex-xref', matches: matches.slice(offset, offset + limit), offset, nextOffset: matches.length > offset + limit ? offset + limit : null, captureTruncated: result.truncated };
  });
}

export async function resources(context, args) {
  if(args.action==='view-events'){
    const input=await context.paths.input(args.path,{directory:null});
    return context.jobs.start('View onClick声明扫描',async(signal,dir)=>{
      let decoded=input;
      if((await fs.stat(input)).isFile()){
        decoded=path.join(dir,'decoded');
        const result=await run(await tool('apktool'),['d','--no-src',input,'-o',decoded],{signal,timeoutMs:300000});
        await fs.writeFile(path.join(dir,'apktool.log'),result.stdout+'\n'+result.stderr);checked(result,'布局资源解码');
      }
      const report=JSON.parse(checked(await run(await tool('python3'),[viewEventsHelper,decoded,args.className||''],{signal,maxBytes:512*1024}),'View布局候选扫描').stdout);
      await fs.writeFile(path.join(dir,'layout-events.json'),JSON.stringify(report,null,2));
      return {...report,report:'layout-events.json'};
    });
  }
  const input = await context.paths.input(args.path);
  const parameters = { path: input, include_strings: true, string_offset: args.offset || 0, string_limit: args.limit || 50, max_total_strings: 500, string_tables_only: true, decode_timeout_ms: 300000 };
  if (args.locale) parameters.locale = args.locale;
  return context.jobs.start('Android 资源与字符串', signal => context.backend.call('decode_android_resources', parameters, signal));
}

export async function native(context, args) {
  if (args.action === 'providers') return context.jobs.start('Native provider状态', signal => context.nativeTargets.providers(signal));
  const sessionActions = { functions: 'list_procedures', function: 'analyze_function', references: 'procedure_references', callers: 'procedure_callers', callees: 'procedure_callees', status: 'binary_session' };
  if (args.action === 'close') {
    required(args.targetId, 'targetId');
    return context.jobs.start('关闭Native目标', () => context.nativeTargets.closeTarget(args.targetId));
  }
  if (sessionActions[args.action]) {
    required(args.targetId, 'targetId');
    const parameters = { detail: 'complete' };
    if (['function', 'references', 'callers', 'callees'].includes(args.action)) parameters.procedure = required(args.procedure, 'procedure');
    if (args.action === 'references') parameters.direction = args.direction || 'incoming';
    return context.jobs.start(`Native ${args.action}`, signal => context.nativeTargets.use(args.targetId, entry => entry.backend.call(sessionActions[args.action], parameters, signal)));
  }
  const input = await context.paths.input(args.path);
  if (args.action === 'open') {
    const header = await python('elf', input);
    return context.jobs.start('打开Native目标', async signal => ({ ...await context.nativeTargets.open(input, args.provider, signal), header }));
  }
  if (['go', 'rust'].includes(args.action)) return context.jobs.start(`Native ${args.action}元数据`, signal => context.backend.call(args.action === 'go' ? 'inspect_go_binary' : 'inspect_rust_binary', { path: input, detail: 'complete' }, signal));
  return context.jobs.start(`Native ${args.action}`, async signal => {
    if (args.action === 'jni') {
      const parameters = { path: input };
      if (args.className) parameters.class_name = args.className;
      return context.backend.call('inspect_android_jni_bindings', parameters, signal);
    }
    const header = await python('elf', input, signal);
    const executable = await locate('readelf');
    const details = executable ? checked(await run(executable, ['-h', '-d', '--dyn-syms', input], { signal }), 'ELF 信息') : null;
    return { header, details, limitation: '提供 ELF 头、依赖、动态符号；不把符号摘要当作反编译或跨函数数据流分析' };
  });
}

export async function device(context, args) {
  if (['logcat-start','logcat-stop'].includes(args.action)) return logcatWindow(context, args);
  if (args.sessionId || args.allowLogMarker !== undefined) throw new Error('sessionId/allowLogMarker仅用于新鲜日志窗口');
  let parameters;
  if(args.captureProfile && (args.action!=='logcat'||args.captureProfile!=='rn-owned-v2'||!Number.isSafeInteger(args.pid)||args.pid<1||!/^com\.facebook\.react\.uiapp$/.test(args.packageName||'')))throw new Error('RN采集需要明确自有RNTester packageName与pid，仅支持logcat');
  if (args.action === 'list') parameters = ['devices', '-l'];
  else {
    const serial = required(args.serial, 'serial');
    if (!/^[A-Za-z0-9._:]+(?:-[A-Za-z0-9._:]+)*$/.test(serial) || serial.startsWith('-')) throw new Error('无效设备序列号');
    const actions = { inspect: ['shell', 'getprop'], packages: ['shell', 'pm', 'list', 'packages'], processes: ['shell', 'ps', '-A'], logcat: ['logcat', '-d', '-t', String(args.limit || 100)] };
    parameters = ['-s', serial, ...actions[args.action]];
    if(args.action==='logcat'&&args.pid)parameters.push('--pid='+args.pid);
    if(args.captureProfile)parameters.push('-v','threadtime','-s','RNReserveCausal:I','RNReserveFabric:I','ReactNativeJS:I');
  }
  const executable = await tool('adb');
  return context.jobs.start(`ADB ${args.action}`, async signal => {
    const before = args.action === 'logcat' && args.pid ? await context.processIdentity(args, signal) : null;
    const result=checked(await run(executable,parameters,{signal,timeoutMs:20000,maxBytes:512000}),'ADB 只读观测');
    if (before && !sameProcess(before, await context.processIdentity(args, signal))) throw identityError('logcat采集期间进程身份改变');
    return {serial:args.serial,...result,processIdentity:before,...(before?{logOwnership:'unverified-buffer',identityCoverage:'current-process-before-and-after-capture-only'}:{}),...(args.captureProfile?{partial:true,capture:{profile:args.captureProfile,pid:args.pid,packageName:args.packageName,format:'threadtime',processIdentity:before,logOwnership:'unverified-buffer'},limitation:'身份仅证明采集时的进程；缓冲日志可能来自同PID前代，不能据此证明日志归属'}:{})};
  });
}

function structured(result) {
  if (result.structuredContent) return result.structuredContent;
  for (const entry of result.content || []) if (entry.type === 'text') { try { return JSON.parse(entry.text); } catch {} }
  return result;
}

export async function frida(context, args) {
  const names = { devices: 'list_frida_devices', processes: 'list_frida_processes', attach: 'start_frida_session', spawn: 'start_frida_session', load: 'load_frida_script', runtime: 'load_frida_script', 'trace-native': 'load_frida_script', 'java-methods': 'load_frida_script', 'java-loaders': 'load_frida_script', 'trace-java': 'load_frida_script', 'trace-java-group': 'load_frida_script', 'trace-jni': 'load_frida_script', unload: 'unload_frida_script', resume: 'resume_frida_session', status: 'frida_session_status', close: 'close_frida_session' };
  const monoAction = args.action === 'trace-mono';
  const javaAction = ['java-methods', 'java-loaders', 'trace-java', 'trace-java-group', 'trace-jni'].includes(args.action);
  const observerAction = javaAction || monoAction;
  const parameters = {};
  if (['processes', 'attach', 'spawn'].includes(args.action)) {
    parameters.device_id = required(args.deviceId, 'deviceId');
    if (parameters.device_id === 'local') throw new Error('Android 观测不接受宿主机 local，请明确 Android deviceId');
  }
  if (args.action === 'attach') { parameters.mode = 'attach'; parameters.pid = required(args.pid, 'pid'); }
  if (args.action === 'spawn') { parameters.mode = 'spawn'; parameters.program = required(args.packageName, 'packageName'); validPackage(parameters.program); }
  if (['attach', 'spawn'].includes(args.action)) parameters.capture_limits = { session_bytes: 1048576, message_type_bytes: 32768, message_text_bytes: 8192, json_nodes: 2000, json_depth: 20 };
  if (['load', 'runtime', 'trace-native', 'java-methods', 'java-loaders', 'trace-java', 'trace-java-group', 'trace-jni', 'trace-mono', 'unload', 'resume', 'status', 'close'].includes(args.action)) {
    parameters.session_id = required(args.sessionId, 'sessionId');
    if (!context.sessions.has(parameters.session_id)) throw new Error('仅能操作本服务器创建的 Frida 会话');
  }
  if (['java-methods', 'trace-java'].includes(args.action)) { required(args.className, 'className'); required(args.methodName, 'methodName'); }
  if (args.action === 'trace-java' && !Array.isArray(args.argumentTypes)) throw new Error('trace-java必须显式argumentTypes，空参数使用[]；先java-methods读取实际重载');
  if (args.action === 'trace-java-group') validateJavaGroup(args);
  const compatibilityProfile = javaAction ? await prepareJavaCompatibility(context, args) : undefined;
  assertJavaCompatibility(args, compatibilityProfile);
  if (compatibilityProfile) args = { ...args, _compatibilityProfile: compatibilityProfile };
  if (args.action === 'trace-java') for (const hook of args.nativeHooks || []) validateNativeHook(hook);
  if (args.action === 'unload') {
    parameters.script_id = required(args.scriptId, 'scriptId');
    if (!context.scripts.get(args.sessionId)?.has(args.scriptId)) throw new Error('scriptId不属于本服务该会话');
  }
  if (args.action === 'load') { parameters.source_kind = 'file'; parameters.path = await context.paths.input(required(args.scriptPath, 'scriptPath')); }
  if (monoAction) names['trace-mono'] = 'load_frida_script';
  const generated = args.action === 'runtime' ? runtimeScript() : args.action === 'trace-native' ? nativeTraceScript(args) : monoAction ? monoTraceScript({ ...args, traceId: randomUUID() }) : null;
  let reservation;
  if (args.action === 'close' && ['queued', 'compiling', 'loading'].includes(context.javaObservers.get(args.sessionId)?.state)) throw new Error('Java observer正在排队或注入，请先取消并等待该任务结束，再close会话');
  if (observerAction) {
    const targetKey = context.sessionTargets.get(args.sessionId);
    if (!targetKey) throw new Error('会话缺少设备/PID身份，请close后重新attach或spawn');
    // long: 独立bridge无法识别其他脚本的replacement；同设备/PID的多会话也必须共用一份观测所有权。
    if ([...context.javaObservers.values()].some(observer => observer.targetKey === targetKey)) throw new Error('该进程已有Java/JNI/Mono observer，请先unload其scriptId或close所属会话，避免覆盖已有hook');
    reservation = { scriptId: null, state: 'queued', targetKey }; context.javaObservers.set(args.sessionId, reservation);
  }
  const releaseReservation = () => { if (reservation && context.javaObservers.get(args.sessionId) === reservation) context.javaObservers.delete(args.sessionId); };
  try { return await context.jobs.start(`Frida ${args.action}`, async (signal, dir) => {
    let loadedId, createdId, managedFailure = false;
    const targetArgs = { serial: args.deviceId, pid: args.pid, packageName: args.packageName, rootRead: args.rootRead };
    const verifySession = async () => {
      const saved = context.sessionIdentities.get(args.sessionId);
      if (!saved || context.blockedSessions.has(args.sessionId)) throw identityError('会话进程身份未确认，请close后重新建立');
      let current;
      try { current = await context.processIdentity(saved.args, signal); } catch(error) { if(error.identityMismatch) context.blockedSessions.add(args.sessionId); throw error; }
      if (!sameProcess(current, saved.identity)) { context.blockedSessions.add(args.sessionId); throw identityError('Frida进程已重启或PID已复用，请close会话'); }
      return current;
    };
    let before, boot;

    try {
    if (args.action === 'attach') before = await context.processIdentity(targetArgs, signal);
    if (args.action === 'spawn') boot = await context.bootIdentity(targetArgs, signal);
    if (args.sessionId && args.action !== 'close') await verifySession();
    if (generated) {
      parameters.source_kind = 'file'; parameters.path = path.join(dir, 'observer.js');
      await fs.writeFile(parameters.path, generated);
    }
    if (javaAction) {
      if (reservation) reservation.state = 'compiling';
      parameters.source_kind = 'file'; parameters.path = await context.compileJava(args, dir, signal);
      if (signal.aborted) throw new Error('Java observer任务已取消，未继续注入');
      if (!context.sessions.has(args.sessionId)) throw new Error('Frida会话已关闭，未继续注入');
    }
    if (args.sessionId && args.action !== 'close') await verifySession();
    if (signal.aborted) throw new Error('Frida任务在派发前已取消');
    if (reservation && observerAction) reservation.state = 'loading';
    const mutation = ['attach','spawn','load','runtime','trace-native','java-methods','java-loaders','trace-java','trace-java-group','trace-jni','trace-mono','unload','resume','close'].includes(args.action);
    // long: 副作用一旦派发，用户取消不能丢掉回包中的资源ID；独立期限收取结果后再决定回收。
    const result = mutation
      ? await withDeadline(dispatchSignal => context.backend.call(names[args.action], parameters, dispatchSignal), {timeoutMs:60000,label:'Frida副作用回执'})
      : await context.backend.call(names[args.action], parameters, signal);
    const record = structured(result), observation = record.normalized_result || record;
    if (args.action === 'unload') {
      context.scripts.get(args.sessionId).delete(args.scriptId);
      if (context.javaObservers.get(args.sessionId)?.scriptId === args.scriptId) context.javaObservers.delete(args.sessionId);
    }
    if (args.action === 'close') { context.sessions.delete(parameters.session_id); context.sessionIdentities.delete(args.sessionId); context.blockedSessions.delete(args.sessionId); context.sessionTargets.delete(args.sessionId); context.scripts.delete(args.sessionId); context.javaObservers.delete(args.sessionId); }
    if (names[args.action] === 'load_frida_script' && observation.script_id) {
      loadedId = observation.script_id;
      if (!context.scripts.has(args.sessionId)) context.scripts.set(args.sessionId, new Set());
      context.scripts.get(args.sessionId).add(loadedId);
      if (reservation) { reservation.scriptId = loadedId; reservation.state = 'loaded'; }
    }
    if (['attach', 'spawn'].includes(args.action)) {
      createdId = observation.session_id;
      if (!createdId) throw new Error('后端未返回 session_id，无法登记会话');
      context.sessions.add(createdId); context.blockedSessions.add(createdId);
      if (observation.state === 'detached') throw identityError('Frida会话已分离');
      if (observation.device_id !== args.deviceId || !Number.isSafeInteger(observation.pid) || observation.pid < 1 || (args.action === 'attach' && observation.pid !== args.pid)) throw identityError('后端返回的设备/PID身份不匹配');
      const identity = await context.processIdentity({ ...targetArgs, pid: observation.pid }, signal);
      if ((before && !sameProcess(before, identity)) || (boot && boot !== identity.bootId)) throw identityError('Frida建立期间进程或设备已重启');
      const verified = structured(await context.backend.call('frida_session_status', {session_id:createdId}, signal));
      const currentSession = verified.normalized_result || verified;
      if (currentSession.state === 'detached' || currentSession.pid !== identity.pid || currentSession.device_id !== identity.serial) throw identityError('Frida建立后会话身份无法确认');
      if (!sameProcess(identity, await context.processIdentity({...targetArgs,pid:observation.pid},signal))) throw identityError('Frida建立后进程身份已改变');
      if (signal.aborted) throw new Error('Frida建立已取消');
      context.sessionIdentities.set(createdId, { identity, args: { ...targetArgs, pid: observation.pid } });
      context.sessionTargets.set(createdId, JSON.stringify([identity.serial, identity.pid]));
      context.blockedSessions.delete(createdId); result.processIdentity = identity;
    } else if (args.sessionId && !['close','unload'].includes(args.action)) {
      result.processIdentity = await verifySession();
      if (observation.pid !== undefined && observation.pid !== result.processIdentity.pid || observation.device_id !== undefined && observation.device_id !== result.processIdentity.serial) { context.blockedSessions.add(args.sessionId); throw identityError('Frida结果进程身份不匹配'); }
    }
    if (observation.state === 'detached' && !['close','unload'].includes(args.action)) {context.blockedSessions.add(args.sessionId);throw identityError('Frida会话已分离');}
    if (signal.aborted && args.action !== 'close') throw new Error('Frida任务已取消');
    if (args.action === 'status') {
      const observer = context.javaObservers.get(args.sessionId);
      const failure = observer?.scriptId && (observation.messages || []).find(message => message.script_id === observer.scriptId && (message.type === 'error' || ['java-compatibility-blocked', 'java-setup-error', 'java-setup-timeout', 'java-unavailable', 'jni-setup-error', 'jni-unavailable', 'managed-setup-error', 'native-hook-error', 'module-wait-timeout'].includes(message.payload?.event)));
      if (failure) {
        // long: spawn的Java安装会延后到resume；只处理当前脚本的晚到失败，旧脚本历史消息不能撤销新观测。
        reservation = observer; loadedId = observer.scriptId; managedFailure = true;
        const error = new Error('Java observer运行失败：' + String(failure.description || failure.payload?.description || failure.payload?.event || '查看error.json').slice(0, 800));
        error.diagnostic = result; throw error;
      }
    }
    if (generated || javaAction) {
      const failure = (observation.messages || []).find(message => (!loadedId || !message.script_id || message.script_id === loadedId) && (message.type === 'error' || ['java-compatibility-blocked', 'java-setup-error', 'java-setup-timeout', 'java-unavailable', 'jni-setup-error', 'jni-unavailable', 'managed-setup-error', 'native-hook-error'].includes(message.payload?.event)));
      if (failure) {
        const error = new Error('观测脚本加载失败：' + String(failure.description || failure.stack || failure.payload?.description || failure.payload?.event || '查看error.json').slice(0, 800));
        error.diagnostic = result; throw error;
      }
      if (!loadedId) throw new Error('后端未返回script_id，脚本注入状态不确定，请close会话');
    }
    return result;
    } catch (error) {
      // long: 后端已建立的会话不能因调用取消而丢失；独立期限按session ID清理，失败保留可close句柄。
      if (createdId) {
        context.blockedSessions.add(createdId);
        try {
          await withDeadline(cleanupSignal => context.backend.call('close_frida_session', { session_id: createdId }, cleanupSignal, { timeoutMs: 5000 }), { timeoutMs: 5500, label: 'Frida建立失败清理' });
          context.sessions.delete(createdId); context.sessionIdentities.delete(createdId); context.sessionTargets.delete(createdId); context.blockedSessions.delete(createdId);
        } catch (cleanupError) { error.diagnostic = { sessionId: createdId, cleanupUnconfirmed: true, error: cleanupError.message }; }
      }
      let cleanupConfirmed = reservation ? ['queued', 'compiling'].includes(reservation.state) : !loadedId;
      if (loadedId && (names[args.action] === 'load_frida_script' || managedFailure)) {
        try { await context.backend.call('unload_frida_script', { session_id: args.sessionId, script_id: loadedId }, undefined, { timeoutMs: 5000 }); context.scripts.get(args.sessionId)?.delete(loadedId); cleanupConfirmed = true; }
        catch (cleanupError) {
          // long: 取消后仍存活的脚本必须留下可读诊断与句柄，否则Agent只看到canceled便会遗漏设备清理。
          error.diagnostic = { ...error.diagnostic, cleanupUnconfirmed: true, sessionId: args.sessionId, scriptId: loadedId, cleanupError: String(cleanupError.message).slice(0, 1600), nextSteps: [{tool:'frida',arguments:{action:'close',sessionId:args.sessionId}}] };
        }
      }
      // long: 注入结果或撤销状态不确定时保留占位，要求close会话，不能允许下一次trace覆盖可能仍在运行的hook。
      if (reservation && context.javaObservers.get(args.sessionId) === reservation) {
        if (cleanupConfirmed) context.javaObservers.delete(args.sessionId);
        else { reservation.state = 'uncertain'; error.message += '\nJava observer清理未确认，请close此会话后重试。'; }
      }
      throw error;
    }
  }, { onQueuedCancel: releaseReservation }); } catch (error) {
    releaseReservation();
    throw error;
  }
}

export async function rebuild(context, args) {
  const input = await context.paths.input(args.path, { directory: args.action === 'build' });
  let keystore;
  if (args.action === 'sign') {
    keystore = await context.paths.input(required(args.keystore, 'keystore'));
    required(args.alias, 'alias');
    required(args.passwordEnv, 'passwordEnv');
    if (!process.env[args.passwordEnv]) throw new Error('指定的签名密码环境变量未设置');
  }
  return context.jobs.start(`APK ${args.action}`, async (signal, dir) => {
    if (args.action === 'build') {
      const output = path.join(dir, 'unsigned.apk');
      const result = checked(await run(await tool('apktool'), ['b', input, '-o', output], { signal, timeoutMs: 300000 }), 'APK 重建');
      return { output: 'unsigned.apk', process: result, signed: false, installed: false };
    }
    const aligned = path.join(dir, 'aligned.apk'), signed = path.join(dir, 'signed.apk');
    checked(await run(await tool('zipalign'), ['-p', '4', input, aligned], { signal }), 'zipalign');
    // long: 密码只通过进程环境读取，不把密码明文放入工具参数、进程命令行或日志。
    checked(await run(await tool('apksigner'), ['sign', '--ks', keystore, '--ks-key-alias', args.alias, '--ks-pass', 'env:' + args.passwordEnv, '--out', signed, aligned], { signal }), 'APK 签名');
    const verification = checked(await run(await tool('apksigner'), ['verify', '--verbose', '--print-certs', signed], { signal }), '签名复验');
    return { output: 'signed.apk', verification, installed: false };
  });
}

export async function jobAction(context, args) {
  if (args.action === 'list') return context.jobs.list();
  const id = required(args.jobId, 'jobId');
  if (args.action === 'cancel') return context.jobs.cancel(id);
  return context.jobs.summary(await context.jobs.get(id));
}

export async function artifacts(context, args) {
  const job = await context.jobs.get(required(args.jobId, 'jobId'));
  if (args.action === 'list') {
    const selected = args.path ? path.resolve(job.dir, args.path) : job.dir;
    const real = await fs.realpath(selected);
    if (!within(job.dir, real)) throw new Error('产物目录越界');
    const entries = await fs.readdir(real, { withFileTypes: true });
    const offset = args.offset || 0, limit = Math.min(args.limit || 50, 100);
    entries.sort((a,b)=>a.name.localeCompare(b.name));
    const nextOffset = entries.length > offset + limit ? offset + limit : null;
    return { nextSteps: nextOffset === null ? [] : [{tool:'artifacts',arguments:{...args,offset:nextOffset,limit}}], entries: entries.slice(offset, offset + limit).map(e => ({ name: e.name, directory: e.isDirectory(), symlink: e.isSymbolicLink() })), nextOffset: entries.length > offset + limit ? offset + limit : null };
  }
  const file = await context.paths.artifact(job.dir, required(args.path, 'path'));
  const handle = await fs.open(file, 'r');
  try {
    const offset = args.offset || 0, limit = Math.min(args.limit || 12000, 32000);
    const page = await readArtifactPage(handle, offset, limit, args.encoding);
    return { path: args.path, ...page, nextSteps: page.nextOffset === null ? [] : [{tool:'artifacts',arguments:{...args,offset:page.nextOffset,limit}}] };
  } finally { await handle.close(); }
}

export async function guidance(context, args) {
  if (['recipes','recipe'].includes(args.action)) return bundledRecipes(args);
  if (args.action === 'list') {
    const entries = [];
    for (const root of context.skillRoots) for (const name of skillNames) {
      try {
        const file = path.join(root, name, 'SKILL.md'); const body = await fs.readFile(file, 'utf8');
        entries.push({ name, description: body.match(/^description:\s*(.+)$/m)?.[1] || name });
      } catch {}
    }
    return { skills: entries, note: '本地技能按需读取，服务不复制或公开分发个人 Skill 内容' };
  }
  const name = required(args.name, 'name'); if (!skillNames.includes(name)) throw new Error('未开放这个 Skill');
  for (const root of context.skillRoots) {
    let base, file;
    try { base = await fs.realpath(path.join(root, name)); file = await fs.realpath(path.join(base, args.path || 'SKILL.md')); } catch { continue; }
    if (!within(base, file)) throw new Error('Skill 资料路径越界');
    const relative = path.relative(base, file);
    if (relative !== 'SKILL.md' && !relative.startsWith('references' + path.sep)) throw new Error('仅提供 Skill 说明与 references 文档');
    const handle = await fs.open(file, 'r');
    try {
      const page = await readUtf8Page(handle, args.offset || 0, Math.min(args.limit || 8000, 20000));
      return { name, path: relative, ...page, nextSteps: page.nextOffset === null ? [] : [{tool:'guidance',arguments:{...args,offset:page.nextOffset}}] };
    } finally { await handle.close(); }
  }
  throw new Error('本地未安装该 Skill 或资料不存在');
}
