# long: 对隔离客户端进行真实模型与MCP验收，真机仅驱动固定自有Compose样本。
import os,sys,json,time,re,subprocess
from pathlib import Path
# long: 配置目录由维护者私下准备，脚本不读取正式客户端凭据，也不改全局设置。
if len(sys.argv) != 5 or sys.argv[2] not in ['opencode', 'pi']:
 raise SystemExit('用法: python3 scripts/agent-client-smoke.py PRIVATE_CONFIG_ROOT opencode|pi MODEL SERIAL')
root=Path(sys.argv[1]).resolve(); client=sys.argv[2]; model=sys.argv[3]; serial=sys.argv[4]
if not re.fullmatch(r'[A-Za-z0-9._:-]+',serial) or serial.startswith('-'):raise SystemExit('设备序列号无效')
work=root/('oc-work' if client=='opencode' else 'pi-work'); env=os.environ.copy()
if list((work/'jobs').glob('*/job.json')) or (root/(client+'-validation.json')).exists():
 raise SystemExit('保留旧验收现场，请为本轮准备新的配置目录和workspace')
if client=='opencode':
 env.update({k:str(root/v) for k,v in [('XDG_CONFIG_HOME','oc-config'),('XDG_DATA_HOME','oc-data'),('XDG_CACHE_HOME','oc-cache'),('XDG_STATE_HOME','oc-state')]})
 env.update(OPENCODE_CONFIG=str(root/'opencode.json'),OPENCODE_DISABLE_PROJECT_CONFIG='1',OPENCODE_DISABLE_AUTOUPDATE='1',OPENCODE_DISABLE_MODELS_FETCH='1')
 cmd=['opencode','run','--pure','--format','json','--dir',str(root/'run'),'--agent','build','--model',model,'--variant','low','--title','Android MCP acceptance',(root/'prompt.txt').read_text().replace('__SERIAL__',serial).replace('__PID__',subprocess.check_output(['adb','-s',serial,'shell','pidof','dev.androidreserve.compose'],text=True).strip())]
else:
 env['PI_CODING_AGENT_DIR']=str(root/'pi-agent')
 cmd=['pi','--offline','--no-approve','--no-extensions','-e','builtin:mcp','--no-context-files','--no-skills','--no-prompt-templates','--no-themes','--no-builtin-tools','--tools','mcp__android_reserve__*','--no-session','--model',model,'--mode','json','-p','--',(root/'prompt.txt').read_text().replace('__SERIAL__',serial).replace('__PID__',subprocess.check_output(['adb','-s',serial,'shell','pidof','dev.androidreserve.compose'],text=True).strip())]
def adb(*args):
 p=subprocess.run(['adb','-s',serial,*args],capture_output=True,text=True,timeout=30)
 if p.returncode:raise RuntimeError('adb failed: '+p.stderr[-300:])
 return p.stdout
# long: 从当前状态快照确认脚本就绪后才驱动真实按钮，不能用伪造事件代替设备执行。
start=time.monotonic(); seen=set(); driven=False; error=None
pid=int(adb('shell','pidof','dev.androidreserve.compose').strip())
with (root/(client+'.jsonl')).open('w') as out,(root/(client+'.stderr')).open('w') as err:
 proc=subprocess.Popen(cmd,cwd=root/'run',env=env,stdout=out,stderr=err)
 try:
  while proc.poll() is None:
   if time.monotonic()-start>600:raise RuntimeError('agent deadline 600 seconds')
   for p in (work/'jobs').glob('*/job.json'):
    try:j=json.loads(p.read_text())
    except (OSError,ValueError):continue
    key=(j['id'],j['state'])
    if key not in seen:
     seen.add(key)
     if j['state'] not in ['queued','running']: print(client,j['label'],j['state'],j['id'],flush=True)
    if driven or j['label']!='Frida status' or j['state']!='succeeded':continue
    try:d=json.loads((p.parent/'result.json').read_text())['structuredContent']['normalized_result']
    except (OSError,KeyError,ValueError):continue
    if any(m.get('payload',{}).get('event')=='java-group-ready' for m in d.get('messages',[])):
     if d.get('pid')!=pid:raise RuntimeError('observer PID mismatch')
     for i,label in enumerate(['Increment owned state','Update multi state','Navigate detail']):
      if int(adb('shell','pidof','dev.androidreserve.compose').strip())!=pid:raise RuntimeError('process changed')
      focused=adb('shell','dumpsys','activity','activities')
      if not re.search(r'(?:mResumedActivity|topResumedActivity).*dev.androidreserve.compose',focused):raise RuntimeError('wrong foreground')
      ui='/data/local/tmp/android-mcp-client-'+str(pid)+'.xml';adb('shell','uiautomator','dump',ui);xml=adb('shell','cat',ui);(root/(client+'-tap-'+str(i)+'.xml')).write_text(xml)
      nodes=[n for n in re.findall(r'<node\b[^>]*>',xml) if 'text="'+label+'"' in n]
      if len(nodes)!=1:raise RuntimeError('button not unique '+label)
      b=re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',nodes[0]);x1,y1,x2,y2=map(int,b.groups())
      adb('shell','input','tap',str((x1+x2)//2),str((y1+y2)//2));print(client,'tapped',label,flush=True);time.sleep(1.7)
     driven=True
   time.sleep(.5)
 except Exception as e:
  error=str(e);proc.terminate()
  try:proc.wait(20)
  except subprocess.TimeoutExpired:proc.kill();proc.wait()
code=proc.wait()
owner_ids={json.loads(p.read_text())['owner']['instanceId'] for p in (work/'jobs').glob('*/job.json')}
# long: 客户端结束后sidecar可能仍在写退出账本，只等待本次实例的有限收尾时间。
for _ in range(50):
 try:
  if owner_ids and all(json.loads((work/('shutdown-'+owner+'.json')).read_text()).get('closed') for owner in owner_ids):break
 except (OSError,ValueError):pass
 time.sleep(.1)
report={'client':client,'exitCode':code,'driven':driven,'pid':pid,'error':error,'durationSeconds':round(time.monotonic()-start,2),'jobs':[],'cleanup':[]}
for p in (work/'jobs').glob('*/job.json'):
 j=json.loads(p.read_text());entry={k:j.get(k) for k in ['id','label','state','error']}
 if j.get('result') and (p.parent/j['result']).exists():
  d=json.loads((p.parent/j['result']).read_text())
  if j['label'].startswith('框架显式'):entry.update(status=d.get('status'),reasons=d.get('reasons'),operations=d.get('operations'),chainEdges=len(d.get('chain',[])),source=d.get('source'))
 report['jobs'].append(entry)
for owner in owner_ids:
 try:report['cleanup'].append(json.loads((work/('shutdown-'+owner+'.json')).read_text()))
 except (OSError,ValueError):report['cleanup'].append({'closed':False,'reason':'missing-owner-shutdown'})
events=[]
for line in (root/(client+'.jsonl')).read_text().splitlines():
 try:events.append(json.loads(line))
 except ValueError:pass
calls=[e.get('part',{}).get('state',{}).get('input',{}) for e in events if e.get('type')=='tool_use' and e.get('part',{}).get('state',{}).get('status')=='completed'] if client=='opencode' else [e.get('args',{}) for e in events if e.get('type')=='tool_execution_start']
passed_ids={j['id'] for j in report['jobs'] if j.get('status')=='passed'}
report['correlationResultRead']=any(c.get('action')=='read' and c.get('jobId') in passed_ids and c.get('path')=='result.json' for c in calls)
report['modelErrors']=any(e.get('type')=='error' or e.get('type')=='message_end' and e.get('message',{}).get('stopReason') in ['error','aborted'] for e in events)
# long: exit 0不代表模型完成工作，必须另查关联产物、显式卸载/关闭任务及退出账本。
report['passed']=code==0 and driven and report['correlationResultRead'] and not report['modelErrors'] and bool(passed_ids) and all(j['state'] not in ['failed','queued','running'] for j in report['jobs']) and all(any(j['label']=='Frida '+action and j['state']=='succeeded' for j in report['jobs']) for action in ['unload','close']) and bool(report['cleanup']) and all(j.get('closed') for j in report['cleanup'])
try:
 report['aliveAfterDetach']=int(adb('shell','pidof','dev.androidreserve.compose').strip())==pid
 adb('shell','am','force-stop','dev.androidreserve.compose');report['fixtureStopped']=True
 report['passed'] &= report['aliveAfterDetach']
except Exception as cleanup_error:
 report['passed']=False;report['cleanupError']=str(cleanup_error)
(root/(client+'-validation.json')).write_text(json.dumps(report,indent=2));print(json.dumps({k:report[k] for k in ['client','passed','driven','error','durationSeconds']}),flush=True)
sys.exit(0 if report['passed'] else 1)
