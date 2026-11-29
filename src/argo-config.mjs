import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_MS = 15 * 60 * 1000;
export const PORTS = Object.freeze({ origin: 8001, xray: 3001, metrics: 20241 });
export const VERSIONS = Object.freeze({ cloudflared: '2026.11.2', xray: '26.11.9' });

export function readArgoConfig(values = {}) {
  const names = { argoAuth: 'ARGO_AUTH', argoDomain: 'ARGO_DOMAIN', uuid: 'UUID', adminKey: 'ADMIN_KEY' };
  const text = {};
  for (const key of Object.keys(names)) {
    const value = values[key];
    text[key] = typeof value === 'string' ? value.trim() : '';
  }
  const missing = Object.keys(names).filter(k => !text[k]).map(k => names[k]);
  if (missing.length) return { config: null, missing, error: '请设置缺少的生产环境变量，然后重新部署。' };
  text.argoDomain = text.argoDomain.toLowerCase();
  const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  let error;
  if (!hostname.test(text.argoDomain)) error = 'ARGO_DOMAIN 必须是域名，不含 https://、端口或路径。';
  else if (!/^[A-Za-z0-9._~+/=-]{40,8192}$/.test(text.argoAuth)) error = 'ARGO_AUTH 格式无效：填写完整 Tunnel Token。';
  else if (!uuid.test(text.uuid)) error = 'UUID 格式无效：请填写标准 UUID。';
  else if (text.adminKey.length < 24 || /\s/.test(text.adminKey)) error = 'ADMIN_KEY 至少 24 个字符，且不包含空白。';
  if (error) return { config: null, missing: [], error };
  text.uuid = text.uuid.toLowerCase();
  return { config: Object.freeze(text), missing: [], error: null };
}

export function authorized(key, authorization) {
  if (!key || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(key), digest(authorization.slice(7)));
}

export function wsPath(config) { return `/vless-${config.uuid}`; }
export function subscriptionPath(config) {
  return `/sub/${createHmac('sha256', config.adminKey).update(`prisma-argo:${config.uuid}`).digest('hex')}`;
}
export function nodeUrl(config) {
  const query = new URLSearchParams({
    encryption: 'none', security: 'tls', sni: config.argoDomain,
    type: 'ws', host: config.argoDomain, path: wsPath(config), alpn: 'http/1.1',
  });
  return `vless://${config.uuid}@${config.argoDomain}:443?${query}#Prisma-Argo`;
}

export function xrayConfig(config, port = PORTS.xray) {
  return {
    log: { loglevel: 'warning' },
    inbounds: [{
      tag: 'vless-ws', listen: '127.0.0.1', port, protocol: 'vless',
      settings: { clients: [{ id: config.uuid }], decryption: 'none' },
      streamSettings: { network: 'ws', security: 'none', wsSettings: { path: wsPath(config) } },
    }],
    outbounds: [{ protocol: 'freedom', tag: 'direct' }, { protocol: 'blackhole', tag: 'blocked' }],
    routing: { domainStrategy: 'IPIfNonMatch', rules: [{
      type: 'field', ip: ['0.0.0.0/8', '10.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'],
      outboundTag: 'blocked',
    }] },
  };
}

export function redact(value, config = {}, extra = []) {
  let result = String(value);
  for (const secret of [config.argoAuth, config.uuid, config.adminKey, ...extra].filter(Boolean)) {
    result = result.split(secret).join('[REDACTED]');
  }
  return result.replace(/eyJ[A-Za-z0-9_+/.=-]{30,}/g, '[REDACTED-TOKEN]').slice(0, 1200);
}
