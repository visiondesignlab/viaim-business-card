import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { feishu } from '../server/feishu.js';
import { cardData, defaults, normalizeFields, resolveFields, titleKey } from '../server/fields.js';
import offices from '../config.offices.json';
import titles from '../config.job-titles.json';
import assets from 'card:assets';

const origin = 'https://cards.viaim.pages.dev';
const legacyOrigin = 'https://viaim-business-card.neoedon-396.workers.dev';
const officesById = new Map(offices.offices.map((office) => [office.id, office]));
const translations = new Map(Object.entries(titles).map(([zh, en]) => [titleKey(zh), en]));
const hour = 3600000;
const staffCookie = '__Host-card_staff';
const loginCookie = '__Host-card_login';
const random = (n) => randomBytes(n).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('hex');
const json = (value, status = 200) => Response.json(value, { status });
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function cookie(name, value, seconds, path = '/') {
  return (
    name +
    '=' +
    value +
    '; Path=' +
    path +
    '; HttpOnly; SameSite=Lax; Secure; Max-Age=' +
    Math.floor(seconds)
  );
}
function getCookie(req, name) {
  return (
    (req.headers.get('Cookie') || '')
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) || ''
  );
}
function redirect(to, ...cookies) {
  const headers = new Headers({ Location: to });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 302, headers });
}
function crypt(key) {
  return {
    seal(context, value) {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context));
      const bytes = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value))), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
    },
    open(context, value) {
      const buf = Buffer.from(value, 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      cipher.setAAD(Buffer.from(context));
      cipher.setAuthTag(buf.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString());
    },
    mac(context, value) {
      return createHmac('sha256', key)
        .update(context + '\0' + value)
        .digest('base64url');
    }
  };
}
const equal = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
function parsed(value) {
  try {
    return normalizeFields(value, officesById);
  } catch (e) {
    fail(400, e.message);
  }
}
function editionOf(value) {
  if (value !== 'domestic' && value !== 'international') fail(400, '请选择名片版本。');
  return value;
}
function composed(profile, fields, edition) {
  const effective = resolveFields(profile, fields, offices, translations);
  return cardData(profile, fields, effective, officesById, offices, edition);
}
function editorData(profile, fields, checkedAt, owner) {
  return {
    profile,
    fields,
    checkedAt,
    draftKey: owner,
    publicSharing: true,
    effective: resolveFields(profile, fields, offices, translations),
    offices: offices.offices,
    headquarters: offices.headquarters,
    ready: Object.fromEntries(
      ['domestic', 'international'].map((e) => [e, composed(profile, fields, e).canExport])
    )
  };
}
function renderData(card, edition, scale, effective = {}) {
  return new Response(
    JSON.stringify({
      card,
      edition,
      scale,
      englishTitle: effective.englishTitle || '',
      editable: !!effective.englishTitleEditable
    }),
    {
      headers: { 'Content-Type': 'application/json', 'X-Card-Render': 'canvas' }
    }
  );
}
async function bodyOf(req) {
  if (!req.headers.get('Content-Type')?.startsWith('application/json')) fail(415, '请提交 JSON。');
  const reader = req.body?.getReader();
  if (!reader) fail(400, '缺少提交内容。');
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 8192) {
      await reader.cancel();
      fail(413, '提交内容过大。');
    }
    chunks.push(value);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch {
    fail(400, '提交内容无效。');
  }
}
function asset(path) {
  const file = assets[path];
  if (!Object.hasOwn(assets, path)) return null;
  return new Response(file.text, { headers: { 'Content-Type': file.type } });
}
async function route(req, env) {
  const url = new URL(req.url),
    path = url.pathname,
    method = req.method;
  if (url.origin !== origin && url.origin !== legacyOrigin) return new Response('Unknown host', { status: 421 });
  const read = method === 'GET' || method === 'HEAD';
  if (read && url.origin === legacyOrigin && (path === '/' || path === '/auth/feishu' || /^\/s\/[\w-]{32}$/.test(path))) {
    return redirect(origin + path + url.search);
  }
  if (!read && req.headers.get('Origin') !== url.origin) fail(403, '请从名片页面操作。');
  if (read) {
    const file = asset(path === '/' || /^\/s\/[\w-]{32}$/.test(path) ? '/index.html' : path);
    if (file) return file;
    if (path === '/api/config') return json({ demo: false, local: false, resume: false });
  }
  const db = env.DB,
    sql = (s, ...args) => db.prepare(s).bind(...args);
  const box = crypt(Buffer.from(env.CARD_DATA_KEY, 'base64url'));
  const now = Date.now(),
    ip = req.headers.get('CF-Connecting-IP') || '-';
  async function limit(id, max, period) {
    const { count } = await sql(
      'INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET count=CASE WHEN expires<=? THEN 1 ELSE count+1 END, expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING count',
      hash(id),
      now + period,
      now,
      now
    ).first();
    if (count > max) fail(429, '操作过于频繁，请稍后重试。');
  }
  const provider = feishu({
    appId: env.FEISHU_APP_ID,
    appSecret: env.FEISHU_APP_SECRET,
    tenant: env.FEISHU_TENANT_KEY,
    emailDomain: (env.CARD_EMAIL_DOMAIN || 'viaim.ai').toLowerCase(),
    userScopes: env.FEISHU_USER_SCOPES,
    allowedOpenIds: new Set((env.FEISHU_ALLOWED_OPEN_IDS || '').split(',').filter(Boolean)),
    redirectUri: url.origin + '/auth/callback'
  });
  const sessionId = hash(getCookie(req, staffCookie));
  if (path === '/auth/feishu' && read) {
    await limit('login:' + ip, 60, 60000);
    const proof = random(32),
      state = random(32),
      verifier = random(48),
      consent = url.searchParams.get('consent') === '1';
    await sql(
      'INSERT INTO oauth VALUES(?,?,?,?)',
      hash(state),
      hash(proof),
      (consent ? 'consent:' : '') + verifier,
      now + 600000
    ).run();
    return redirect(provider.authorizeUrl(state, verifier, consent), cookie(loginCookie, proof, 600));
  }
  if (path === '/auth/callback' && read) {
    const clear = cookie(loginCookie, '', 0),
      state = url.searchParams.get('state') || '';
    if (!/^[\w-]{43}$/.test(state)) return redirect('/?login=expired', clear);
    const row = await sql(
      'DELETE FROM oauth WHERE state=? AND proof=? AND expires>? RETURNING verifier',
      hash(state),
      hash(getCookie(req, loginCookie)),
      now
    ).first();
    if (!row) return redirect('/?login=expired', clear);
    const code = url.searchParams.get('code');
    if (!code || code.length > 512 || url.searchParams.has('error'))
      return redirect('/?login=denied', clear);
    const consent = row.verifier.startsWith('consent:');
    let stage = 'identity';
    try {
      const creds = await provider.identity(code, consent ? row.verifier.slice(8) : row.verifier);
      if (!creds) return redirect('/?login=denied', clear);
      stage = 'profile';
      const profile = await provider.profile(creds.owner, creds.token, creds.basic, {
        allowMissingScope: consent
      });
      if (!profile) return redirect('/?login=denied', clear);
      stage = 'session';
      const owner = box.mac('employee', creds.owner),
        token = random(32),
        id = hash(token);
      const duration = Math.min(8 * hour, creds.duration - 10000);
      if (!(duration > 0)) return redirect('/?login=expired', clear);
      await db.batch([
        sql(
          'INSERT INTO employees(owner,profile,checked) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET profile=excluded.profile,checked=excluded.checked',
          owner,
          box.seal('profile:' + owner, profile),
          now
        ),
        sql('DELETE FROM sessions WHERE token=?', sessionId),
        sql(
          'INSERT INTO sessions VALUES(?,?,?,?)',
          id,
          owner,
          box.seal('session:' + id, creds),
          now + duration
        )
      ]);
      return redirect('/', clear, cookie(staffCookie, token, duration / 1000));
    } catch (e) {
      if (e.code === 'FEISHU_SCOPE_MISSING' && !consent) return redirect('/auth/feishu?consent=1', clear);
      const reason = Number.isInteger(e.feishuCode) ? 'Feishu ' + e.feishuCode : 'Service error';
      await sql('INSERT INTO login_errors(stage,reason,at) VALUES(?,?,?)', stage, reason, now).run();
      return redirect('/?login=unavailable', clear);
    }
  }
  if (path === '/api/sign-out' && method === 'POST') {
    await sql('DELETE FROM sessions WHERE token=?', sessionId).run();
    return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(staffCookie, '', 0) } });
  }
  const guest = /^\/s\/([\w-]{32})\/(access|image|download)$/.exec(path);
  if (guest) {
    const [, id, action] = guest;
    const share = await sql('SELECT * FROM shares WHERE id=? AND expires>?', id, now).first();
    if (!share) fail(404, '分享已撤销或到期。');
    const key = '__Secure-card_grant';
    const signGrant = expiry => box.mac('grant:' + id, String(expiry));
    const grant = /^(\d{13})\.([\w-]{43})$/.exec(getCookie(req, key));
    const unlocked = !share.password_mac || !!(grant && Number(grant[1]) > now && equal(signGrant(grant[1]), grant[2]));
    if (action === 'access' && method === 'GET') return json({ unlocked, downloadable: unlocked });
    if (action === 'access' && method === 'POST') {
      await limit('unlock:' + id + ':' + ip, 8, 15 * 60000);
      await limit('unlock:' + id, 100, 15 * 60000);
      const { password } = await bodyOf(req);
      if (
        share.password_mac &&
        (typeof password !== 'string' ||
          password.length > 72 ||
          !equal(box.mac('password:' + id, password), share.password_mac))
      )
        fail(401, '密码不正确。');
      const expiry = Math.min(now + 4 * hour, share.expires);
      return new Response(null, {
        status: 204,
        headers: {
          'Set-Cookie': cookie(key, expiry + '.' + signGrant(expiry), (expiry - now) / 1000, '/s/' + id),
          'X-Card-Downloadable': 'true'
        }
      });
    }
    if (read && action !== 'access') {
      if (!unlocked) fail(401, '请输入访问密码。');
      const { card } = box.open('share:' + id, share.body);
      return renderData(card, share.edition, 3);
    }
    fail(405, '请求方法无效。');
  }
  if (!/^\/api\/me(?:\/|$)/.test(path)) fail(404, '页面不存在。');
  if (!getCookie(req, staffCookie)) fail(401, '请先通过飞书登录。');
  const staff = await sql(
    'SELECT s.owner,s.credentials,e.profile,e.fields,e.checked FROM sessions s JOIN employees e ON e.owner=s.owner WHERE s.token=? AND s.expires>?',
    sessionId,
    now
  ).first();
  if (!staff) fail(401, '请重新通过飞书登录。');
  const owner = staff.owner;
  let profile = box.open('profile:' + owner, staff.profile),
    fields = staff.fields ? box.open('fields:' + owner, staff.fields) : defaults;
  const sync = path === '/api/me/sync' && method === 'POST';
  if (sync || now - staff.checked > 5 * 60000) {
    if (sync) await limit('sync:' + owner, 6, 60000);
    const creds = box.open('session:' + sessionId, staff.credentials);
    try {
      profile = await provider.profile(creds.owner, creds.token, creds.basic);
    } catch (e) {
      if (e.code !== 'FEISHU_SCOPE_MISSING') throw e;
      await sql('DELETE FROM sessions WHERE token=?', sessionId).run();
      return json({ error: '请重新授权通讯录权限。', reauthorize: '/auth/feishu?consent=1' }, 401);
    }
    if (!profile) {
      await db.batch([
        sql('DELETE FROM sessions WHERE owner=?', owner),
        sql('DELETE FROM shares WHERE owner=?', owner)
      ]);
      fail(403, '当前账号不可用。');
    }
    staff.checked = now;
    await sql(
      'UPDATE employees SET profile=?,checked=? WHERE owner=?',
      box.seal('profile:' + owner, profile),
      now,
      owner
    ).run();
  }
  if (path === '/api/me' && method === 'PUT') {
    fields = parsed(await bodyOf(req));
    await sql(
      'UPDATE employees SET fields=? WHERE owner=?',
      box.seal('fields:' + owner, fields),
      owner
    ).run();
  }
  if (sync || (path === '/api/me' && (read || method === 'PUT')))
    return json(editorData(profile, fields, staff.checked, owner));
  if (path === '/api/me/preview' && method === 'POST') {
    const draft = await bodyOf(req),
      value = parsed(draft.fields),
      edition = editionOf(draft.edition);
    if (![2, 3, 4].includes(draft.scale)) fail(400, '无效的清晰度。');
    const effective = resolveFields(profile, value, offices, translations);
    return renderData(
      cardData(profile, value, effective, officesById, offices, edition),
      edition,
      draft.scale,
      effective
    );
  }
  const exp = /^\/api\/me\/export\/(domestic|international)\/([234])$/.exec(path);
  if (exp && read) {
    const card = composed(profile, fields, exp[1]);
    if (!card.canExport) fail(409, card.exportIssue);
    return renderData(card, exp[1], Number(exp[2]));
  }
  function shareUrl(id, code) {
    const u = new URL('/s/' + id, origin);
    if (code) u.hash = new URLSearchParams({ pwd: code });
    return u.href;
  }
  if (path === '/api/me/shares' && read) {
    const { results } = await sql(
      'SELECT * FROM shares WHERE owner=? AND expires>? ORDER BY created DESC',
      owner,
      now
    ).all();
    return json(
      results.map((s) => ({
        id: s.id,
        edition: s.edition,
        visibility: s.password_mac ? 'encrypted' : 'public',
        expires: s.expires,
        url: shareUrl(s.id, box.open('share:' + s.id, s.body).accessCode)
      }))
    );
  }
  if (path === '/api/me/shares' && method === 'POST') {
    const { edition, password, visibility, days } = await bodyOf(req);
    editionOf(edition);
    if (!['encrypted', 'public'].includes(visibility) || ![1, 7, 30].includes(days))
      fail(400, '请选择访问方式及有效期。');
    const encrypted = visibility === 'encrypted';
    if (
      encrypted &&
      (typeof password !== 'string' ||
        password.length < 10 ||
        password.length > 72 ||
        password.trim() !== password)
    )
      fail(400, '请设置 10–72 位密码。');
    const card = composed(profile, fields, edition);
    if (!card.canExport) fail(409, card.exportIssue);
    await limit('create:' + owner, 12, hour);
    const id = random(24),
      expires = now + days * 24 * hour,
      accessCode = encrypted ? password : undefined;
    const result = await sql(
      'INSERT INTO shares SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM shares WHERE owner=? AND expires>?)<25',
      id,
      owner,
      box.seal('share:' + id, { card, accessCode }),
      encrypted ? box.mac('password:' + id, password) : '',
      edition,
      now,
      expires,
      owner,
      now
    ).run();
    if (!result.meta.changes) fail(409, '已达有效链接数量上限。');
    return json({ id, edition, visibility, expires, url: shareUrl(id, accessCode) }, 201);
  }
  const remove = /^\/api\/me\/shares\/([\w-]{32})$/.exec(path);
  if (remove && method === 'DELETE') {
    const result = await sql('DELETE FROM shares WHERE id=? AND owner=?', remove[1], owner).run();
    if (!result.meta.changes) fail(404, '链接已失效。');
    return new Response(null, { status: 204 });
  }
  fail(404, '页面不存在。');
}
export default {
  async fetch(req, env) {
    let response;
    try {
      response = await route(req, env);
    } catch (e) {
      response = json({ error: e.status ? e.message : '服务暂时不可用，请稍后重试。' }, e.status || 503);
    }
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    return response;
  },
  async scheduled(event, env) {
    const now = Date.now();
    await env.DB.prepare('DELETE FROM login_errors WHERE at < ?')
      .bind(now - 86400000)
      .run();
    await env.DB.batch(
      ['sessions', 'shares', 'oauth', 'attempts'].map((t) =>
        env.DB.prepare('DELETE FROM ' + t + ' WHERE expires<=?').bind(now)
      )
    );
  }
};
