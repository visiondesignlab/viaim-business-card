import { createHash } from 'node:crypto';

const api = 'https://open.feishu.cn/open-apis';
const authorize = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize';
const text = (value, size) =>
  typeof value === 'string' ? value.trim().slice(0, size) : '';

export function employeeProfile(id, sources, basic, emailDomain) {
  if (!sources.length && !basic) throw new Error('Feishu employee profile unavailable');
  if (sources.some(person => person.open_id !== id || person.is_cross_tenant ||
    person.status?.is_resigned || person.status?.is_frozen || person.status?.is_exited ||
    person.status?.is_unjoin)) return null;

  const value = (field, length) => [...sources, basic]
    .map(person => text(person?.[field], length)).find(Boolean) || '';
  const corporateEmail = ['enterprise_email', 'email'].flatMap(field =>
    [...sources, basic].map(person => text(person?.[field], 150))
  ).find(address => address.toLowerCase().endsWith('@' + emailDomain));
  const name = value('name', 100);
  return name ? {
    name,
    englishName: /\p{Script=Han}/u.test(value('en_name', 80)) ? '' : value('en_name', 80),
    title: value('job_title', 140),
    email: corporateEmail || '',
    phone: value('mobile', 40),
    city: value('city', 80),
    country: value('country', 80)
  } : null;
}

async function request(path, { token, body } = {}) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token })
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(8000)
  });
  if (response.status >= 300 && response.status < 400) throw new Error('Feishu returned an unexpected redirect');
  const result = await response.json();
  if (!response.ok || result.code !== 0) {
    const code = Number.isInteger(result.code) ? result.code : response.status;
    const error = new Error('Feishu ' + path.split('?')[0].replace(/\/ou_[^/]+$/, '/[id]') + ' (' + code + ')');
    error.feishuCode = code;
    throw error;
  }
  return result;
}

export function feishu(config) {
  const app = { app_id: config.appId, app_secret: config.appSecret };
  let pendingTenant;
  let tenant;

  async function tenantToken() {
    if (tenant?.validUntil > Date.now()) return tenant.token;
    pendingTenant ??= request('/auth/v3/tenant_access_token/internal', { body: app })
      .then(result => {
        if (!result.tenant_access_token) throw new Error('Feishu did not return a tenant token');
        tenant = {
          token: result.tenant_access_token,
          validUntil: Date.now() + (result.expire - 60) * 1000
        };
        return tenant.token;
      }).finally(() => { pendingTenant = undefined; });
    return pendingTenant;
  }

  return {
    authorizeUrl(state, verifier, requireConsent = false) {
      const url = new URL(authorize);
      const params = new URLSearchParams({
        client_id: app.app_id, redirect_uri: config.redirectUri, response_type: 'code',
        target_tenant: config.tenant, state, scope: config.userScopes,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256'
      });
      if (requireConsent) params.set('prompt', 'consent');
      url.search = params.toString().replaceAll('+', '%20');
      return url.toString();
    },

    async identity(code, verifier) {
      const result = await request('/authen/v2/oauth/token', {
        body: {
          grant_type: 'authorization_code',
          client_id: app.app_id, client_secret: app.app_secret,
          code, code_verifier: verifier, redirect_uri: config.redirectUri
        }
      });
      const token = result.access_token;
      if (!token) throw new Error('Feishu did not return a user token');
      const { data } = await request('/authen/v1/user_info', { token });
      if (data?.tenant_key !== config.tenant || !/^ou_[\w-]{8,128}$/.test(data.open_id)) return null;
      if (config.allowedOpenIds.size && !config.allowedOpenIds.has(data.open_id)) return null;
      return {
        owner: data.open_id,
        token,
        duration: Number(result.expires_in) * 1000,
        basic: Object.fromEntries(['name', 'en_name', 'email', 'enterprise_email', 'mobile']
          .filter(field => typeof data[field] === 'string').map(field => [field, data[field]]))
      };
    },

    async profile(id, userToken, basic, { allowMissingScope = false } = {}) {
      const route = '/contact/v3/users/' + encodeURIComponent(id) + '?user_id_type=open_id';
      let user = null;
      let missingScope = false;
      if (userToken) {
        try {
          user = (await request(route, { token: userToken })).data?.user ?? null;
        } catch (err) {
          missingScope = [99991679, 99991677, 99991663].includes(err?.feishuCode);
        }
      }
      let directory = null;
      if (!user?.job_title || !user?.enterprise_email || !user?.city || !user?.mobile) {
        directory = await tenantToken().then(token => request(route, { token }))
          .then(result => result.data?.user).catch(() => null);
      }
      const sources = [user, directory].filter(Boolean);
      if (missingScope && !allowMissingScope && !sources.some(person => person?.job_title)) {
        const error = new Error('Feishu user token missing directory scope (99991679)');
        error.code = 'FEISHU_SCOPE_MISSING';
        throw error;
      }

      return employeeProfile(id, sources, basic, config.emailDomain);
    }
  };
}
