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
