import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Same rule as the Python middleware: `Authorization: Bearer <key>`, scheme case-insensitive, constant-time compare. */
export function isAuthorized(authorization: string | undefined, apiKey: string): boolean {
  if (authorization === undefined) return false;
  const i = authorization.indexOf(' ');
  const scheme = i === -1 ? authorization : authorization.slice(0, i);
  const supplied = i === -1 ? '' : authorization.slice(i + 1).trim();
  const ok = timingSafeEqual(digest(supplied), digest(apiKey));
  return scheme.toLowerCase() === 'bearer' && ok;
}

export const UNAUTHORIZED_BODY = JSON.stringify({ error: 'unauthorized', error_description: 'Missing or invalid Bearer token' });
export const UNAUTHORIZED_HEADERS = {
  'content-type': 'application/json',
  'www-authenticate': 'Bearer realm="skills-mcp"',
} as const;
