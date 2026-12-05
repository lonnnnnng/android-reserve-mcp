// long: 给隔离的 RNTester 新架构样本加上可复核的跨层 marker，不把第三方 APK 当作可写目标。
import fs from 'node:fs/promises';
import path from 'node:path';

if (!process.argv[2]) throw new Error('必须明确RN源码目录');
const root = path.resolve(process.argv[2]);
if (!root) throw new Error('用法: node scripts/rn-causal-fixture-patch.mjs RN_BUILD_ROOT');

const files = {
  cxxJs: path.join(root, 'packages/rn-tester/js/examples/TurboModule/NativeCxxModuleExampleExample.js'),
  cxxImpl: path.join(root, 'packages/rn-tester/NativeCxxModuleExample/NativeCxxModuleExample.cpp'),
  cxxCmake: path.join(root, 'packages/rn-tester/NativeCxxModuleExample/CMakeLists.txt'),
  fabricJs: path.join(root, 'packages/rn-tester/NativeComponentExample/js/MyNativeView.js'),
  fabricManager: path.join(root, 'packages/rn-tester/android/app/src/main/java/com/facebook/react/uiapp/component/MyNativeViewManager.kt'),
};

const changed = [], staged = new Map();
async function replaceOnce(file, marker, before, after) {
  let source = staged.get(file) ?? await fs.readFile(file, 'utf8');
  if (source.includes(marker)) return;
  if (!source.includes(before)) throw new Error(`RN fixture patch anchor missing: ${file}`);
  source = source.replace(before, after);
  staged.set(file, source);
  changed.push(path.relative(root, file));
}

await replaceOnce(
  files.cxxJs,
  'RN_RESERVE_CAUSAL_CXX JSI_CALL_ID=',
  "  | 'callback'\n",
  "  | 'causal'\n  | 'callback'\n",
);
await replaceOnce(
  files.cxxJs,
  "const callId = 'rn-jsi-'",
  '  _tests = {\n',
  `  _tests = {
    // long: call id 由 JS 生成并作为字符串参数进入 C++，native marker 再由 logcat 回读。
    causal: () => {
      const callId = 'rn-jsi-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
      const nativeValue = NativeCxxModuleExample?.getString('RN_NATIVE_MARKER:' + callId);
      return 'RN_RESERVE_CAUSAL_CXX JSI_CALL_ID=' + callId + ' NATIVE_ECHO=' + nativeValue;
    },
`,
);
await replaceOnce(
  files.cxxImpl,
  '#include <android/log.h>',
  '#include <React/Debug.h>\n',
  `#include <React/Debug.h>
#if defined(__ANDROID__)
#include <android/log.h>
#endif
`,
);
await replaceOnce(
  files.cxxCmake,
  '        log',
  '        reactnative\n)\n',
  '        reactnative\n        log\n)\n',
);
await replaceOnce(
  files.cxxImpl,
  'native-marker=%s',
  `std::string NativeCxxModuleExample::getString(
    jsi::Runtime& /*rt*/,
    std::string arg) {
  return arg;
}
`,
  `std::string NativeCxxModuleExample::getString(
    jsi::Runtime& /*rt*/,
    std::string arg) {
#if defined(__ANDROID__)
  if (arg.rfind("RN_NATIVE_MARKER:", 0) == 0) {
    __android_log_print(ANDROID_LOG_INFO, "RNReserveCausal", "native-marker=%s", arg.c_str());
  }
#endif
  return arg;
}
`,
);

// long: 单个按钮先经Cxx回显，再把同一token提交Fabric，只有原生事件回执才能更新最终渲染标记。
await replaceOnce(files.fabricJs, 'RN_RESERVE_CHAIN_V2',
  "import {useRef, useState} from 'react';",
  "import {useEffect, useRef, useState} from 'react';\nimport NativeCxxModuleExample from '../../NativeCxxModuleExample/NativeCxxModuleExample';\n// RN_RESERVE_CHAIN_V2");
await replaceOnce(files.fabricJs, 'const pendingOperation',
  '  const [legacyStyleEventCount, setLegacyStyleEventCount] = useState<number>(0);\n',
  `  const [legacyStyleEventCount, setLegacyStyleEventCount] = useState<number>(0);
  const pendingOperation = useRef<number>(0);
  const operationSequence = useRef<number>(Math.floor(Math.random() * 100000000) + 100);
  const [confirmedOperation, setConfirmedOperation] = useState<number>(0);
  const [commitSequence, setCommitSequence] = useState<number>(0);
  useEffect(() => {
    if (confirmedOperation > 0) setCommitSequence(previous => previous + 1);
  }, [confirmedOperation]);
  useEffect(() => {
    if (confirmedOperation > 0 && commitSequence > 0) console.log('RN_CHAIN_STAGE render-commit rn-operation-' + confirmedOperation + ' sequence=' + commitSequence);
  }, [commitSequence]);
`);
await replaceOnce(files.fabricJs, 'const operationToken',
  '            setOpacity(computeNextOpacity(opacity));\n            setArrayValues([\n',
  `            const operationToken = ++operationSequence.current;
            const callId = 'rn-operation-' + operationToken;
            const marker = 'RN_NATIVE_MARKER:' + callId;
            console.log('RN_CHAIN_STAGE jsi-call ' + callId);
            if (NativeCxxModuleExample?.getString(marker) !== marker) throw new Error('Cxx echo mismatch');
            console.log('RN_CHAIN_STAGE native-echo ' + callId);
            pendingOperation.current = operationToken;
            setOpacity(computeNextOpacity(opacity));
            setArrayValues([
              operationToken,
`);
await replaceOnce(files.fabricJs, 'const returnedToken',
  '        onIntArrayChanged={event => {\n',
  `        onIntArrayChanged={event => {
          // long: strings保留原始Int32，values已被原生示例乘二；只接收当前提交的回执。
          const returnedToken = Number(event.nativeEvent.strings[0]);
          if (returnedToken > 0 && returnedToken === pendingOperation.current) { console.log('RN_CHAIN_STAGE fabric-ack rn-operation-' + returnedToken); setConfirmedOperation(returnedToken); }
`);
await replaceOnce(files.fabricJs, 'RN_CHAIN_V2 operation=',
  `      <Text style={{color: 'green', textAlign: 'center'}}>
        Opacity: {opacity.toFixed(1)}
      </Text>
`,
  `      <Text style={{color: 'green', textAlign: 'center'}}>
        Opacity: {opacity.toFixed(1)}
      </Text>
      <Text>RN_CHAIN_V2 operation={confirmedOperation} commit={commitSequence}</Text>
`);
await replaceOnce(files.fabricManager, 'fabric-operation=',
  '    view.emitOnArrayChangedEvent(values)\n',
  `    // long: 首项来自已回显的JSI操作；记录实际prop和view身份，再通过原生事件回传JS。
    android.util.Log.i("RNReserveFabric", "fabric-operation=rn-operation-" + values.firstOrNull() + " view=" + view.id)
    view.emitOnArrayChangedEvent(values)
`);
// long: 全部anchor核对通过后才写，旧patch不兼容时不留下半份新协议。
for (const [file, source] of staged) await fs.writeFile(file, source);
console.log(JSON.stringify({root,changed,contract:'rn-owned-v2',upstream:'70f655a4c06b3dcfbc4a2d8cf55bd2deb644a6a3'},null,2));
