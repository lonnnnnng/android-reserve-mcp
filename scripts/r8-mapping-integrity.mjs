import {createHash} from 'node:crypto';

// long: R8的pg_map_hash校验该行之后的原始字节，不能先规范化换行，也不能只比可复制的map ID。
export function verifyMappingBody(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 16*1024*1024) throw new Error('mapping字节预算无效');
  const text=bytes.toString('utf8'), matches=[...text.matchAll(/^# pg_map_hash: SHA-256 ([a-f0-9]{64})\r?\n/gm)];
  if(matches.length!==1)throw new Error('必须有唯一R8 pg_map_hash SHA-256头');
  const match=matches[0],offset=Buffer.byteLength(text.slice(0,match.index+match[0].length));
  const actual=createHash('sha256').update(bytes.subarray(offset)).digest('hex');
  if(actual!==match[1])throw new Error('R8 mapping正文哈希不匹配');
  return {algorithm:'SHA-256',bodyOffset:offset,declared:match[1],actual,matched:true};
}
