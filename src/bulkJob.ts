import { bulkJobId, bulkReattachJobId } from './bulkId.js';
import { bulkReattachPr, bulkUpdatePr, findOpenPull, idsFrom, reattachItemsFrom, type ReattachItem } from './manage.js';
import type { PrContext, PrResult } from './pr.js';
import { HttpError } from './skillssh.js';

type JobStatus = 'queued' | 'running' | 'done' | 'error';
type JobResult = PrResult & { skipped: string[]; updated: string[] };

interface Job {
  id: string;
  status: JobStatus;
  branch?: string;
  result?: JobResult;
  message?: string;
}

export interface BulkJobView {
  jobId: string;
  status: JobStatus;
  branch?: string;
  url?: string;
  number?: number;
  files?: number;
  updated?: string[];
  skipped?: string[];
  message?: string;
}

const jobs = new Map<string, Job>();

export function resetBulkJobs(): void {
  jobs.clear();
}

function view(job: Job): BulkJobView {
  return {
    jobId: job.id,
    status: job.status,
    ...(job.branch ? { branch: job.branch } : {}),
    ...(job.result ? { url: job.result.url, number: job.result.number, files: job.result.files, updated: job.result.updated, skipped: job.result.skipped, branch: job.result.branch } : {}),
    ...(job.message ? { message: job.message } : {}),
  };
}

function evictFinished(): void {
  if (jobs.size < 100) return;
  for (const [id, current] of jobs) {
    if (current.status === 'done' || current.status === 'error') jobs.delete(id);
    if (jobs.size <= 80) break;
  }
}

function launch(jobId: string, exec: (job: Job) => Promise<JobResult>): BulkJobView {
  const existing = jobs.get(jobId);
  if (existing && (existing.status === 'queued' || existing.status === 'running')) return view(existing);
  evictFinished();
  const job: Job = { id: jobId, status: 'running' };
  jobs.set(jobId, job);
  void (async () => {
    try {
      const result = await exec(job);
      if (jobs.get(job.id) !== job) return;
      job.result = result;
      job.branch = result.branch;
      job.status = 'done';
    } catch (error) {
      if (jobs.get(job.id) !== job) return;
      job.status = 'error';
      job.message = error instanceof HttpError ? error.message : 'Could not open the pull request.';
      if (!(error instanceof HttpError)) console.error('bulk job failed');
    }
  })();
  return view(job);
}

/** Start a bulk update, or join the one already running for these skill ids. Returns before GitHub work finishes. */
export function startBulkUpdateJob(ctx: PrContext, body: unknown): BulkJobView {
  const ids = idsFrom(body);
  return launch(bulkJobId(ids), (job) => bulkUpdatePr(ctx, body, { onBranch: (branch) => { job.branch = branch; } }));
}

/** Start a bulk reattach, or join the one already running for the same skills and targets. */
export function startBulkReattachJob(ctx: PrContext, items: readonly ReattachItem[]): BulkJobView {
  return launch(bulkReattachJobId(items), (job) => bulkReattachPr(ctx, { items }, { onBranch: (branch) => { job.branch = branch; } }));
}

export async function readBulkJob(ctx: PrContext, id: string, lookup: boolean): Promise<BulkJobView> {
  const job = jobs.get(id);
  if (!job || !/^[a-f0-9]{8,64}$/.test(id)) throw new HttpError(404, 'Job not found.');
  if (lookup && job.branch && job.status !== 'done') {
    const open = await findOpenPull(ctx, job.branch);
    if (open && jobs.get(job.id) === job) {
      job.status = 'done';
      job.result = {
        url: open.url,
        number: open.number,
        branch: job.branch,
        files: job.result?.files ?? 0,
        updated: job.result?.updated ?? [],
        skipped: job.result?.skipped ?? [],
      };
    }
  }
  return view(job);
}

export { reattachItemsFrom };
