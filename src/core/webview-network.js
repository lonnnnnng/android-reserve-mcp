import { isIP } from 'node:net';

// long: 传输终态、HTTP结果和响应来源分开报告；没有终态或缓存命中不能算本轮公网成功。
export function classifyWebviewRequest(row) {
  const state = row.failure ? 'failed' : row.finished ? 'finished' : 'pending';
  const source = row.response?.fromServiceWorker ? 'service-worker' : row.response?.fromDiskCache ? 'disk-cache' : row.response?.fromPrefetchCache ? 'prefetch-cache' : row.servedFromCache ? 'cache' : row.response?.fromDiskCache === false && row.response?.fromServiceWorker === false && /^(h2|h3|http\/1\.[01])$/.test(row.response?.protocol || '') && row.encodedDataLength > 0 ? 'network-transfer-observed' : 'unreported';
  const error = row.failure?.errorText || '';
  const failureCategory = !row.failure ? null : /ERR_NAME_NOT_RESOLVED|ERR_DNS/.test(error) ? 'dns' : /ERR_CERT|ERR_SSL|ERR_TLS/.test(error) ? 'tls' : row.failure.canceled || /ERR_ABORTED/.test(error) ? 'canceled' : /TIMED_OUT/.test(error) ? 'timeout' : /CONNECTION|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|NETWORK_CHANGED/.test(error) ? 'connection' : 'other-network';
  return { state, phase: row.failure ? 'loading-failed' : row.finished ? 'complete' : row.response ? 'response-incomplete' : 'awaiting-response', source, failureCategory,
    httpOutcome: !row.response ? 'unobserved' : row.response.status >= 200 && row.response.status < 300 ? 'success' : row.response.status >= 300 && row.response.status < 400 ? 'redirect' : 'http-error' };
}

export function classifyPublicCapture({ requests = [], priorRequestIds = [], expectedUrl, captureClosed = false, partial = false, bodyValid = null }) {
  const prior = new Set(priorRequestIds);
  const candidates = requests.filter(row => !prior.has(row.requestId) && row.method === 'GET' && (row.url === expectedUrl || row.redirects?.some(hop => hop.url === expectedUrl)));
  let outcome;
  const request = candidates.length === 1 ? candidates[0] : null;
  const diagnostic = request ? classifyWebviewRequest(request) : null;
  if (captureClosed || partial) outcome = 'capture-incomplete';
  else if (!candidates.length) outcome = 'request-not-observed';
  else if (candidates.length !== 1) outcome = 'ambiguous-request';
  else if (request.failure) outcome = 'loading-failed';
  else if (!request.finished) outcome = request.response ? 'response-incomplete' : 'awaiting-response';
  else if (request.url !== expectedUrl || request.redirects?.length) outcome = 'redirected-target';
  else if (request.response?.status !== 200) outcome = 'http-non-200';
  else if (diagnostic.source === 'unreported') outcome = 'network-source-unconfirmed';
  else if (diagnostic.source !== 'network-transfer-observed') outcome = 'cache-or-service-worker';
  else if (bodyValid === false) outcome = 'body-invalid-or-unavailable';
  else outcome = bodyValid === true ? 'passed' : 'body-not-validated';
  return { outcome, passed: outcome === 'passed', candidates, requestId: request?.requestId ?? null, diagnostic,
    limitation: '只分类本采集窗口的新GET；网络错误按CDP原始errorText分类，不据pending猜测DNS/TLS根因' };
}

const finiteTime = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e12;
const duration = (start, end, scale = 1) => finiteTime(start) && finiteTime(end) && end >= start ? Math.round((end - start) * scale * 1000) / 1000 : null;

export function responseTransport(response = {}) {
  const result = {};
  if (typeof response.connectionReused === 'boolean') result.connectionReused = response.connectionReused;
  if (typeof response.remoteIPAddress === 'string') { const ip=response.remoteIPAddress.replace(/^\[([^\]]+)\]$/, '$1'); if (isIP(ip)) result.remoteIPAddress=ip; }
  if (Number.isInteger(response.remotePort) && response.remotePort > 0 && response.remotePort <= 65535) result.remotePort = response.remotePort;
  if (response.timing && typeof response.timing === 'object') {
    const timing = {};
    for (const field of ['requestTime','proxyStart','proxyEnd','dnsStart','dnsEnd','connectStart','connectEnd','sslStart','sslEnd','sendStart','sendEnd','receiveHeadersStart','receiveHeadersEnd']) {
      const value = response.timing[field];
      if (finiteTime(value) || value === -1) timing[field] = value;
    }
    result.timing = timing;
  }
  return result;
}

export function requestTiming(row, observation = {}, observedNow) {
  const t = row.response?.timing || {};
  // long: CDP事件是单调秒，ResourceTiming偏移是毫秒；宿主只计算事件到达后的观测时长，不能混用两个时钟。
  return {
    eventClock: 'cdp-monotonic-seconds', resourceTimingUnit: 'milliseconds-from-response.timing.requestTime',
    requestToResponseMs: duration(row.timestamp, row.responseTimestamp, 1000),
    requestToTerminalMs: duration(row.timestamp, row.terminalTimestamp, 1000),
    responseToTerminalMs: duration(row.responseTimestamp, row.terminalTimestamp, 1000),
    observedElapsedMs: duration(observation.start, observation.end ?? observedNow),
    pendingObservedMs: !row.finished && !row.failure ? duration(observation.start, observedNow) : null,
    // long: 复用连接不重新发生DNS/TCP/TLS，负值或缺失表示不可测，不用0冒充已验证耗时。
    dnsMs: row.response?.connectionReused ? null : duration(t.dnsStart, t.dnsEnd),
    connectMs: row.response?.connectionReused ? null : duration(t.connectStart, t.connectEnd),
    tlsMs: row.response?.connectionReused ? null : duration(t.sslStart, t.sslEnd),
    sendMs: duration(t.sendStart, t.sendEnd),
    waitForHeadersMs: duration(t.sendEnd, t.receiveHeadersStart),
    limitation: 'null表示缺失、负值、倒序或连接复用；connect可能包含TLS，不能求和。pending/缺response不证明DNS或TLS故障',
  };
}

// long: 响应头和终态可能由不同线程送达；窗口内成功必须同时具备两种宿主到达证据。
export function terminalObservedWithin(row, arrival, deadline) {
  if (!row || !arrival || !Number.isFinite(deadline) || !Number.isFinite(arrival.end) || arrival.end > deadline) return false;
  return !!row.failure || !!row.finished && Number.isFinite(arrival.response) && arrival.response <= deadline;
}
