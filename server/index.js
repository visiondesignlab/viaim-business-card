import express from 'express';
import QRCode from 'qrcode';
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIPv4 } from 'node:net';
import { promisify } from 'node:util';
import { cardFilename, FORMATS, renderCard, SCALES } from './card.js';
import { cardData, defaults, normalizeFields, requiredCardDetails, resolveFields, titleKey } from './fields.js';
import { feishu } from './feishu.js';
import { localFeishu } from './local-feishu.js';
import { digest, openStore, randomId } from './store.js';

const demo = process.argv.includes('--demo');
const local = process.argv.includes('--local-feishu');
const webTest = process.argv.includes('--local-feishu-web');
const localMode = demo || local || webTest;
const webOAuth = !demo && !local;
if ([demo, local, webTest].filter(Boolean).length > 1) throw new Error('请选择一种本地启动模式。');
const port = Number(process.env.PORT || (webTest ? 4198 : (local ? 4189 : 4187)));
const demoLanHost = demo && process.env.CARD_DEMO_LAN_HOST;
if (demoLanHost && (!isIPv4(demoLanHost) || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(demoLanHost))) {
  throw new Error('CARD_DEMO_LAN_HOST 必须是局域网 IPv4 地址。');
}
const localHost = demoLanHost || '127.0.0.1';
const resumePort = local && process.env.FEISHU_LOCAL_RESUME_PORT
  ? Number(process.env.FEISHU_LOCAL_RESUME_PORT) : 0;
if (resumePort && (!Number.isInteger(resumePort) || resumePort < 1024 || resumePort > 65535 || resumePort === port)) {
  throw new Error('本地试用迁移来源端口无效。');
}
const previousStaffCookie = 'card_' + resumePort + '_staff';
const origin = new URL(localMode ? 'http://' + localHost + ':' + port : process.env.APP_ORIGIN);
if (!localMode && (origin.protocol !== 'https:' || origin.href !== origin.origin + '/')) {
  throw new Error('APP_ORIGIN 必须是 HTTPS 站点来源，且不含路径。');
}

const configuredOpenIds = process.env.FEISHU_ALLOWED_OPEN_IDS || process.env.FEISHU_ALLOWED_OPEN_ID;
const config = {
  appId: process.env.FEISHU_APP_ID, appSecret: process.env.FEISHU_APP_SECRET,
  tenant: process.env.FEISHU_TENANT_KEY,
  allowedOpenIds: new Set(configuredOpenIds ? configuredOpenIds.split(',').map(id => id.trim()) : []),
  redirectUri: origin.origin + '/auth/callback',
  emailDomain: (process.env.CARD_EMAIL_DOMAIN || 'viaim.ai').toLowerCase(),
  userScopes: process.env.FEISHU_USER_SCOPES ??
    'contact:contact.base:readonly contact:user.base:readonly contact:user.employee:readonly contact:user.phone:readonly'
};
const secret = process.env.CARD_DATA_KEY ?? '';
const key = localMode ? randomBytes(32) : Buffer.from(secret, 'base64url');
if (webOAuth && (!config.appId || !config.appSecret || !config.tenant)) {
  throw new Error('请配置飞书 App ID、App Secret 和租户 Key。');
}
if ([...config.allowedOpenIds].some(id => !/^ou_[\w-]{8,128}$/.test(id))) {
  throw new Error('FEISHU_ALLOWED_OPEN_IDS 必须是以逗号分隔的有效飞书 Open ID。');
}
if (!localMode && (key.length !== 32 || key.toString('base64url') !== secret)) {
  throw new Error('请配置 32 字节 CARD_DATA_KEY。');
}

const officeConfig = JSON.parse(readFileSync(
  process.env.CARD_OFFICES_FILE || new URL('../config.offices.json', import.meta.url), 'utf8'
));
const officeIndex = new Map(officeConfig.offices.map(office => [office.id, office]));
if (officeIndex.size !== officeConfig.offices.length || !officeIndex.has(officeConfig.headquarters)) {
  throw new Error('请检查办公地址和总部配置。');
}
const titleConfig = JSON.parse(readFileSync(
  process.env.CARD_JOB_TITLES_FILE || new URL('../config.job-titles.json', import.meta.url), 'utf8'
));
const titleMap = new Map(Object.entries(titleConfig).map(([source, target]) => [titleKey(source), target]));
if (demo) titleMap.set('产品设计师', 'Product Designer');
const provider = demo ? null : local ? await localFeishu(config.emailDomain) : feishu(config);
const dbPath = localMode ? ':memory:' : resolve(process.env.CARD_DB || 'data/cards.sqlite');
if (!localMode) {
  process.umask(0o077);
  mkdirSync(dirname(dbPath), { recursive: true });
}
const store = openStore(dbPath, key);
const scrypt = promisify(scryptCallback);
const hours = n => n * 3600 * 1000;
const sessionLength = hours(8);
const syncInterval = 5 * 60_000;
const idPattern = /^[\w-]{32}$/;
const noncePattern = /^[\w-]{43}$/;
const development = {
  name: '林晓', englishName: 'Alex Lin', title: '产品设计师',
  email: 'alex.lin@example.com', phone: '+8613800000000', city: '上海', country: 'CN'
};
const cookieName = (name, scoped = false) => localMode ? 'card_' + port + '_' + name :
  (scoped ? '__Secure-card_' : '__Host-card_') + name;
const cookieOptions = { httpOnly: true, secure: !localMode, sameSite: 'lax' };
const staffCookie = cookieName('staff');
const stateCookie = cookieName('login');
const grantCookie = cookieName('grant', true);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const stop = (status, message) => { throw new HttpError(status, message); };
const requireFormat = format => {
  if (!FORMATS.has(format)) stop(400, '请选择名片版本。');
};
function getCookie(req, name) {
  const match = req.get('cookie')?.split(';').map(item => item.trim())
    .find(item => item.startsWith(name + '='));
  const value = match?.slice(name.length + 1);
  return noncePattern.test(value ?? '') ? value : '';
}

function fieldsOf(input, legacy = false) {
  try {
    return normalizeFields(input, officeIndex, legacy);
  } catch (error) {
    stop(400, error.message);
  }
}

function resolvedFields(staff, fields) {
  return resolveFields(staff.profile, fields, officeConfig, titleMap);
}

function compose(staff, fields, edition) {
  return cardData(staff.profile, fields, resolvedFields(staff, fields), officeIndex, officeConfig, edition);
}

function setStaff(res, owner, credentials = null) {
  const maxAge = credentials ? Math.min(sessionLength, credentials.duration - 10_000) : sessionLength;
  if (!Number.isFinite(maxAge) || maxAge <= 0) stop(401, '飞书登录凭证已过期。');
  const info = local ? { local: true } : credentials
    ? { token: credentials.token, basic: credentials.basic } : null;
  res.cookie(staffCookie, store.startSession(owner, Date.now() + maxAge, info),
    { ...cookieOptions, path: '/', maxAge });
}

const refreshing = new Map();
function refresh(owner, credentials, options) {
  if (!refreshing.has(owner)) {
    refreshing.set(owner, provider.profile(owner, credentials?.token, credentials?.basic, options).then(profile => {
      if (!profile) {
        store.clearSessions(owner);
        stop(403, '此飞书账号当前没有访问权限。');
      }
      const existing = store.card(owner);
      const saved = { fields: existing?.fields ?? defaults, profile, checkedAt: Date.now() };
      store.saveCard(owner, saved);
      return saved;
    }).finally(() => refreshing.delete(owner)));
  }
  return refreshing.get(owner);
}

const app = express();
app.disable('x-powered-by');
if (!localMode && process.env.TRUST_PROXY_HOPS) {
  const hops = Number(process.env.TRUST_PROXY_HOPS);
  if (!Number.isSafeInteger(hops) || hops < 1 || hops > 5) throw new Error('TRUST_PROXY_HOPS 必须为 1–5。');
  app.set('trust proxy', hops);
}

app.use((req, res, next) => {
  if (req.get('host') !== origin.host) return res.sendStatus(421);
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'sha256-441zG27rExd4/il+NvIqyL8zFx5XmyNQtE381kSkUJk=' 'sha256-nzTgYzXYDNe6BAHiiI7NNlfK8n/auuOAhh2t92YvuXo='; font-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow'
  });
  if (!localMode) res.set('Strict-Transport-Security', 'max-age=31536000');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin.origin) {
    return next(new HttpError(403, '请求来源无效。请从名片页面重试。'));
  }
  next();
});

app.use(express.json({ limit: '8kb' }));
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
app.get('/vendor/jsqr.js', (req, res) =>
  res.sendFile(fileURLToPath(new URL('../node_modules/jsqr/dist/jsQR.js', import.meta.url)))
);
app.use(express.static(publicDir, { index: false }));

function limit(keyName, count, period) {
  if (store.hit(keyName, period) > count) stop(429, '操作过于频繁，请稍后重试。');
}

app.get('/auth/feishu', (req, res) => {
  if (!webOAuth) return res.redirect('/');
  limit('login:' + req.ip, 60, 60_000);
  const consent = req.query.consent === '1';
  const proof = randomId(32);
  const state = randomId(32);
  const verifier = randomId(48);
  store.createState(state, proof, (consent ? 'consent:' : '') + verifier, Date.now() + 10 * 60_000);
  res.cookie(stateCookie, proof, { ...cookieOptions, path: '/', maxAge: 10 * 60_000 });
  res.redirect(provider.authorizeUrl(state, verifier, consent));
});

app.get('/auth/callback', async (req, res) => {
  if (!webOAuth) return res.redirect('/');
  const { code, state, error } = req.query;
  const proof = getCookie(req, stateCookie);
  res.clearCookie(stateCookie, { ...cookieOptions, path: '/' });
  if (typeof state !== 'string' || !noncePattern.test(state) || !proof) return res.redirect('/?login=expired');
  const storedVerifier = store.consumeState(state, proof);
  if (!storedVerifier) return res.redirect('/?login=expired');
  const wasConsent = storedVerifier.startsWith('consent:');
  const verifier = wasConsent ? storedVerifier.slice('consent:'.length) : storedVerifier;
  if (error || typeof code !== 'string' || code.length > 512) return res.redirect('/?login=denied');
  try {
    const credentials = await provider.identity(code, verifier);
    if (!credentials) return res.redirect('/?login=denied');
    const { owner } = credentials;
    await refresh(owner, credentials, { allowMissingScope: wasConsent });
    store.logout(getCookie(req, staffCookie));
    setStaff(res, owner, credentials);
    res.redirect('/');
  } catch (err) {
    if (err?.code === 'FEISHU_SCOPE_MISSING' && !wasConsent) {
      return res.redirect('/auth/feishu?consent=1');
    }
    if (!(err instanceof HttpError)) console.error('Feishu sign-in:', err.message);
    res.redirect('/?login=' + (err.status === 403 ? 'denied' : 'unavailable'));
  }
});

const pendingLocal = new Map();
if (local) {
  setInterval(() => {
    for (const [proof, challenge] of pendingLocal) {
      if (challenge.expires <= Date.now()) pendingLocal.delete(proof);
    }
  }, 60_000).unref();
}

app.post('/auth/local/start', async (req, res) => {
  if (!local) return res.sendStatus(404);
  limit('local-login:' + req.ip, 8, 60_000);
  const challenge = await provider.authorize();
  const proof = randomId(32);
  pendingLocal.delete(getCookie(req, stateCookie));
  pendingLocal.set(proof, challenge);
  res.cookie(stateCookie, proof, { ...cookieOptions, path: '/', maxAge: challenge.expires - Date.now() });
  res.json({ url: challenge.url, qr: '/auth/local/qr' });
});

function localChallenge(req) {
  const proof = getCookie(req, stateCookie);
  const challenge = pendingLocal.get(proof);
  if (!challenge || challenge.expires <= Date.now()) stop(410, '本次授权已过期，请重新获取二维码。');
  return { proof, challenge };
}

app.get('/auth/local/qr', async (req, res) => {
  if (!local) return res.sendStatus(404);
  const { challenge } = localChallenge(req);
  const image = await QRCode.toBuffer(challenge.url, { width: 256, margin: 3 });
  res.type('png').send(image);
});

app.post('/auth/local/finish', async (req, res) => {
  if (!local) return res.sendStatus(404);
  limit('local-complete:' + req.ip, 15, 60_000);
  const { proof, challenge } = localChallenge(req);
  if (challenge.pending) return res.status(202).json({ pending: true });
  challenge.pending = true;
  try {
    if (!challenge.authorized) {
      challenge.authorized = await provider.complete(challenge.code);
      if (!challenge.authorized) return res.status(202).json({ pending: true });
    }
    await refresh(provider.owner);
    if (pendingLocal.get(proof) !== challenge) stop(410, '请完成最新一次飞书授权。');
    pendingLocal.delete(proof);
    store.logout(getCookie(req, staffCookie));
    setStaff(res, provider.owner);
    res.clearCookie(stateCookie, { ...cookieOptions, path: '/' });
    res.json({ pending: false });
  } finally {
    challenge.pending = false;
  }
});

app.post('/auth/local/resume', async (req, res) => {
  if (!resumePort) return res.sendStatus(404);
  const proof = getCookie(req, previousStaffCookie);
  if (!proof) stop(401, '请先用飞书账号登录。');
  limit('local-resume:' + req.ip, 8, 60_000);
  const previous = 'http://127.0.0.1:' + resumePort;
  const previousConfig = await fetch(previous + '/api/config', {
    redirect: 'error', signal: AbortSignal.timeout(4000)
  });
  if (!previousConfig.ok || !(await previousConfig.json()).local) stop(401, '请重新通过飞书授权。');
  const response = await fetch(previous + '/api/me', {
    headers: { Cookie: previousStaffCookie + '=' + proof },
    redirect: 'error', signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) stop(401, '请重新通过飞书授权。');
  const saved = await response.json();
  const profile = await provider.profile(provider.owner);
  if (!profile?.email || profile.email.toLowerCase() !== saved.profile?.email?.toLowerCase()) {
    stop(401, '请重新通过飞书授权。');
  }
  if (store.hit('local-resume-proof:' + proof, sessionLength) !== 1) {
    stop(401, '请重新通过飞书授权。');
  }
  if (!store.card(provider.owner)) {
    store.saveCard(provider.owner, { profile, fields: fieldsOf(saved.fields, true), checkedAt: Date.now() });
  }
  setStaff(res, provider.owner);
  res.sendStatus(204);
});

app.get('/api/config', (req, res) =>
  res.json({ demo, local, resume: Boolean(resumePort && getCookie(req, previousStaffCookie)) })
);
app.post('/api/demo', (req, res) => {
  if (!demo) return res.sendStatus(404);
  if (!store.session(getCookie(req, staffCookie))) {
    const owner = 'demo_' + randomId();
    store.saveCard(owner, { profile: development, fields: defaults, checkedAt: Date.now() });
    setStaff(res, owner);
  }
  res.sendStatus(204);
});

app.post('/api/sign-out', (req, res) => {
  store.logout(getCookie(req, staffCookie));
  pendingLocal.delete(getCookie(req, stateCookie));
  res.clearCookie(staffCookie, { ...cookieOptions, path: '/' });
  res.clearCookie(stateCookie, { ...cookieOptions, path: '/' });
  if (resumePort) {
    const previousProof = getCookie(req, previousStaffCookie);
    if (previousProof) store.hit('local-resume-proof:' + previousProof, sessionLength);
    res.clearCookie(previousStaffCookie, { ...cookieOptions, path: '/' });
  }
  res.sendStatus(204);
});

function handleScopeError(err, req, res) {
  if (err?.code !== 'FEISHU_SCOPE_MISSING') return false;
  store.logout(getCookie(req, staffCookie));
  res.clearCookie(staffCookie, { ...cookieOptions, path: '/' });
  res.status(401).json({
    error: '需要补充飞书通讯录授权以同步职位信息，请重新登录并确认授权。',
    reauthorize: '/auth/feishu?consent=1'
  });
  return true;
}

app.use('/api/me', async (req, res, next) => {
  const session = store.session(getCookie(req, staffCookie));
  if (!session || (!demo && !session.credentials)) stop(401, '请先通过飞书登录。');
  const { owner, credentials } = session;
  const staff = store.card(owner);
  if (!staff) stop(401, '请重新登录。');
  req.owner = owner;
  req.credentials = credentials;
  const stale = Date.now() - staff.checkedAt >= syncInterval ||
    (req.method === 'GET' && req.path === '/' && !staff.profile?.title && Date.now() - staff.checkedAt >= 15_000);
  try {
    req.staff = !demo && stale ? await refresh(owner, credentials) : staff;
  } catch (err) {
    if (handleScopeError(err, req, res)) return;
    throw err;
  }
  next();
});

function editorData(staff, owner) {
  const fields = fieldsOf(staff.fields, true);
  return {
    profile: staff.profile, fields, checkedAt: staff.checkedAt,
    draftKey: demo ? 'demo' : digest('viaim-card-draft:' + owner),
    publicSharing: true,
    effective: resolvedFields(staff, fields), offices: officeConfig.offices,
    headquarters: officeConfig.headquarters,
    ready: Object.fromEntries([...FORMATS].map(edition => [edition, compose(staff, fields, edition).canExport]))
  };
}

app.get('/api/me', (req, res) => res.json(editorData(req.staff, req.owner)));
app.post('/api/me/sync', async (req, res) => {
  limit('sync:' + req.owner, 6, 60_000);
  try {
    const staff = demo ? req.staff : await refresh(req.owner, req.credentials);
    res.json(editorData(staff, req.owner));
  } catch (err) {
    if (handleScopeError(err, req, res)) return;
    throw err;
  }
});

app.put('/api/me', (req, res) => {
  const fields = fieldsOf(req.body);
  const saved = { ...req.staff, fields };
  store.saveCard(req.owner, saved);
  res.json(editorData(saved, req.owner));
});

async function sendCard(res, card, scale, filename) {
  const result = await renderCard(card, scale);
  if (filename) res.set('Content-Disposition', 'attachment; filename="viaim-card.png"; filename*=UTF-8\'\'' +
    encodeURIComponent(filename).replace(/[!'()*]/g, character =>
      '%' + character.charCodeAt(0).toString(16).toUpperCase()
    ));
  res.set({ 'X-Card-Width': String(result.width), 'X-Card-Height': String(result.height), 'X-Card-Scale': String(scale) })
    .type('png').send(result.png);
}

app.post('/api/me/preview', async (req, res) => {
  limit('preview:' + req.owner, 150, 60_000);
  const { edition, fields, scale = 2 } = req.body ?? {};
  requireFormat(edition);
  if (!SCALES.has(scale)) stop(400, '请选择 2×、3× 或 4× 预览。');
  const parsed = fieldsOf(fields);
  const resolved = resolvedFields(req.staff, parsed);
  res.set({
    'X-English-Title': encodeURIComponent(resolved.englishTitle),
    'X-English-Title-Editable': String(resolved.englishTitleEditable)
  });
  await sendCard(res, cardData(req.staff.profile, parsed, resolved, officeIndex, officeConfig, edition), scale);
});

app.get('/api/me/export/:edition/:scale', async (req, res) => {
  const { edition } = req.params;
  const scale = Number(req.params.scale);
  requireFormat(edition);
  if (!SCALES.has(scale)) stop(400, '请选择 2×、3× 或 4×。');
  limit('export:' + req.owner, 30, 60_000);
  const card = compose(req.staff, fieldsOf(req.staff.fields, true), edition);
  if (!card.canExport) stop(409, card.exportIssue);
  await sendCard(res, card, scale, cardFilename(card.name, edition, scale));
});

function shareUrl(id, accessCode) {
  const url = new URL('/s/' + id, origin);
  if (accessCode) url.hash = new URLSearchParams({ pwd: accessCode }).toString();
  return url.href;
}

app.get('/api/me/shares', (req, res) => {
  res.json(store.shares(req.owner).map(({ accessCode, ...share }) => ({
    ...share, url: shareUrl(share.id, accessCode)
  })));
});

app.post('/api/me/shares', async (req, res) => {
  const { edition, password, days, visibility = 'encrypted' } = req.body ?? {};
  requireFormat(edition);
  if (!['public', 'encrypted'].includes(visibility) || ![1, 7, 30].includes(days)) {
    stop(400, '请选择访问方式和有效期。');
  }
  const encrypted = visibility === 'encrypted';
  if (encrypted && (typeof password !== 'string' || password.length < 10 ||
    password.length > 72 || password !== password.trim())) {
    stop(400, '请设置 10–72 位访问密码。');
  }
  const card = compose(req.staff, fieldsOf(req.staff.fields, true), edition);
  if (!card.canExport) stop(409, card.exportIssue);
  limit('share-create:' + req.owner, 12, hours(1));
  if (store.shares(req.owner).length >= 25) stop(409, '当前已有 25 个有效链接，请撤销不用的链接。');
  const id = randomId();
  const accessCode = encrypted ? password : undefined;
  const salt = encrypted ? randomId() : '';
  const passwordHash = encrypted ? (await scrypt(password, salt, 64)).toString('base64url') : '';
  const created = Date.now();
  const expires = created + days * hours(24);
  store.createShare({ id, owner: req.owner, card, edition, salt, passwordHash, accessCode, created, expires });
  res.status(201).json({ id, edition, visibility, expires, url: shareUrl(id, accessCode) });
});

app.delete('/api/me/shares/:id', (req, res) => {
  if (!idPattern.test(req.params.id) || !store.revoke(req.params.id, req.owner)) {
    stop(404, '该分享链接已失效。');
  }
  res.sendStatus(204);
});

app.param('id', (req, res, next, id) => {
  if (!idPattern.test(id)) return next(new HttpError(404, '链接无效或已过期。'));
  next();
});

function shareUnlocked(share, req) {
  return share.password_hash === '' || store.hasGrant(share.id, getCookie(req, grantCookie));
}

app.get('/s/:id/access', (req, res) => {
  const share = store.share(req.params.id);
  if (!share) stop(404, '链接无效或已过期。');
  const unlocked = shareUnlocked(share, req);
  res.json({ unlocked, downloadable: unlocked && !guestDownloadIssue(store.shareCard(share)) });
});

app.post('/s/:id/access', async (req, res) => {
  const share = store.share(req.params.id);
  if (!share) stop(404, '链接无效或已过期。');
  if (share.password_hash === '') {
    return res.set('X-Card-Downloadable', String(!guestDownloadIssue(store.shareCard(share)))).sendStatus(204);
  }
  const window = 15 * 60_000;
  limit('guest-ip:' + share.id + ':' + req.ip, 8, window);
  limit('guest-share:' + share.id, 100, window);
  const password = req.body?.password;
  if (typeof password !== 'string' || password.length > 72) stop(400, '请输入有效的访问密码。');
  const hash = await scrypt(password, share.salt, 64);
  if (!timingSafeEqual(hash, Buffer.from(share.password_hash, 'base64url'))) stop(401, '密码不正确，请重试。');
  if (!store.share(share.id)) stop(404, '链接无效或已过期。');
  const maxAge = Math.min(hours(4), share.expires - Date.now());
  const token = store.grant(share.id, Date.now() + maxAge);
  res.cookie(grantCookie, token, { ...cookieOptions, path: '/s/' + share.id, maxAge });
  res.set('X-Card-Downloadable', String(!guestDownloadIssue(store.shareCard(share))));
  res.sendStatus(204);
});

function guestDownloadIssue(card) {
  return requiredCardDetails(card.phones, card.addresses ?? (card.address ? [card.address] : []), card.qr);
}

function readableShare(req) {
  const share = store.share(req.params.id);
  if (!share) stop(404, '链接无效或已过期。');
  if (!shareUnlocked(share, req)) stop(401, '请输入该名片的访问密码。');
  return share;
}

app.get('/s/:id/image', async (req, res) => {
  const share = readableShare(req);
  limit('guest-image:' + share.id + ':' + req.ip, 60, 60_000);
  await sendCard(res, store.shareCard(share), 3);
});

app.get('/s/:id/download', async (req, res) => {
  const share = readableShare(req);
  const card = store.shareCard(share);
  const issue = guestDownloadIssue(card);
  if (issue) stop(409, issue);
  limit('guest-download:' + share.id + ':' + req.ip, 30, 60_000);
  await sendCard(res, card, 3, cardFilename(card.name, share.edition, 3));
});

app.get(['/', '/s/:id'], (req, res) => res.sendFile(resolve(publicDir, 'index.html')));
app.use((req, res) => res.status(404).json({ error: '此页面不存在。' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.status === 400 || err.status === 413) return res.status(err.status).json({ error: '提交的数据无效。' });
  console.error('Card service:', err.message);
  res.status(503).json({ error: '服务暂时不可用，请稍后重试。' });
});

const tlsCertFile = process.env.CARD_TLS_CERT_FILE;
const tlsKeyFile = process.env.CARD_TLS_KEY_FILE;
if (Boolean(tlsCertFile) !== Boolean(tlsKeyFile) || (localMode && tlsCertFile)) {
  throw new Error('请在正式模式中同时配置 HTTPS 证书和私钥。');
}
const listener = tlsCertFile
  ? createServer({ cert: readFileSync(tlsCertFile), key: readFileSync(tlsKeyFile) }, app)
  : app;
listener.listen(port, localMode ? localHost : (process.env.BIND_HOST || '127.0.0.1'),
  () => console.log((demo ? '本地演示' : local ? '飞书 CLI 试用' : webTest ? '飞书网页登录实测' : '企业名片') + ' · ' + origin.origin));
