import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { isAuthorized } from './auth.js';
import type { Config } from './config.js';
import { GitHub, buildPreview } from './github.js';
import type { Library } from './library.js';
import { DEFAULT_BASE, DEFAULT_REPO, createPullRequest, validatePrRequest } from './pr.js';
import { readBulkJob, startBulkReattachJob, startBulkUpdateJob } from './bulkJob.js';
import { checkUpdates, detachPr, editPr, getSource, idFrom, reattachItemsFrom, reattachPr, removePr, updatePr, validateSources } from './manage.js';
import { getTrackedPr, listTrackedPrs, mergePullRequest, pendingPrsBySkill, servePrEvents } from './prTracker.js';
import { lookupReattachCandidates } from './reattach.js';
import { buildSkillsV2 } from './skillsV2.js';
import { MAX_UPLOAD_BODY, previewUpload, uploadPr } from './upload.js';
import { sourcePins, type StalenessReader, type StalenessReport } from './staleness.js';
import { scanForUi } from './scanStatus.js';
import { prefetchSkillDescriptions } from './skillDescriptions.js';
import { HttpError, clampLimit, searchSkillsSh } from './skillssh.js';
import { parseUsageDays, type UsageTracker } from './usage.js';

const MAX_BODY = 2 * 1024 * 1024;
const JSON_TYPE = 'application/json; charset=utf-8';

export const isApiPath = (path: string): boolean => path === '/api/scans' || path === '/api/staleness' || path === '/api/usage' || path === '/api/v2/skills' || path.startsWith('/api/github/') || path.startsWith('/api/skillssh/') || path.startsWith('/api/upload/') || /^\/api\/skills\/[a-z0-9_-]+\/source$/.test(path) || /^\/api\/skills\/[a-z0-9][a-z0-9_-]{0,63}\/file$/.test(path) || /^\/api\/skills\/[a-z0-9][a-z0-9_-]{0,63}\/reattach\/candidates$/.test(path);

let diskSourcesWarned = false;

export function diskSources(catalogFile: string): Record<string, unknown> {
  const path = join(dirname(catalogFile), 'skill-sources.json');
  try {
    return validateSources(JSON.parse(readFileSync(path, 'utf8')));
  } catch (exc) {
    if (!diskSourcesWarned) {
      diskSourcesWarned = true;
      const detail = exc instanceof Error ? exc.message : String(exc);
      console.warn(`WARN: could not load ${path}: ${detail}`);
    }
    return {};
  }
}

async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Request body must be JSON.'); }
}

const header = (req: IncomingMessage, name: string): string => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
};

const requireJson = (req: IncomingMessage): void => {
  const type = header(req, 'content-type').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'Content-Type must be application/json.');
};

/** Refuse browser requests that did not originate from this site. Requests without these headers (curl) pass. */
const requireSameSite = (req: IncomingMessage): void => {
  const site = header(req, 'sec-fetch-site').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-site requests are not allowed.');
  const origin = header(req, 'origin');
  if (origin) {
    const expected = (header(req, 'x-forwarded-host') || header(req, 'host')).toLowerCase();
    let host = '';
    try { host = new URL(origin).host.toLowerCase(); } catch { /* invalid origin, including "null" */ }
    if (!host || host !== expected) throw new HttpError(403, 'Origin does not match this host.');
  }
};

/**
 * Add-skills API. Reads (search, preview, status) rely on Cloudflare Access in front of the host.
 * The write endpoint additionally requires the Access identity header or the Bearer key.
 */
export async function handleApi(req: IncomingMessage, res: ServerResponse, path: string, cfg: Config, library: Library, doFetch: typeof fetch, readStaleness: StalenessReader, usage: UsageTracker): Promise<void> {
  const send = (status: number, data: unknown): void => {
    res.writeHead(status, { 'content-type': JSON_TYPE, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(JSON.stringify(data));
  };
  try {
    const url = new URL(req.url ?? '/', 'http://local');
    const gh = new GitHub(doFetch, cfg.githubToken);
    const targetRepo = cfg.githubRepo ?? DEFAULT_REPO;
    const existing = (id: string): boolean => library.catalog.entries.some((e) => e.folder === id);

    if (path === '/api/skillssh/search' && req.method === 'GET') {
      const results = await searchSkillsSh(url.searchParams.get('q') ?? '', clampLimit(url.searchParams.get('limit')), doFetch);
      const skills = await prefetchSkillDescriptions(results, doFetch);
      return send(200, { query: url.searchParams.get('q') ?? '', count: skills.length, skills });
    }
    if (path === '/api/staleness' && req.method === 'GET') {
      const sources = diskSources(cfg.catalogFile);
      const report = await readStaleness(sourcePins(sources));
      if (!report) return send(200, { generatedAt: null, skills: {}, message: 'Staleness data is unavailable.' });
      const skills: StalenessReport['skills'] = {};
      let incomplete = false;
      for (const entry of library.catalog.served) {
        const source = sources[entry.folder] as { sha?: unknown } | undefined;
        if (!source) continue;
        const status = report.skills[entry.folder];
        if (!status || status.error || status.pinnedSha !== source.sha || typeof status.stale !== 'boolean' || !/^[0-9a-f]{40}$/.test(status.upstreamSha ?? '') || !Number.isInteger(status.behind) || (status.behind ?? -1) < 0) { incomplete = true; continue; }
        skills[entry.name] = status;
      }
      return send(200, { generatedAt: report.generatedAt, skills, message: incomplete ? 'Some staleness data is unavailable or out of date.' : null });
    }
    if (path === '/api/scans' && req.method === 'GET') {
      const skills = library.catalog.served.map(entry => ({ name: entry.name, folder: entry.folder }));
      return send(200, await scanForUi(gh, targetRepo, skills, diskSources(cfg.catalogFile)));
    }
    if (path === '/api/usage' && req.method === 'GET') {
      return send(200, usage.report(parseUsageDays(url.searchParams.get('days'))));
    }
    if (path === '/api/v2/skills' && req.method === 'GET') {
      const listed = await library.listSkills();
      const descriptions = new Map(listed.map((item) => [item.id, item.description]));
      const sources = diskSources(cfg.catalogFile);
      return send(200, buildSkillsV2({
        catalog: library.catalog,
        descriptions,
        sources,
        report: await readStaleness(sourcePins(sources)),
        usage: usage.report(30),
        pendingPrs: pendingPrsBySkill(),
      }));
    }
    if (path === '/api/github/status' && req.method === 'GET') {
      const info = { repo: targetRepo, categories: library.catalog.categories, existingIds: library.catalog.entries.map((e) => e.folder).sort() };
      return send(200, cfg.githubToken
        ? { canWrite: true, ...info }
        : { canWrite: false, ...info, reason: 'Adding skills needs a GitHub token on the server (env var SKILLS_GITHUB_TOKEN). Search and preview still work.' });
    }
    const sourceMatch = /^\/api\/skills\/([a-z0-9_-]+)\/source$/.exec(path);
    const fileMatch = /^\/api\/skills\/([a-z0-9][a-z0-9_-]{0,63})\/file$/.exec(path);
    const reattachMatch = /^\/api\/skills\/([a-z0-9][a-z0-9_-]{0,63})\/reattach\/candidates$/.exec(path);
    const ctx = { gh, targetRepo, base: cfg.githubBase ?? DEFAULT_BASE };
    const jobMatch = /^\/api\/github\/jobs\/([a-f0-9]{8,64})$/.exec(path);
    if (jobMatch && req.method === 'GET') return send(200, await readBulkJob(ctx, jobMatch[1]!, url.searchParams.get('lookup') === '1'));
    if (path === '/api/github/prs/events' && req.method === 'GET') {
      await servePrEvents(req, res, gh, targetRepo);
      return;
    }
    if (path === '/api/github/prs' && req.method === 'GET') return send(200, await listTrackedPrs(gh, targetRepo));
    const trackedPr = /^\/api\/github\/prs\/([1-9]\d{0,8})$/.exec(path);
    if (trackedPr && req.method === 'GET') return send(200, await getTrackedPr(gh, targetRepo, Number(trackedPr[1])));
    const mergePr = /^\/api\/github\/prs\/([1-9]\d{0,8})\/merge$/.exec(path);
    if (mergePr && req.method === 'POST') {
      requireJson(req);
      requireSameSite(req);
      const email = header(req, 'cf-access-authenticated-user-email');
      if (!email && !isAuthorized(req.headers.authorization, cfg.apiKey)) return send(401, { error: 'unauthorized', message: 'Sign in through Cloudflare Access or send the Bearer key.' });
      if (!cfg.githubToken) return send(503, { error: 'no_token', message: 'Adding skills needs a GitHub token on the server (env var SKILLS_GITHUB_TOKEN).' });
      await readJson(req);
      return send(200, await mergePullRequest(gh, targetRepo, Number(mergePr[1]), () => readStaleness.invalidate()));
    }
    if (sourceMatch && req.method === 'GET') {
      const id = idFrom({ id: sourceMatch[1] });
      if (!existing(id)) throw new HttpError(404, 'Skill not found.');
      return send(200, await getSource(ctx, id));
    }
    if (fileMatch && req.method === 'GET') {
      return send(200, await library.readUiFile(fileMatch[1]!, url.searchParams.get('path')));
    }
    if (reattachMatch && req.method === 'GET') {
      let entry;
      try { entry = library.catalog.resolve(reattachMatch[1]!); } catch { throw new HttpError(404, 'Skill not found.'); }
      const sources = diskSources(cfg.catalogFile);
      const source = sources[entry.folder] as { repo: string; path: string; ref: string; sha: string; importedAt: string } | undefined;
      if (!source) throw new HttpError(404, 'No upstream source recorded for this skill.');
      const localMd = await library.skillText(entry);
      return send(200, await lookupReattachCandidates({
        skillId: entry.name,
        folder: entry.folder,
        source,
        localMd,
        gh,
        doFetch,
        report: await readStaleness(sourcePins(sources)),
      }));
    }
    if (path.startsWith('/api/upload/') && req.method === 'POST') {
      requireJson(req); requireSameSite(req);
      if (path === '/api/upload/preview') return send(200, previewUpload(await readJson(req, MAX_UPLOAD_BODY), existing));
      if (path === '/api/upload/pr') {
        const email = header(req, 'cf-access-authenticated-user-email');
        if (!email && !isAuthorized(req.headers.authorization, cfg.apiKey)) return send(401, { error: 'unauthorized', message: 'Sign in through Cloudflare Access or send the Bearer key.' });
        if (!cfg.githubToken) return send(503, { error: 'no_token', message: 'Adding skills needs a GitHub token on the server (env var SKILLS_GITHUB_TOKEN).' });
        return send(200, await uploadPr({ ...ctx, ...(email ? { requestedBy: email } : {}) }, await readJson(req, MAX_UPLOAD_BODY), library.catalog.categories, existing));
      }
    }
    const writes = ['/api/github/pr', '/api/github/updates/pr', '/api/github/updates/bulk/pr', '/api/github/edit/pr', '/api/github/remove/pr', '/api/github/detach/pr', '/api/github/reattach/pr', '/api/github/reattach/bulk/pr'];
    if (req.method === 'POST' && (path === '/api/github/preview' || path === '/api/github/updates/check' || writes.includes(path))) requireJson(req);
    if (path === '/api/github/updates/check' && req.method === 'POST') {
      const id = idFrom(await readJson(req));
      if (!existing(id)) throw new HttpError(404, 'Skill not found.');
      return send(200, await checkUpdates(ctx, id));
    }
    if (path === '/api/github/preview' && req.method === 'POST') {
      const body = (await readJson(req)) as { source?: unknown; skillId?: unknown };
      return send(200, await buildPreview(gh, { source: body?.source, skillId: body?.skillId }, existing));
    }
    if (writes.includes(path) && req.method === 'POST') {
      requireSameSite(req);
      const email = header(req, 'cf-access-authenticated-user-email');
      if (!email && !isAuthorized(req.headers.authorization, cfg.apiKey)) return send(401, { error: 'unauthorized', message: 'Sign in through Cloudflare Access or send the Bearer key.' });
      if (!cfg.githubToken) return send(503, { error: 'no_token', message: 'Adding skills needs a GitHub token on the server (env var SKILLS_GITHUB_TOKEN).' });
      const body = await readJson(req);
      if (path === '/api/github/updates/bulk/pr') return send(202, startBulkUpdateJob(ctx, body));
      if (path === '/api/github/reattach/bulk/pr') {
        const items = reattachItemsFrom(body);
        for (const item of items) if (!existing(item.id)) throw new HttpError(404, 'Skill not found.');
        return send(202, startBulkReattachJob(ctx, items));
      }
      if (path !== '/api/github/pr') {
        const id = idFrom(body);
        if (!existing(id)) throw new HttpError(404, 'Skill not found.');
        if (path === '/api/github/updates/pr') return send(200, await updatePr(ctx, id, body));
        if (path === '/api/github/edit/pr') return send(200, await editPr(ctx, id, body, library.catalog.categories));
        if (path === '/api/github/detach/pr') return send(200, await detachPr(ctx, id));
        if (path === '/api/github/reattach/pr') return send(200, await reattachPr(ctx, body));
        return send(200, await removePr(ctx, id, body));
      }
      const request = validatePrRequest(body, library.catalog.categories, new Set(library.catalog.entries.map((e) => e.folder)));
      const result = await createPullRequest({
        gh, targetRepo, base: cfg.githubBase ?? DEFAULT_BASE, ...(email ? { requestedBy: email } : {}),
      }, request);
      return send(200, result);
    }
    return send(404, { error: 'not_found', message: 'Not Found' });
  } catch (exc) {
    if (exc instanceof HttpError) return send(exc.status, { error: 'request_failed', message: exc.message });
    throw exc;
  }
}
