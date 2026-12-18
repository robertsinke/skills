export const LIVE_SKILLS_URL = 'https://skills.inhouse.works/mcp';

export interface SkillsAuth {
  url: string;
  headers: Record<string, string>;
}

/** Same file shape as the Cursor plugin proxy: `key: value` lines, or bare lines in order. */
export function parseCredentialLines(text: string, names: readonly (readonly string[])[]): (string | undefined)[] {
  const values: Record<string, string> = {};
  const bare: string[] = [];
  for (const line of text.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const match = /^([\w-]+)\s*[:=]\s*(.*)$/.exec(line);
    if (match) {
      const [, name, value] = match;
      if (name !== undefined && value !== undefined) {
        values[name.toLowerCase().replaceAll('-', '_')] = value.trim();
      }
    } else bare.push(line);
  }
  return names.map((aliases, index) => aliases.map((name) => values[name]).find(Boolean) || bare[index]);
}

export function resolveSkillsAuth(env: NodeJS.ProcessEnv, apiKeyText: string, cfAccessText: string): SkillsAuth {
  const [fileKey] = parseCredentialLines(apiKeyText, [['authorization', 'mcp_api_key', 'api_key']]);
  const [fileId, fileSecret] = parseCredentialLines(cfAccessText, [['cf_access_client_id'], ['cf_access_client_secret']]);
  const key = (env.MCP_API_KEY || fileKey || '').replace(/^Bearer\s+/i, '').trim();
  const id = (env.CF_ACCESS_CLIENT_ID || fileId || '').trim();
  const secret = (env.CF_ACCESS_CLIENT_SECRET || fileSecret || '').trim();
  if (!key || !id || !secret) throw new Error('Missing skills MCP credentials in the environment or ~/.config/skills-mcp');
  const url = new URL(env.SKILLS_MCP_URL || LIVE_SKILLS_URL);
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  if (url.protocol !== 'https:' && !local) throw new Error('SKILLS_MCP_URL must be HTTPS');
  return {
    url: url.toString(),
    headers: {
      Authorization: `Bearer ${key}`,
      'CF-Access-Client-Id': id,
      'CF-Access-Client-Secret': secret,
    },
  };
}
