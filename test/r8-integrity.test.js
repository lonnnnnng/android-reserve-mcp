import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyMappingBody} from '../scripts/r8-mapping-integrity.mjs';
test('R8正文校验拒绝保留旧header的内容漂移和重复hash',()=>{
 const body=Buffer.from('owned.Class -> a:\n    int method(int) -> b\n'),hash=createHash('sha256').update(body).digest('hex');
 const bytes=Buffer.concat([Buffer.from('# pg_map_hash: SHA-256 '+hash+'\n'),body]);
 assert.equal(verifyMappingBody(bytes).matched,true);
 assert.throws(()=>verifyMappingBody(Buffer.from(bytes.toString().replace('owned.Class','owned.Other'))),/正文哈希/);
 assert.throws(()=>verifyMappingBody(Buffer.concat([bytes,bytes])),/唯一/);
});
