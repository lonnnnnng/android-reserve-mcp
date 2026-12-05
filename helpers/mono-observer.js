// long: 只解析已加载程序集中的精确非泛型窄ABI方法；不加载程序集、不执行托管业务方法，也不解引用任意托管对象。
export function startMonoObserver(config, env = globalThis) {
  let listener, stopped = false, sequence = 0, captured = 0, budgetReported = false;
  const emit = row => { try { env.send({ traceId: config.traceId, pid: env.Process.id, sequence: ++sequence, ...row }); } catch {} };
  const stop = () => { if (stopped) return; stopped = true; listener?.detach(); };
  const text = (pointer, max) => {
    if (pointer.isNull()) throw new Error('Mono名称指针为空');
    for (let i = 0; i < max; i++) if (pointer.add(i).readU8() === 0) return i ? pointer.readUtf8String(i) : '';
    throw new Error('Mono名称超过有界C字符串预算');
  };
  const typeCode = kind => kind === 'int32' ? 8 : kind === 'bool' ? 2 : kind === 'long' ? 10 : kind === 'float' ? 12 : kind === 'string' ? 14 : kind === 'int32[]' ? 29 : kind === 'object' ? 18 : null;
  const typeName = kind => kind === 'int32' ? 'int' : kind === 'bool' ? 'bool' : kind === 'long' ? 'long' : kind === 'float' ? 'float' : kind === 'int32[]' ? 'int[]' : kind === 'object' ? (config.projection.object.namespace ? config.projection.object.namespace + '.' : '') + config.projection.object.className : 'string';
  if (env.rpc) env.rpc.exports = { ...env.rpc.exports, stopObserver: stop, dispose: stop };
  try {
    if (env.Process.arch !== 'arm64') throw new Error('Mono观测目前只验收ARM64');
    const module = env.Process.findModuleByName('libmonosgen-2.0.so');
    if (!module) throw new Error('未加载libmonosgen-2.0.so；CoreCLR/NativeAOT不适用');
    const fn = (name, returns, args) => new env.NativeFunction(module.getExportByName(name), returns, args);
    const api = {
      root: fn('mono_get_root_domain', 'pointer', []), attach: fn('mono_thread_attach', 'pointer', ['pointer']), detach: fn('mono_thread_detach', 'void', ['pointer']),
      assemblies: fn('mono_assembly_foreach', 'void', ['pointer', 'pointer']), image: fn('mono_assembly_get_image', 'pointer', ['pointer']), imageName: fn('mono_image_get_name', 'pointer', ['pointer']), imageGuid: fn('mono_image_get_guid', 'pointer', ['pointer']),
      klass: fn('mono_class_from_name', 'pointer', ['pointer', 'pointer', 'pointer']), methods: fn('mono_class_get_methods', 'pointer', ['pointer', 'pointer']), name: fn('mono_method_get_name', 'pointer', ['pointer']),
      signature: fn('mono_method_signature', 'pointer', ['pointer']), instance: fn('mono_signature_is_instance', 'int', ['pointer']), count: fn('mono_signature_get_param_count', 'uint', ['pointer']),
      parameter: fn('mono_signature_get_params', 'pointer', ['pointer', 'pointer']), returnType: fn('mono_signature_get_return_type', 'pointer', ['pointer']), type: fn('mono_type_get_type', 'int', ['pointer']), byref: fn('mono_type_is_byref','int',['pointer']),
      token: fn('mono_method_get_token', 'uint', ['pointer']), fullName: fn('mono_method_full_name', 'pointer', ['pointer','int']), free: fn('mono_free','void',['pointer']), compile: fn('mono_compile_method', 'pointer', ['pointer']),
      jitInfo: fn('mono_jit_info_table_find', 'pointer', ['pointer', 'pointer']), jitMethod: fn('mono_jit_info_get_method', 'pointer', ['pointer']), code: fn('mono_jit_info_get_code_start', 'pointer', ['pointer']),
    };
    const projected = config.argumentTypes.some(kind => ['int32[]','object'].includes(kind)) || ['int32[]','object'].includes(config.returnType);
    if (projected) Object.assign(api, {
      pin: fn('mono_gchandle_new','uint',['pointer','int']), target: fn('mono_gchandle_get_target','pointer',['uint']), unpin: fn('mono_gchandle_free','void',['uint']),
      objectClass: fn('mono_object_get_class','pointer',['pointer']), classType: fn('mono_class_get_type','pointer',['pointer']), typeClass: fn('mono_class_from_mono_type','pointer',['pointer']),
      rank: fn('mono_class_get_rank','int',['pointer']), element: fn('mono_class_get_element_class','pointer',['pointer']),
      length: fn('mono_array_length','ulong',['pointer']), arrayAt: fn('mono_array_addr_with_size','pointer',['pointer','int','ulong']),
      field: fn('mono_class_get_field_from_name','pointer',['pointer','pointer']), fieldType: fn('mono_field_get_type','pointer',['pointer']), fieldFlags: fn('mono_field_get_flags','uint',['pointer']), fieldGet: fn('mono_field_get_value','void',['pointer','pointer','pointer']),
    });
    let objectClass, objectFields = [];
    const matchesType = (type, kind) => {
      if (type.isNull() || api.byref(type) || api.type(type) !== typeCode(kind)) return false;
      if (kind === 'object') return api.typeClass(type).equals(objectClass);
      if (kind === 'int32[]') { const cls = api.typeClass(type); return api.rank(cls) === 1 && api.type(api.classType(api.element(cls))) === 8; }
      return true;
    };
    const project = (pointer, kind) => {
      if (pointer.isNull()) return null;
      // long: pin仅覆盖同步快照窗口并始终释放；字段通过Mono API读取，不猜对象头/布局或递归遍历引用。
      const handle = api.pin(pointer, 1);
      if (!handle) throw new Error('Mono投影无法固定对象');
      try {
        const value = api.target(handle);
        if (value.isNull()) throw new Error('Mono固定句柄没有目标');
        const cls = api.objectClass(value);
        if (kind === 'int32[]') {
          if (api.rank(cls) !== 1 || api.type(api.classType(api.element(cls))) !== 8) throw new Error('Mono数组实际类型不符');
          const length = Number(api.length(value));
          if (!Number.isSafeInteger(length) || length < 0 || length > config.projection.arrayMaxLength) throw new Error('Mono数组超过显式schema预算');
          return { kind, length, values: Array.from({length}, (_, index) => api.arrayAt(value, 4, index).readS32()) };
        }
        if (!cls.equals(objectClass)) throw new Error('Mono对象实际类型不符，不接受子类或未知布局');
        const fields = {};
        for (const field of objectFields) { const buffer = env.Memory.alloc(4); api.fieldGet(value, field.handle, buffer); fields[field.name] = buffer.readS32(); }
        return { kind: 'object', className: typeName('object'), fields };
      } finally { api.unpin(handle); }
    };
    const needsString = config.argumentTypes.includes('string') || config.returnType === 'string';
    if (needsString) api.stringToUtf8 = fn('mono_string_to_utf8', 'pointer', ['pointer']);
    const readString = pointer => {
      if (pointer.isNull()) return null;
      const utf8 = api.stringToUtf8(pointer);
      if (utf8.isNull()) return null;
      try { return text(utf8, 2048); } finally { api.free(utf8); }
    };
    const domain = api.root(); if (domain.isNull()) throw new Error('Mono root domain尚未建立');
    // long: Frida的专用脚本线程访问Mono前必须注册；API解析完成即detach，不把工具线程长期留在GC线程集合。
    const thread = api.attach(domain); if (thread.isNull()) throw new Error('Mono线程注册失败');
    let resolved;
    try {
      const images = []; let examined = 0, enumerationError;
      const callback = new env.NativeCallback(assembly => {
        try {
          if (++examined > 4096) throw new Error('已加载程序集超过4096项，不能证明唯一');
          const image = api.image(assembly);
          if (!image.isNull() && text(api.imageName(image),512) === config.assemblyName) images.push(image);
        } catch (error) { enumerationError = error; }
      }, 'void', ['pointer', 'pointer']);
      api.assemblies(callback, env.ptr(0));
      if (enumerationError) throw enumerationError;
      if (images.length !== 1) throw new Error('程序集名称必须唯一匹配，当前' + images.length);
      if (config.argumentTypes.includes('object') || config.returnType === 'object') {
        const schema = config.projection.object;
        objectClass = api.klass(images[0], env.Memory.allocUtf8String(schema.namespace), env.Memory.allocUtf8String(schema.className));
        if (objectClass.isNull()) throw new Error('未找到schema对象类');
        objectFields = schema.fields.map(name => {
          const handle = api.field(objectClass, env.Memory.allocUtf8String(name));
          if (handle.isNull() || (api.fieldFlags(handle) & 16) || !matchesType(api.fieldType(handle), 'int32')) throw new Error('schema仅接受存在的实例Int32字段: ' + name);
          return {name,handle};
        });
      }
      const type = api.klass(images[0], env.Memory.allocUtf8String(config.namespace), env.Memory.allocUtf8String(config.className));
      if (type.isNull()) throw new Error('未找到精确Mono类');
      const iterator = env.Memory.alloc(env.Process.pointerSize); iterator.writePointer(env.ptr(0));
      const matches = []; let count = 0;
      for (;;) {
        const method = api.methods(type, iterator); if (method.isNull()) break;
        if (++count > 4096) throw new Error('类方法超过4096项');
        if (text(api.name(method),256) !== config.methodName) continue;
        const sig = api.signature(method); if (sig.isNull() || Boolean(api.instance(sig)) !== Boolean(config.instance) || api.count(sig) !== config.argumentTypes.length) continue;
        const returns = api.returnType(sig); if (!matchesType(returns, config.returnType)) continue;
        const cursor = env.Memory.alloc(env.Process.pointerSize); cursor.writePointer(env.ptr(0));
        let valid = true;
        for (const expected of config.argumentTypes) { const t = api.parameter(sig, cursor); if (!matchesType(t, expected)) valid = false; }
        if (valid) matches.push(method);
      }
      if (matches.length !== 1) throw new Error('Mono窄ABI签名必须唯一匹配，当前' + matches.length);
      const method = matches[0], token = api.token(method);
      const allocatedName = api.fullName(method,1); let fullName;
      try { fullName = text(allocatedName,1024); } finally { if (!allocatedName.isNull()) api.free(allocatedName); }
      const expectedName = (config.namespace ? config.namespace+'.' : '') + config.className+':'+config.methodName+' ('+config.argumentTypes.map(typeName).join(',')+')';
      const aliases = { 'System.String':'string', 'System.Int64':'long', 'System.Single':'float', single:'float', 'System.Boolean':'bool', 'System.Int32':'int', 'System.Int32[]':'int[]' };
      const signatureStart = fullName.lastIndexOf(' (');
      // long: 只归一化参数类型token，不能把合法singleStep方法或对象namespace中的single误改成float。
      const parameters = signatureStart >= 0 ? fullName.slice(signatureStart + 2, -1).split(',') : [];
      const normalizedName = signatureStart >= 0 ? fullName.slice(0, signatureStart + 2) + parameters.map((value,index) => config.argumentTypes[index] === 'object' ? value : aliases[value] || value).join(',') + ')' : fullName;
      if (normalizedName !== expectedName) throw new Error('完整Mono签名不符或含泛型参数：'+fullName);
      if (!token || (token >>> 24) !== 6) throw new Error('必须具有MethodDef token，不接受泛型共享或动态方法');
      if (config.allowRuntimeCompile !== true) throw new Error('需显式allowRuntimeCompile；解析可能触发Mono JIT/AOT入口准备');
      const address = api.compile(method); if (address.isNull()) throw new Error('Mono未返回可观测入口');
      const info = api.jitInfo(domain, address);
      // long: compile返回值可能是共享thunk；必须从运行时反查回同一MonoMethod，拒绝仅凭地址猜方法名。
      if (info.isNull() || !api.jitMethod(info).equals(method) || !api.code(info).equals(address)) throw new Error('入口无法反查到同一MonoMethod/code start');
      const range = env.Process.findRangeByAddress(address); if (!range?.protection.includes('x')) throw new Error('Mono入口不在可执行区域');
      const owner = env.Process.findModuleByAddress(address);
      resolved = { address, identity: { runtime: 'mono', assemblyName: config.assemblyName, imageGuid: text(api.imageGuid(images[0]),128), namespace: config.namespace, className: config.className, methodName: config.methodName, fullName, argumentTypes: config.argumentTypes, returnType: config.returnType, static: !config.instance, metadataToken: '0x' + token.toString(16), methodHandle: method.toString(), address: address.toString(), module: owner?.name ?? null, rva: owner ? address.sub(owner.base).toString() : null, association: 'mono-jit-info-method-identity' } };
    } finally { api.detach(thread); }
    const readContextValue = (context, prefix, index) => {
      const value = context?.[prefix + index];
      if (value === undefined || value === null) throw new Error('ARM64上下文缺少' + prefix + index);
      return value;
    };
    const readLong = value => {
      const raw = value?.toInt64 ? value.toInt64().toString() : typeof value === 'bigint' ? value.toString() : String(value);
      if (!/^0x[0-9a-f]+$/i.test(raw)) return raw;
      let parsed = BigInt(raw);
      if (parsed >= (1n << 63n)) parsed -= 1n << 64n;
      return parsed.toString();
    };
    const readFloat = value => typeof value === 'number' ? value : value?.toFloat32 ? value.toFloat32() : value?.toDouble ? value.toDouble() : Number(value);
    const readArgument = (kind, args, context, gpIndex, fpIndex) => {
      if (kind === 'float') return { value: readFloat(readContextValue(context, 's', fpIndex)) };
      const value = args[gpIndex];
      if (!value) throw new Error('ARM64上下文缺少x' + gpIndex);
      if (kind === 'long') return { value: readLong(value) };
      if (kind === 'bool') return { value: value.toInt32() !== 0 };
      if (kind === 'int32') return { value: value.toInt32() };
      return { value: ['int32[]','object'].includes(kind) ? project(value, kind) : readString(value) };
    };
    const readReturn = (kind, value, context) => {
      if (kind === 'long') return readLong(readContextValue(context, 'x', 0));
      if (kind === 'float') return readFloat(readContextValue(context, 's', 0));
      const gpReturn = context?.x0 ?? value;
      if (kind === 'bool') return gpReturn.toInt32() !== 0;
      if (kind === 'int32') return gpReturn.toInt32();
      return ['int32[]','object'].includes(kind) ? project(gpReturn, kind) : readString(value);
    };
    listener = env.Interceptor.attach(resolved.address, {
      onEnter(args) {
        this.capture = !stopped && captured < config.maxEvents;
        if (!stopped && !this.capture && !budgetReported) { budgetReported = true; emit({ event: 'managed-event-budget', partial: true }); }
        if (!this.capture) return;
        captured++; this.invocationId = config.traceId + ':managed:' + captured;
        let gpIndex = config.instance ? 1 : 0, fpIndex = 0;
        try { this.values = config.argumentTypes.map(kind => { const result = readArgument(kind, args, this.context, gpIndex, fpIndex); if (kind === 'float') fpIndex++; else gpIndex++; return result.value; }); } catch (error) { this.capture=false;emit({event:'managed-projection-error',invocationId:this.invocationId,partial:true,description:String(error).slice(0,1200)});return; }
        emit({ event: 'managed-enter', invocationId: this.invocationId, threadId: this.threadId, ...(config.instance && config.captureReceiver ? { receiver: args[0].toString() } : {}), ...resolved.identity, arguments: this.values });
      },
      onLeave(value) { if (!this.capture) return; try { emit({ event: 'managed-exit', invocationId: this.invocationId, threadId: this.threadId, ...resolved.identity, outcome: 'return', returnValue: readReturn(config.returnType, value, this.context) }); } catch (error) { emit({event:'managed-projection-error',invocationId:this.invocationId,partial:true,description:String(error).slice(0,1200)}); } },
    });
    emit({ event: 'managed-hook-installed', ...resolved.identity, maxEvents: config.maxEvents, limitation: 'ARM64非泛型窄ABI；字符串只读UTF-8快照，显式schema仅同步投影有界int[]或实例Int32字段，实例receiver只保留地址；内联调用可能不可见，未恢复UI/异步托管因果或异常终态' });
  } catch (error) { emit({ event: 'managed-setup-error', description: String(error).slice(0, 1200), partial: true }); stop(); }
  return { stop };
}
