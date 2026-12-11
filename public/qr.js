export function cardUrl(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input || /[\\\s\p{Cc}]/u.test(input)) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  const hasAuthority = input.startsWith('//');
  try {
    const url = new URL(hasScheme ? input : (hasAuthority ? 'https:' : 'https://') + input);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname ||
      url.username || url.password || new TextEncoder().encode(url.href).length > 256) return null;
    if (!hasScheme && !hasAuthority && url.hostname !== 'localhost' &&
      !url.hostname.includes('.') && !url.hostname.startsWith('[')) return null;
    return url.href;
  } catch {
    return null;
  }
}
