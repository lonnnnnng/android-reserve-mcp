import {captureHash,CAPTURE_LIMIT} from './correlation-input.js';
// long: 完整原件的Base64与解析副本同时保留；导出预算独立于4MiB原始输入预算。
export const REPLAY_LIMIT=16*1024*1024;
// long: 离线复核既比较关系，也比较请求状态与业务值；任务引用会随搬迁变化，不能纳入业务结论一致性判断。
export const replayExpected=result=>JSON.parse(JSON.stringify({status:result.status,reasons:result.reasons,chain:result.chain,operations:result.operations,observations:result.observations},(k,v)=>k==='references'?undefined:v));
export const replayDigest=record=>captureHash(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(record).filter(([key])=>key!=='bundleSha256')))));
export function readReplay(record,profile){
  if(record.profile!==profile||record.bundleSha256!==replayDigest(record)||!Array.isArray(record.sourceReasons)||record.sourceReasons.some(r=>typeof r!=='string'))throw new Error('离线包profile/整包哈希/来源原因不符');
  if(typeof record.originalInput?.base64!=='string'||record.originalInput.base64.length>6*1024*1024)throw new Error('离线原始输入缺失或超预算');
  const bytes=Buffer.from(record.originalInput.base64,'base64');
  if(bytes.length>CAPTURE_LIMIT)throw new Error('离线原始输入超过4MiB');
  if(captureHash(bytes)!==record.originalInput.sha256||captureHash(Buffer.from(JSON.stringify(record.payload)))!==record.payloadSha256||JSON.stringify(JSON.parse(bytes))!==JSON.stringify(record.payload))throw new Error('离线包原始输入哈希不符');
  return record;
}
