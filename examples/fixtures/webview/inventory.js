// long: 两笔库存请求同时等待，拒绝回执也必须保留完整身份，不能按提交顺序配对异步结果。
const pending = new Map();
let operation = Math.floor(Math.random() * 100000000) + 1;
async function beginReservationBatch() {
  document.getElementById('run').disabled = true;
  for (const [sku, quantity] of [[41, 3], [52, 4]]) {
    const id = ++operation;
    pending.set(id, { sku, quantity });
    await fetch('/api.json?phase=begin&id=' + id + '&sku=' + sku + '&qty=' + quantity).then(response => response.text());
    ownedBridge.submitReservation(id, sku, quantity);
  }
}
function inventoryReply(id, sku, decision, remaining) {
  const request = pending.get(id);
  if (!request || request.sku !== sku) throw new Error('unknown reservation');
  pending.delete(id);
  const row = document.createElement('li');
  row.dataset.operation = String(id);
  row.dataset.sku = String(sku);
  row.dataset.decision = String(decision);
  row.dataset.remaining = String(remaining);
  row.textContent = 'RESERVED:' + id + ':' + sku + ':' + decision + ':' + remaining;
  document.getElementById('results').appendChild(row);
  fetch('/api.json?phase=ack&id=' + id + '&sku=' + sku + '&decision=' + decision + '&remaining=' + remaining).then(response => response.text());
}
document.getElementById('run').addEventListener('click', beginReservationBatch);
