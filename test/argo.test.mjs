import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { readArgoConfig, authorized, nodeUrl, subscriptionPath, xrayConfig, redact, wsPath } from '../src/argo-config.mjs';
import { createOrigin, verifyHostname, verifyForwarding, vlessRequest } from '../src/argo-network.mjs';
import { ArgoRuntime } from '../src/argo-runtime.mjs';
import { createArgoHandler } from '../src/argo-web.mjs';
import { tcpCheck } from '../src/checks.mjs';

const values = { argoAuth: 'eyJ'+ 'A'.repeat(70), argoDomain: 'argo.example.com', uuid: 'a034976b-587e-49cd-a54e-252a48e472e6', adminKey: 'test-admin-key-'+'x'.repeat(32) };
const config = readArgoConfig(values).config;
const fixture = fileURLToPath(new URL('./fixtures/native.mjs', import.meta.url));
async function ports() {
  const servers = [];
  for (let i = 0; i < 3; i++) {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); servers.push(server);
  }
  const [origin,xray,metrics] = servers.map(x => x.address().port);
  await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
  return { origin,xray,metrics };
}
async function until(check, milliseconds = 3500) {
  const end = Date.now()+milliseconds;
  while (Date.now()<end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve,20)); }
  assert.fail('Condition did not become true before timeout');
}
async function runtime(options = {}) {
  const selected = await ports();
  return new ArgoRuntime(values, {
    ports: selected, log() {},
    policy: { tickMs: 35, restartBaseMs: 20, verifyEveryMs: 70, disconnectedMs: 1500, ...options.policy },
    prepare: async () => ({ xray: { command: process.execPath,args:[fixture,'xray'] }, tunnel: { command: process.execPath,args:[fixture,options.flaky?'tunnel-flaky':'tunnel'] } }),
    checkHostname: async (_config,nonce) => {
      const r=await fetch(`http://127.0.0.1:${selected.origin}/__argo_probe/${nonce}`);
      assert.equal(await r.text(),`argo-origin:${nonce}`); return true;
    },
    checkForwarding: async () => true, // The lifecycle test does not claim a real public proxy.
    ...options,
  });
}

test('Config requires all four values and validates without revealing them', () => {
  assert.equal(readArgoConfig({}).missing.length,4);
  assert.equal(readArgoConfig(values).error,null);
  for (const [key,value] of [['argoDomain','http://localhost:8001'],['uuid','bad'],['adminKey','short'],['argoAuth','bad token']]) {
    const result=readArgoConfig({...values,[key]:value}); assert.equal(result.config,null); assert.ok(result.error);
  }
  assert.equal(authorized(values.adminKey,'Bearer '+values.adminKey),true);
  assert.equal(authorized(values.adminKey,'Bearer wrong'),false);
  const output=redact(`${values.argoAuth} ${values.uuid} ${values.adminKey}`,config);
  for (const value of Object.values(values).filter(v=>v!==values.argoDomain)) assert.ok(!output.includes(value));
});

test('Node URI, private Xray listener and VLESS request agree', () => {
  const uri=new URL(nodeUrl(config));
  assert.equal(uri.hostname,config.argoDomain); assert.equal(uri.searchParams.get('path'),wsPath(config));
  assert.equal(uri.searchParams.get('security'),'tls');
  const native=xrayConfig(config); assert.equal(native.inbounds[0].listen,'127.0.0.1');
  assert.equal(native.inbounds[0].settings.clients[0].id,config.uuid);
  assert.equal(native.inbounds[0].streamSettings.wsSettings.path,wsPath(config));
  const frame=vlessRequest(config.uuid);
  assert.equal(frame.subarray(1,17).toString('hex'),config.uuid.replaceAll('-',''));
  assert.equal(frame[18],1); assert.equal(frame.readUInt16BE(19),80); assert.equal(frame[21],2);
  assert.match(frame.toString('latin1'),/Host: example.com/);
  assert.match(subscriptionPath(config),/^\/sub\/[a-f0-9]{64}$/);
});

test('Management routes are authenticated; public status cannot leak credentials', async () => {
  let calls=0;
  const fake={config,work:null,status:()=>({configured:true,ready:false,missing:[]}),start:()=>{calls++;return Promise.resolve();},requestStop(){},stop:async()=>{}};
  const handler=createArgoHandler(fake);
  const request=(path,opts={})=>handler(new Request('https://app.example'+path,opts));
  assert.equal((await request('/api/start',{method:'POST'})).status,401);
  assert.equal((await request('/api/start',{method:'POST',headers:{Authorization:'Bearer '+config.adminKey}})).status,403);
  assert.equal((await request('/api/start',{method:'POST',headers:{Authorization:'Bearer '+config.adminKey,'X-Argo-Action':'1','Sec-Fetch-Site':'cross-site',Origin:'https://other.example'}})).status,403);
  assert.equal(calls,0);
  const status=await (await request('/api/status')).text();
  for(const value of [config.uuid,config.adminKey,config.argoAuth])assert.ok(!status.includes(value));
  const headers={Authorization:'Bearer '+config.adminKey};
  const subscription=await (await request('/api/subscription',{headers})).json();
  assert.equal(subscription.ready,false); assert.match(subscription.node,/^vless:/);
  assert.equal((await request('/sub/wrong')).status,404);
  assert.equal(Buffer.from(await (await request(subscription.path)).text(),'base64').toString().trim(),subscription.node);
  const html=await (await request('/')).text(); new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
  // Prisma can terminate HTTPS before forwarding an internal HTTP request.
  const internal=new Request('http://app.example/api/start',{method:'POST',headers:{...headers,'X-Argo-Action':'1','Sec-Fetch-Site':'same-origin',Origin:'https://app.example'}});
  assert.equal((await handler(internal)).status,202);assert.equal(calls,1);
});

test('Chinese HTML survives ASCII Unicode escaping in the bundled module', async () => {
  const source=await fs.readFile(new URL('../src/argo-web.mjs',import.meta.url),'utf8');
  // Reproduce a bundler emitting ASCII Unicode escapes in JavaScript source.
  const ascii=source.replace(/[^\x00-\x7f]/g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))
    .replace("'./argo-config.mjs'",JSON.stringify(new URL('../src/argo-config.mjs',import.meta.url).href));
  const compiled=await import('data:text/javascript;base64,'+Buffer.from(ascii).toString('base64'));
  const response=await compiled.createArgoHandler({config:null})(new Request('https://app.example/'));
  const html=await response.text();
  assert.match(html,/固定 Argo 隧道/);
  assert.match(html,/验证管理密钥/);
  assert.doesNotMatch(html,/\\u[0-9a-f]{4}/i);
  new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});

test('Lifecycle runs real children, restarts an exited connector, and cleans up ports and secrets', {timeout:10_000}, async () => {
  const r=await runtime(); const work=r.start();
  try {
    await until(()=>r.status().ready);
    const first=r.records.tunnel.child.pid, dir=r.dir;
    assert.equal((await fs.stat(dir+'/tunnel-token')).mode&0o777,0o600);
    r.records.tunnel.child.kill('SIGKILL');
    await until(()=>r.state.restarts.tunnel===1 && r.status().ready);
    assert.notEqual(r.records.tunnel.child.pid,first);
    const publicState=JSON.stringify(r.status(true));
    for(const value of [config.uuid,config.adminKey,config.argoAuth])assert.ok(!publicState.includes(value));
    await r.stop(); await work;
    assert.equal(r.status().ready,false);assert.equal(r.status().phase,'stopped');
    await assert.rejects(fs.stat(dir));
    await assert.rejects(tcpCheck('127.0.0.1',r.ports.origin,200));
    await assert.rejects(tcpCheck('127.0.0.1',r.ports.xray,200));
    await assert.rejects(tcpCheck('127.0.0.1',r.ports.metrics,200));
  } finally { await r.stop(); }
});

test('A hostname proof failure never reports readiness', {timeout:8000}, async () => {
  const r=await runtime({checkHostname:async()=>{throw Error('wrong origin');}});r.start();
  try {
    await until(()=>r.state.phase==='verification-failed');
    assert.equal(r.status().ready,false);assert.equal(r.state.endToEndVerified,false);
  } finally {await r.stop();}
});

test('A healthy run stays active beyond the former 15-minute boundary until manual stop', {timeout:8000}, async () => {
  let advance=0;
  const r=await runtime({now:()=>Date.now()+advance});
  const work=r.start();
  try {
    await until(()=>r.status().ready);
    advance=16*60*1000;
    for(let i=0;i<20;i++){
      const state=r.status();
      assert.equal(state.active,true);assert.equal(state.ready,true);
      assert.ok(state.runningSeconds>=16*60);assert.equal(state.timeLimitSeconds,null);
      assert.equal('deadlineAt' in state,false);assert.equal('remainingSeconds' in state,false);
    }
    r.assertActive();assert.equal(r.controller.signal.aborted,false);assert.equal(r.start(),work);
  } finally {await r.stop();}
  await work;assert.equal(r.status().phase,'stopped');assert.equal(r.work,null);
});

test('The keep-awake hook follows one run promise and is released by manual stop', async () => {
  let release,held,count=0;
  const work=new Promise(resolve=>{release=resolve;});
  const fake={config,work:null,status:()=>({ready:false}),start(){this.work=work;return work;},requestStop(){},async stop(){release();await work;this.work=null;}};
  const handler=createArgoHandler(fake,{hold(...args){held=args;count++;}});
  const action=path=>handler(new Request('https://app.example'+path,{method:'POST',headers:{Authorization:'Bearer '+config.adminKey,'X-Argo-Action':'1'}}));
  assert.equal((await action('/api/start')).status,202);
  assert.equal((await action('/api/start')).status,200);
  assert.equal(count,1);assert.equal(held.length,1);assert.equal(held[0],work);
  let settled=false;work.then(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);
  assert.equal((await action('/api/stop')).status,200);assert.equal(settled,true);
});

test('An abort during preparation cleans up and starts no native process', {timeout:8000}, async () => {
  const r=await runtime({prepare:async(_dir,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('canceled')),{once:true}))});
  r.start();await until(()=>r.dir);
  const dir=r.dir;await r.stop();assert.equal(Object.keys(r.records).length,0);await assert.rejects(fs.stat(dir));
});

test('Repeated native exits stop at the per-session restart limit', {timeout:10_000}, async t => {
  const r=await runtime({flaky:true});
  t.after(()=>r.stop());t.signal.addEventListener('abort',()=>r.requestStop(),{once:true});
  await r.start();assert.equal(r.status().phase,'failed');assert.equal(r.state.restarts.tunnel,3);
  assert.match(r.state.error,/3-restart/);assert.equal(r.status().ready,false);
});

test('A child that stays alive without a listener is restarted and bounded', {timeout:10_000}, async t => {
  const r=await runtime({
    policy:{tickMs:25,restartBaseMs:10,verifyEveryMs:70,disconnectedMs:140},
    prepare:async()=>({xray:{command:process.execPath,args:[fixture,'xray-idle']},tunnel:{command:process.execPath,args:[fixture,'tunnel']}}),
  });
  t.after(()=>r.stop());t.signal.addEventListener('abort',()=>r.requestStop(),{once:true});
  await r.start();assert.equal(r.status().phase,'failed');assert.equal(r.state.restarts.xray,3);
  assert.match(r.state.error,/3-restart/);assert.equal(r.status().ready,false);
});

test('Local origin forwards an allowed HTTP upgrade and its initial bytes', {timeout:5000}, async () => {
  const selected=await ports();
  const upstream=http.createServer();
  upstream.on('upgrade',(_req,socket,head)=>{socket.end(Buffer.concat([Buffer.from('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'),head]));});
  await new Promise(resolve=>upstream.listen(selected.xray,'127.0.0.1',resolve));
  const origin=createOrigin({config,nonce:'local-nonce',ports:selected});await origin.listen();
  try {
    const result=await new Promise((resolve,reject)=>{
      const client=net.createConnection({host:'127.0.0.1',port:selected.origin});let text='';
      client.once('connect',()=>client.write(`GET ${wsPath(config)} HTTP/1.1\r\nHost: argo.example.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\ninitial-data`));
      client.on('data',chunk=>text+=chunk.toString());client.once('end',()=>resolve(text));client.once('error',reject);
      client.setTimeout(2000,()=>client.destroy(Error('upgrade timed out')));
    });
    assert.match(result,/101 Switching Protocols/);assert.match(result,/initial-data/);
    const response=await fetch(`http://127.0.0.1:${selected.origin}/__argo_probe/wrong`);assert.equal(response.status,404);
  } finally {await origin.close();await new Promise(resolve=>upstream.close(resolve));}
});

test('Hostname check rejects other origins and redirects', async () => {
  const signal=new AbortController().signal;
  assert.equal(await verifyHostname(config,'nonce',signal,async()=>new Response('argo-origin:nonce')),true);
  await assert.rejects(verifyHostname(config,'nonce',signal,async()=>new Response('another-app')),/another origin/);
  await assert.rejects(verifyHostname(config,'nonce',signal,async()=>new Response(null,{status:302})),/302/);
});

test('VLESS forwarding check handles a fragmented reply and rejects a bad version', async () => {
  function socketClass(version) {
    return class extends EventTarget {
      constructor(url){super();assert.equal(url,`wss://${config.argoDomain}${wsPath(config)}`);queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
      send(bytes){
        assert.equal(Buffer.from(bytes)[0],0);
        const response=Buffer.from([version,0,...Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok')]);
        for(const chunk of [response.subarray(0,1),response.subarray(1,5),response.subarray(5)]){
          const copy=Uint8Array.from(chunk);this.dispatchEvent(new MessageEvent('message',{data:copy.buffer}));
        }
      }
      close(){}
    };
  }
  const signal=new AbortController().signal;
  assert.equal(await verifyForwarding(config,signal,{WebSocketImpl:socketClass(0)}),true);
  await assert.rejects(verifyForwarding(config,signal,{WebSocketImpl:socketClass(1)}),/version/);
});
