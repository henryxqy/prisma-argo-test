import { randomUUID } from 'node:crypto';
import { runChecks } from './checks.mjs';

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Prisma · Argo 兼容性预检</title>
<style>
:root{color-scheme:light}*{box-sizing:border-box}body{font:16px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1e293b;background:#f4f7fb;margin:0;padding:36px 18px}main{max-width:980px;margin:auto;background:white;border:1px solid #e2e8f0;border-radius:18px;padding:30px}h1{font-size:28px;line-height:1.3;margin:10px 0 18px}p{margin:10px 0}.tag{color:#475569;font-size:13px;letter-spacing:.05em}.notice{background:#eff6ff;border-left:4px solid #3b82f6;padding:12px 16px;border-radius:5px}button,.download{font:inherit;border:0;border-radius:9px;padding:11px 19px;cursor:pointer;background:#166534;color:white;margin:16px 8px 12px 0}button:disabled{background:#94a3b8;cursor:default}.download{background:#334155;display:inline-block;text-decoration:none}#summary{font-weight:600}table{border-collapse:collapse;width:100%;font-size:14px;margin-top:15px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #e2e8f0;padding:12px 9px}td:last-child{white-space:pre-wrap;word-break:break-word}.pass{color:#15803d}.fail{color:#b91c1c}.skipped{color:#a16207}small{color:#64748b}code{background:#f1f5f9;padding:2px 5px;border-radius:4px}@media(max-width:650px){main{padding:18px}h1{font-size:23px}th,td{padding:9px 5px}table{font-size:12px}}
</style></head><body><main>
<div class="tag">PRISMA COMPUTE / COMPATIBILITY PROBE</div>
<h1>Argo 兼容性预检</h1>
<div class="notice">这是测试工具。它不会启动隧道，也不会创建代理节点或订阅。无需填写域名、Token 或 UUID。</div>
<p>点击后检查临时文件、子进程、本机端口、Cloudflare DNS 和 TCP 7844，并从官方 GitHub 下载 cloudflared 与 Xray，只执行版本命令。通常需要 1–2 分钟。</p>
<p><small>每个实例最多检测一轮；两份下载合计上限 192 MiB。检测后删除临时文件，不持续保活，不使用你的其他项目。</small></p>
<button id="run">开始检测</button><a class="download" href="/report.json" download="prisma-argo-report.json">下载检测报告</a>
<p id="summary">尚未检测</p><p id="runtime"><small></small></p>
<table><thead><tr><th>检查项</th><th>结果</th><th>详情</th></tr></thead><tbody id="results"></tbody></table>
<p id="message"></p>
<p><small>全部通过仅说明可以继续尝试适配 Argo。隧道握手、Token 验证、代理转发和休眠后的恢复均未验证。</small></p>
</main><script>
const run = document.getElementById('run');
const summary = document.getElementById('summary');
const message = document.getElementById('message');
let polling;
async function refresh(){
  const response = await fetch('/api/status', {cache:'no-store'});
  if(!response.ok) throw Error('状态读取失败：HTTP '+response.status);
  const data = await response.json();
  document.querySelector('#runtime small').textContent = [data.runtime, data.platform, data.arch, '实例 '+data.instance.slice(0,8)].join(' · ');
  document.getElementById('results').replaceChildren();
  for(const item of data.results){
    const tr=document.createElement('tr');
    const label=document.createElement('td'); label.textContent=item.label;
    const status=document.createElement('td'); status.textContent={pass:'通过',fail:'失败',skipped:'未检测'}[item.status]||item.status; status.className=item.status;
    const details=document.createElement('td'); details.textContent=item.detail;
    tr.append(label,status,details);document.getElementById('results').append(tr);
  }
  run.disabled=data.state!=='idle';
  summary.textContent={idle:'尚未检测',running:'检测中，请保持页面打开',finished:data.verdict==='preflight-passed'?'预检通过；尚未验证实际隧道':'检测完成，请查看失败或未检测的项目',error:'检测任务异常'}[data.state];
  message.textContent=data.error||data.warning||'';
  if(data.state==='running'&&!polling) polling=setInterval(()=>refresh().catch(showError),2000);
  if(data.state!=='running'&&polling){clearInterval(polling);polling=undefined;}
}
function showError(error){message.textContent=error.message+'。可刷新页面，或查看 Prisma 运行日志。';}
run.addEventListener('click',async()=>{
  run.disabled=true;
  try{
    const response=await fetch('/api/run',{method:'POST',headers:{'X-Probe-Run':'1'}});
    if(!response.ok) throw Error('任务启动失败：HTTP '+response.status);
    await refresh();
  }catch(error){showError(error);run.disabled=false;}
});
refresh().catch(showError);
</script></body></html>`;

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

export function createProbeHandler({ run = runChecks, hold, log = console.log } = {}) {
  const state = {
    instance: randomUUID(), state: 'idle', startedAt: null, finishedAt: null,
    runtime: globalThis.Bun ? `Bun ${globalThis.Bun.version}` : `Node ${process.versions.node}`,
    platform: process.platform, arch: process.arch, results: [],
    tunnelStarted: false, tunnelAuthenticated: false, endToEndVerified: false,
  };
  const json = (data, status = 200, extra = {}) => Response.json(data, {
    status, headers: { ...SECURITY_HEADERS, ...extra },
  });
  const start = () => {
    if (state.state !== 'idle') return;
    state.state = 'running'; state.startedAt = new Date().toISOString();
    const work = Promise.resolve().then(() => run({
      onResult(item) {
        state.results.push(item);
        log(`[probe] ${item.id}: ${item.status} ${item.detail.replaceAll('\n', ' ').slice(0, 500)}`);
      },
    })).then(report => {
      Object.assign(state, report, { state: 'finished', finishedAt: new Date().toISOString() });
      log(`[probe] Completed: ${state.verdict}; actual tunnel was NOT started.`);
    }).catch(error => {
      state.state = 'error'; state.error = String(error?.message || error).slice(0, 500);
      state.finishedAt = new Date().toISOString();
      log(`[probe] Job failed: ${state.error}`);
    });
    if (hold) {
      try { hold(work); }
      catch { state.warning = '后台任务保活接口不可用；检测可能被平台暂停。'; }
    }
  };
  return async request => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/healthz') return new Response('alive\n', { headers: SECURITY_HEADERS });
    if (request.method === 'GET' && url.pathname === '/') return new Response(PAGE, { headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' } });
    if (request.method === 'GET' && ['/api/status', '/report.json'].includes(url.pathname)) {
      return json(state, 200, url.pathname === '/report.json' ? { 'Content-Disposition': 'attachment; filename="prisma-argo-report.json"' } : {});
    }
    if (request.method === 'POST' && url.pathname === '/api/run') {
      if (request.headers.get('X-Probe-Run') !== '1') return json({ error: 'Missing X-Probe-Run header' }, 403);
      const fresh = state.state === 'idle';
      start();
      return json(state, fresh ? 202 : 200);
    }
    return json({ error: 'Not found' }, 404);
  };
}
