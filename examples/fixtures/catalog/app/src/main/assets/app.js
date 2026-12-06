const page = document.getElementById('page');
let selected, pageVersion = 0;
async function request(path) {
  const response = await fetch(path, {cache: 'no-store'});
  const data = await response.json();
  if (!response.ok) throw new Error(data.message);
  return {data, requestId: response.headers.get('x-request-id')};
}
async function showList() {
  const version = ++pageVersion; selected = null;
  page.textContent = '正在加载商品…';
  try {
    const {data: products} = await request('/api/products');
    if (version !== pageVersion) return;
    page.innerHTML = '<h2>商品列表</h2>';
    for (const product of products) {
      const card = document.createElement('article');
      card.innerHTML = `<h3>${product.name}</h3><p>¥${product.price}</p><button id="product-${product.sku}">查看详情</button>`;
      card.querySelector('button').onclick = () => showDetail(product.sku);
      page.append(card);
    }
  } catch (error) { if (version === pageVersion) showError(error, showList); }
}
function showError(error, retry) {
  page.innerHTML = '<p id="error"></p><button id="retry">重试</button>';
  page.querySelector('#error').textContent = error.message;
  page.querySelector('#retry').onclick = retry;
}
async function showDetail(sku) {
  const version = ++pageVersion; selected = sku;
  window.CatalogNative.selectProduct(sku);
  page.textContent = '正在加载详情…';
  try {
    const {data: item} = await request('/api/products/' + sku);
    if (version !== pageVersion) return;
    page.innerHTML = `<nav><button id="back">返回列表</button></nav><article><h2>${item.name}</h2><p>${item.description}</p><p>¥${item.price}</p><p id="stock">库存待查询</p><button id="inventory">查询实时库存</button><p id="error"></p></article>`;
    page.querySelector('#back').onclick = showList;
    page.querySelector('#inventory').onclick = refreshInventory;
  } catch (error) { if (version === pageVersion) showError(error, () => showDetail(sku)); }
}
async function refreshInventory() {
  const version = pageVersion, sku = selected, button = document.getElementById('inventory');
  button.disabled = true;
  document.getElementById('error').textContent = '';
  try {
    const {data: result, requestId} = await request('/api/inventory/' + sku);
    // long: 离开再回到同一商品也属于新的页面实例；旧成功和失败都不能更新新页面。
    if (version !== pageVersion || selected !== sku || !document.getElementById('stock')) return;
    if (result.sku !== sku || !Number.isInteger(result.stock) || result.stock < 0 || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId || '')) throw new Error('库存响应身份无效');
    // long: 页面消费Java缓存回执，并保留真实HTTP来源ID；重复刷新即使库存相同也能区分来源。
    const receipt = JSON.parse(window.CatalogNative.updateInventory(sku, result.stock, requestId));
    if (receipt.sku !== sku || receipt.stock !== result.stock || receipt.requestId !== requestId) throw new Error('库存缓存回执不匹配');
    document.getElementById('stock').textContent = `可售库存：${receipt.stock} 件`;
    document.getElementById('stock').dataset.sku = String(receipt.sku);
    document.getElementById('stock').dataset.requestId = receipt.requestId;
    button.textContent = '刷新库存';
  } catch (error) {
    if (version !== pageVersion) return;
    document.getElementById('error').textContent = error.message;
    button.textContent = '重试库存查询';
  } finally { button.disabled = false; }
}
document.getElementById('load').onclick = showList;
