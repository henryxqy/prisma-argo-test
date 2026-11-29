import { authorized, nodeUrl, subscriptionPath, SESSION_MS } from './argo-config.mjs';

const HEADERS = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const PAGE = [
  "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Prisma · 固定 Argo 隧道测试</title><style>",
  "*{box-sizing:border-box}body{font:16px/1.7 system-ui,sans-serif;background:#f4f7fb;color:#1e293b;margin:0;padding:25px 15px}main{max-width:980px;margin:auto;background:white;border:1px solid #dbe3ef;border-radius:16px;padding:28px}h1{line-height:1.3}p{margin:12px 0}button,input,textarea{font:inherit}input,textarea{border:1px solid #94a3b8;border-radius:7px;padding:9px;max-width:100%}input{width:390px}button{background:#166534;color:white;border:0;border-radius:7px;padding:10px 15px;margin:6px 7px 6px 0;cursor:pointer}button:disabled{background:#94a3b8;cursor:default}.stop{background:#9f1239}.notice{background:#eff6ff;border-left:4px solid #2563eb;padding:13px}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #e2e8f0;text-align:left;padding:9px;vertical-align:top}textarea{width:100%;height:90px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;max-height:350px;overflow:auto}code{background:#f1f5f9;padding:2px 5px}#error{color:#b91c1c}small{color:#64748b}.ok{color:#15803d}.bad{color:#b91c1c}details{margin:18px 0}#state{font-weight:700}",
  "</style></head><body><main>",
  "<h1>固定 Argo 隧道 · 15 分钟测试</h1>",
  "<p class=\"notice\">点击启动后运行一轮真实连接测试，并生成 VLESS + WebSocket + TLS 节点。每轮从点击开始计时，15 分钟后自动停止。保持页面打开不会延长时间。</p>",
  "<p id=\"state\">读取状态中…</p><p id=\"instance\"></p><p id=\"config\"></p>",
  "<table><tbody><tr><th>固定域名</th><td id=\"domain\">—</td></tr><tr><th>Xray 本机监听</th><td id=\"xray\">—</td></tr><tr><th>Cloudflare 连接</th><td id=\"edge\">—</td></tr><tr><th>域名到本实例</th><td id=\"host\">—</td></tr><tr><th>VLESS 实际转发</th><td id=\"forward\">—</td></tr></tbody></table>",
  "<p>Cloudflare 此域名的 Service 必须设置为 <code>http://127.0.0.1:8001</code>。</p>",
  "<p><label>管理密钥 ADMIN_KEY：<input id=\"key\" type=\"password\" autocomplete=\"off\" placeholder=\"填入你设置的管理密钥\"></label><button id=\"unlock\">验证管理密钥</button></p>",
  "<button id=\"start\" disabled>启动一轮测试</button><button class=\"stop\" id=\"stop\" disabled>停止本实例测试</button><button id=\"sub\" disabled>显示节点和订阅</button><button id=\"report\" disabled>下载运行报告</button>",
  "<p id=\"error\"></p><div id=\"subscription\" hidden><p>节点链接：</p><textarea id=\"node\" readonly></textarea><p>订阅网址（可导入客户端）：</p><textarea id=\"suburl\" readonly></textarea><button id=\"download\">下载订阅文件</button><p><small>节点和订阅网址包含访问凭据，请仅保存在自己的客户端。会话停止后，订阅仍可读取，但节点停止服务。</small></p></div>",
  "<details><summary>首次配置说明</summary><p>在 Prisma 项目的生产环境变量中填写下表，然后重新部署。GitHub Actions Secrets 不会自动成为服务的运行配置。</p>",
  "<table><tr><th>变量</th><th>填写内容</th></tr><tr><td>ARGO_AUTH</td><td>Cloudflare 固定隧道的完整 Tunnel Token</td></tr><tr><td>ARGO_DOMAIN</td><td>固定域名，不带 https:// 或路径</td></tr><tr><td>UUID</td><td>节点使用的 UUID</td></tr><tr><td>ADMIN_KEY</td><td>至少 24 位的随机管理密钥，与 Tunnel Token 分开设置</td></tr></table>",
  "<p>可以在你的浏览器本地生成后两项；生成结果只显示在本页，不会自动保存到平台。</p><button id=\"generate\">生成 UUID 和管理密钥</button><pre id=\"generated\"></pre>",
  "<p>本版本只测试 VLESS WS。Prisma 公网入口的 WebSocket 支持不参与这条链路：cloudflared 出站连接 Cloudflare，然后连接容器内的本机端口。长期在线和平台休眠后的恢复仍需验证。</p></details>",
  "<details open><summary>本实例运行日志（验证管理密钥后显示）</summary><pre id=\"logs\"></pre></details>",
  "</main><script>",
  "let key='',timer,instance,subText='';",
  "const el=id=>document.getElementById(id);",
  "const headers=()=>key?{'Authorization':'Bearer '+key}:{};",
  "async function api(path,method='GET'){",
  "  const response=await fetch(path,{method,cache:'no-store',headers:{...headers(),...(method==='POST'?{'X-Argo-Action':'1'}:{})}});",
  "  const data=await response.json();if(!response.ok)throw Error(data.error||'HTTP '+response.status);return data;",
  "}",
  "function showError(error){el('error').textContent=error.message;}",
  "async function refresh(){",
  "  const data=await api(key?'/api/private/status':'/api/status');",
  "  if(instance&&instance!==data.instance){key='';el('subscription').hidden=true;el('error').textContent='页面切换到了另一实例，请重新验证管理密钥；每个实例的测试有独立截止时间。';}",
  "  instance=data.instance;el('instance').textContent='实例 '+instance.slice(0,8);",
  "  const names={idle:'尚未启动',starting:'正在下载并启动',reconnecting:'正在连接或恢复',verifying:'正在验证实际连接',ready:'实际连接检查通过','verification-failed':'连接验证未通过',stopping:'正在停止',stopped:'已停止',expired:'本轮时间已到，已停止',failed:'本轮失败'};",
  "  el('state').textContent=(names[data.phase]||data.phase)+(data.active?' · 剩余 '+data.remainingSeconds+' 秒':'');",
  "  el('config').textContent=data.configured?'配置完整':(data.missing.length?'缺少：'+data.missing.join('、'):data.configurationError);",
  "  el('domain').textContent=data.domain||'未配置';",
  "  for(const [id,value]of [['xray',data.xrayListening],['edge',data.edgeConnected],['host',data.hostnameVerified],['forward',data.endToEndVerified]]){el(id).textContent=value?'通过':'尚未通过';el(id).className=value?'ok':'bad';}",
  "  el('start').disabled=!key||!data.configured||data.active;el('stop').disabled=!key||!data.active;",
  "  el('sub').disabled=!key||!data.configured;el('report').disabled=!key;",
  "  el('logs').textContent=(data.logs||[]).map(x=>x.time+' '+x.text).join('\\n');",
  "  if(data.error)el('error').textContent=data.error;",
  "  if(data.active&&!timer)timer=setInterval(()=>refresh().catch(showError),2500);",
  "  if(!data.active&&timer){clearInterval(timer);timer=undefined;}",
  "  return data;",
  "}",
  "el('unlock').onclick=async()=>{key=el('key').value.trim();try{await refresh();el('error').textContent='管理密钥已验证';}catch(error){key='';showError(error);}};",
  "el('start').onclick=async()=>{el('start').disabled=true;try{await api('/api/start','POST');await refresh();}catch(error){showError(error);}};",
  "el('stop').onclick=async()=>{try{await api('/api/stop','POST');await refresh();}catch(error){showError(error);}};",
  "el('sub').onclick=async()=>{try{const data=await api('/api/subscription');el('node').value=data.node;el('suburl').value=new URL(data.path,location.origin).href;subText=data.base64;el('subscription').hidden=false;if(!data.ready)el('error').textContent='订阅已生成；当前连接尚未全部验证通过。';}catch(error){showError(error);}};",
  "function save(text,name,type){const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([text],{type}));link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);}",
  "el('download').onclick=()=>save(subText,'prisma-argo-sub.txt','text/plain');",
  "el('report').onclick=async()=>{try{save(JSON.stringify(await api('/api/private/status'),null,2),'prisma-argo-runtime-report.json','application/json');}catch(error){showError(error);}};",
  "el('generate').onclick=()=>{const bytes=crypto.getRandomValues(new Uint8Array(24));el('generated').textContent='UUID='+crypto.randomUUID()+'\\nADMIN_KEY='+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');};",
  "refresh().catch(showError);",
  "</script></body></html>"
].join('\n');

export function createArgoHandler(runtime, { hold } = {}) {
  const json = (data, status = 200) => Response.json(data, { status, headers: HEADERS });
  return async request => {
    const url = new URL(request.url);
    const validKey = authorized(runtime.config?.adminKey, request.headers.get('authorization'));
    if (request.method === 'GET' && url.pathname === '/') return new Response(PAGE, { headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' } });
    if (request.method === 'GET' && url.pathname === '/healthz') return new Response('alive\n', { headers: HEADERS });
    if (request.method === 'GET' && url.pathname === '/readyz') {
      const status = runtime.status(); return json({ ready: status.ready }, status.ready ? 200 : 503);
    }
    if (request.method === 'GET' && ['/api/status', '/status'].includes(url.pathname)) return json(runtime.status());
    if (request.method === 'GET' && runtime.config && url.pathname === subscriptionPath(runtime.config)) {
      return new Response(Buffer.from(nodeUrl(runtime.config) + '\n').toString('base64'), {
        headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    if (!url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    if (!validKey) return json({ error: '管理密钥不正确，或配置尚未完整；请填写 ADMIN_KEY 并重新部署。' }, 401);
    if (request.method === 'GET' && url.pathname === '/api/private/status') return json(runtime.status(true));
    if (request.method === 'GET' && url.pathname === '/api/subscription') {
      const node = nodeUrl(runtime.config);
      return json({ node, base64: Buffer.from(node + '\n').toString('base64'), path: subscriptionPath(runtime.config), ready: runtime.status().ready });
    }
    if (request.method !== 'POST' || !['/api/start', '/api/stop'].includes(url.pathname)) return json({ error: 'Not found' }, 404);
    // TLS may terminate at Prisma's ingress, so the internal request scheme
    // need not match the browser's Origin. Bearer auth + this custom header
    // require a same-origin browser request (no CORS headers are returned).
    if (request.headers.get('X-Argo-Action') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid action request' }, 403);
    if (url.pathname === '/api/stop') { await runtime.stop(); return json(runtime.status(true)); }
    const existing = !!runtime.work;
    try {
      const work = runtime.start();
      if (!existing && hold) hold(work, SESSION_MS + 10_000);
    } catch (error) {
      runtime.requestStop('failed');
      return json({ error: String(error.message || error) }, 500);
    }
    return json(runtime.status(true), existing ? 200 : 202);
  };
}
