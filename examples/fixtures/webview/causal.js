// long: 操作ID由真实点击创建，回执必须属于仍在等待的操作，不能把旧的页面值当成本次完成。
const OWNED_WEBVIEW_CONTRACT = 'webview-owned-v1';
const pending = new Map();
let nextOperation = Math.floor(Math.random() * 100000000) + 1;
async function beginOwnedOperation() {
  const operationId = ++nextOperation, input = 17;
  pending.set(operationId, input);
  await fetch('/api.json?phase=begin&id=' + operationId + '&value=' + input).then(response => response.text());
  ownedBridge.submit(operationId, input);
}
function ownedReply(operationId, value) {
  if (!pending.has(operationId)) throw new Error('unknown operation');
  const input = pending.get(operationId);
  if (value !== input * 3 + 3) throw new Error('wrong result');
  pending.delete(operationId);
  document.body.dataset.operation = String(operationId);
  document.body.dataset.result = String(value);
  document.getElementById('status').textContent = 'DONE:' + operationId + ':' + value;
  fetch('/api.json?phase=ack&id=' + operationId + '&value=' + value).then(response => response.text());
}
document.getElementById('run').addEventListener('click', beginOwnedOperation);
