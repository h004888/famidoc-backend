export function getConfiguredCorsOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isAllowedOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const normalizedOrigin = parsed.origin;
  if (getConfiguredCorsOrigins().includes(normalizedOrigin)) {
    return true;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLocalHost =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.localhost');
  if (isLocalHost) {
    return true;
  }

  if (parsed.protocol === 'https:') {
    return (
      hostname === 'famidoc.vn' ||
      hostname.endsWith('.famidoc.vn') ||
      hostname === 'famidoc.online' ||
      hostname.endsWith('.famidoc.online')
    );
  }

  return false;
}
