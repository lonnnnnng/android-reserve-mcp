// long: 只有真实按钮触发一次固定HTTPS请求；超时由页面主动取消并保留状态，公网正文不由拦截器伪造。
async function runOwnedPublicRequest() {
  const button = document.getElementById('run'), status = document.getElementById('status');
  if (button.disabled) return;
  button.disabled = true;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
  status.textContent = 'PUBLIC_STARTED';
  try {
    const response = await fetch('https://raw.githubusercontent.com/android/views-widgets-samples/main/WebView/sampleData/weather.json', {cache:'no-store', signal:controller.signal});
    const data = await response.json();
    status.textContent = 'PUBLIC_DONE:' + response.status + ':' + JSON.stringify(data);
  } catch (error) { status.textContent = 'PUBLIC_ERROR:' + error.name + ':' + error.message; }
  finally { clearTimeout(timer); }
}
