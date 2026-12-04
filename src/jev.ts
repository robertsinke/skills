import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  decide,
  detailOf,
  endpoint,
  modelInvocable,
  passesGate,
  readRerank,
  readWide,
  requestBody,
  requestHeaders,
  rerankQuestions,
  shortlistOf,
  wideQuestions,
  type Rerank,
  type Skill,
  type Wide,
} from './vendor/jev-skill-suggestion/policy.js';

/** Same budgets as the local TypeSafe path: three-skill shortlist, 0.3 gates, 700-character excerpt, 3s per call. */
export const JEV_DEFAULTS = Object.freeze({
  shortlist: 3,
  gateThreshold: 0.3,
  fitsThreshold: 0.3,
  excerptChars: 700,
  timeoutMs: 3_000,
});

export interface SuggestSkill {
  name: string;
  description: string;
  uri: string;
  category?: string;
}

export interface SkillSuggestion {
  uri: string;
  name: string;
  score: number;
  reason: string;
}

export interface SuggestOptions {
  apiKey: string;
  fetcher?: typeof fetch;
  loadMarkdown: (name: string) => Promise<string | null>;
  /** Experimental. Skills in these categories are marked as preferred in the gate only. The task still decides. */
  preferredCategories?: readonly string[];
  /** Reports names only, never task text. */
  onTrace?: (trace: { shortlist: string[]; preferenceApplied: boolean }) => void;
}

/**
 * The TypeSafe skill-suggestion design: rank the whole catalog and gate the request,
 * then re-read the shortlist against each skill's text. At most one name comes back.
 * A finished "nothing applies" is an empty list. A failed call throws, so a transport
 * problem is not reported as "no skill fits".
 */
export async function suggestWithJev(
  task: string,
  skills: readonly SuggestSkill[],
  loaded: readonly string[],
  options: SuggestOptions,
): Promise<SkillSuggestion[]> {
  const prompt = task.trim();
  if (!prompt) return [];
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error('TYPESAFE_API_KEY is not set');

  const excluded = new Set(loaded);
  const byName = new Map<string, SuggestSkill>();
  const offered: Skill[] = [];
  const gateOffered: Skill[] = [];
  const preferred = new Set(options.preferredCategories ?? []);
  let preferenceApplied = false;
  for (const skill of skills) {
    if (excluded.has(skill.name) || byName.has(skill.name)) continue;
    byName.set(skill.name, skill);
    const description = skill.description.trim();
    offered.push({ name: skill.name, description });
    const hint = skill.category !== undefined && preferred.has(skill.category);
    if (hint) preferenceApplied = true;
    gateOffered.push(hint ? { name: skill.name, description: `(preferred category: ${skill.category}) ${description}` } : { name: skill.name, description });
  }
  if (offered.length === 0) return [];

  const fetcher = options.fetcher ?? fetch;
  const ask = async (phase: 'gate' | 'rerank', questions: Record<string, unknown>): Promise<string> => {
    const body = requestBody('typesafe', prompt, questions, DEFAULT_MODEL.typesafe);
    let response: Response;
    try {
      response = await fetcher(endpoint('typesafe', DEFAULT_BASE_URL.typesafe), {
        method: 'POST',
        headers: requestHeaders('typesafe', apiKey, DEFAULT_MODEL.typesafe),
        body,
        signal: AbortSignal.timeout(JEV_DEFAULTS.timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new Error(`TypeSafe ${phase} timed out`);
      }
      throw new Error(`TypeSafe ${phase} request failed`);
    }
    if (!response.ok) throw new Error(`TypeSafe ${phase} failed (${response.status})`);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`TypeSafe ${phase} returned invalid JSON`);
    }
    if (!validResponse(parsed) || !(phase === 'gate' ? readWide(text) : readRerank(text))) {
      throw new Error(`TypeSafe ${phase} returned an invalid response`);
    }
    return text;
  };

  const wideText = await ask('gate', wideQuestions('typesafe', gateOffered));
  const wide = readWide(wideText);
  const barred = new Set<string>();
  let rerank: Rerank | null = null;
  let rerankAttempted = false;
  if (wide && passesGate(wide, JEV_DEFAULTS)) {
    const candidates = [];
    const shortlist = shortlistOf(wide, offered, JEV_DEFAULTS.shortlist);
    options.onTrace?.({ shortlist: shortlist.map((skill) => skill.name), preferenceApplied });
    for (const skill of shortlist) {
      const markdown = await options.loadMarkdown(skill.name).catch(() => null);
      if (!modelInvocable(markdown)) {
        barred.add(skill.name);
        continue;
      }
      candidates.push({ ...skill, detail: detailOf(skill, markdown, JEV_DEFAULTS.excerptChars) });
    }
    if (candidates.length > 0) {
      rerankAttempted = true;
      rerank = readRerank(await ask('rerank', rerankQuestions('typesafe', candidates)));
    }
  }

  if (!rerankAttempted && !(wide && passesGate(wide, JEV_DEFAULTS))) options.onTrace?.({ shortlist: [], preferenceApplied });
  const decision = decide(wide, rerank, offered.filter((skill) => !barred.has(skill.name)), JEV_DEFAULTS, rerankAttempted);
  if (!decision.name) return [];
  const picked = byName.get(decision.name);
  if (!picked) return [];
  const markdown = await options.loadMarkdown(picked.name).catch(() => null);
  if (!modelInvocable(markdown)) return [];
  return [{
    uri: picked.uri,
    name: picked.name,
    score: scoreOf(decision.name, wide, rerank),
    reason: decision.reason,
  }];
}

function scoreOf(name: string, wide: Wide | null, rerank: Rerank | null): number {
  const fit = rerank?.fits[name];
  if (typeof fit === 'number') return fit;
  const probability = wide?.ranked.find((entry) => entry.name === name)?.probability;
  return typeof probability === 'number' ? probability : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Reject a reply whose probabilities are not in [0, 1]. A missing optional answer is still valid. */
function validResponse(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value.answers)) return false;
  for (const answer of Object.values(value.answers)) {
    if (!isRecord(answer)) return false;
    for (const key of ['noul', 'probability', 'confidence']) {
      const p = answer[key];
      if (p != null && (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1)) return false;
    }
    if (answer.probabilities != null && (!isRecord(answer.probabilities)
      || Object.values(answer.probabilities).some((p) => typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1))) return false;
  }
  return true;
}
