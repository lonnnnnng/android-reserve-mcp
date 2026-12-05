export async function readArtifactPage(handle, offset, limit, encoding = 'utf8') {
  if (!['utf8','base64'].includes(encoding)) throw new Error('encoding仅支持utf8/base64');
  const size=(await handle.stat()).size, expected=Math.max(0,Math.min(size-offset,limit+(encoding==='utf8'?3:0)));
  const buffer=Buffer.alloc(expected);let bytesRead=0;
  // long: 文件读取允许短读；必须补齐本页，不能把中途截断的字符误报成非法UTF-8或返回不前进的nextOffset。
  while(bytesRead<expected){const read=await handle.read(buffer,bytesRead,expected-bytesRead,offset+bytesRead);if(!read.bytesRead)throw new Error('产物在分页读取期间缩短，请重新检查任务产物');bytesRead+=read.bytesRead;}
  const continuation=byte=>(byte&0xc0)===0x80;
  let end=Math.min(limit,bytesRead);
  if(encoding==='utf8'){
    if(bytesRead&&continuation(buffer[0]))throw new Error('offset位于UTF-8字符内部，请使用上一页nextOffset');
    // long: 小于单个字符的页宽允许最多四字节，保证字节offset前进且中文/emoji可完整还原。
    while(end>0&&end<bytesRead&&continuation(buffer[end]))end--;
    if(end===0&&bytesRead){end=1;while(end<bytesRead&&continuation(buffer[end]))end++;}
  }
  let text;
  try{text=encoding==='base64'?buffer.subarray(0,end).toString('base64'):new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,end));}
  catch{throw new Error('产物不是有效UTF-8，请用encoding=base64读取原始字节');}
  return {offset,bytes:end,totalBytes:size,encoding,text,nextOffset:offset+end<size?offset+end:null};
}
export const readUtf8Page = (handle,offset,limit) => readArtifactPage(handle,offset,limit);
