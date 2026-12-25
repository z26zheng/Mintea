const originalSite = 'https://mintea-seven.vercel.app';

// The operator's MINTEA_APP_URL is the only input. Never copy a request Host
// header, email token, query parameter or a route from configuration into mail.
export function emailOrigin(value?: string): string {
  const raw = value?.trim();
  if (!raw || !/^https:\/\//i.test(raw) || /[\s\\]/.test(raw)) return originalSite;
  try {
    const { hostname, origin, username, password, port } = new URL(raw);
    if (username || password || port || hostname.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) ||
        /\.(?:localhost|local|internal)$/.test(hostname)) return originalSite;
    return origin;
  } catch {
    return originalSite;
  }
}
