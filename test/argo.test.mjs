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
    policy: { sessionMs: 8000, tickMs: 35, restartBaseMs: 20, verifyEveryMs: 70, disconnectedMs: 1500, ...options.policy },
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

test('Fixed deadline is not extended by status requests and terminates the session', {timeout:8000}, async () => {
  const r=await runtime({policy:{sessionMs:1000,tickMs:25,restartBaseMs:10,verifyEveryMs:60,disconnectedMs:1500}});
  const work=r.start(),deadline=r.state.deadlineAt;
  await until(()=>r.records.tunnel?.child);
  for(let i=0;i<20;i++)assert.equal(r.status().deadlineAt,deadline);
  await work;assert.equal(r.status().phase,'expired');assert.equal(r.work,null);assert.equal(r.status().ready,false);
});

test('An abort during preparation cleans up and starts no native process', {timeout:8000}, async () => {
  const r=await runtime({prepare:async(_dir,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('canceled')),{once:true}))});
  r.start();await until(()=>r.dir);
  const dir=r.dir;await r.stop();assert.equal(Object.keys(r.records).length,0);await assert.rejects(fs.stat(dir));
});

test('Repeated native exits stop at the per-session restart limit', {timeout:10_000}, async () => {
  const r=await runtime({flaky:true});
  await r.start();assert.equal(r.status().phase,'failed');assert.equal(r.state.restarts.tunnel,3);
  assert.match(r.state.error,/3-restart/);assert.equal(r.status().ready,false);
});

test('A child that stays alive without a listener is restarted and bounded', {timeout:10_000}, async () => {
  const r=await runtime({
    policy:{sessionMs:6000,tickMs:25,restartBaseMs:10,verifyEveryMs:70,disconnectedMs:140},
    prepare:async()=>({xray:{command:process.execPath,args:[fixture,'xray-idle']},tunnel:{command:process.execPath,args:[fixture,'tunnel']}}),
  });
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
