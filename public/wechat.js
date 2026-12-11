export function isWeChatTarget(bytes) {
  if (bytes.length > 256) return false;
  try {
    const target = new URL(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const domains = ['u.wechat.com', 'weixin.qq.com', 'wechat.com'];
    const official = domains.some(domain =>
      target.hostname === domain || target.hostname.endsWith('.' + domain)
    );
    const isWeb = ['http:', 'https:'].includes(target.protocol) && official;
    const isDeepLink = ['weixin:', 'wechat:'].includes(target.protocol);
    return (isWeb || isDeepLink) && !target.username && !target.password;
  } catch {
    return false;
  }
}

export function wechatBytes(value) {
  if (typeof value !== 'string' || !/^[\w-]{8,342}$/.test(value)) return null;
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  if (base64.length % 4 === 1) return null;
  const decoded = atob(base64);
  if (btoa(decoded).replace(/=+$/, '') !== base64) return null;
  const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
  return isWeChatTarget(bytes) ? bytes : null;
}
