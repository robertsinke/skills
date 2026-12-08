export function packName(id: string): string | null;

export function extractSpectorLines(text: string): string[];

export function ageDays(date: string, now: number): string;

export interface SkillSource {
  repo: string;
  path: string;
  ref: string;
  sha: string | null;
}

export interface UpstreamCommit {
  sha: string;
  date?: string;
}

export interface OpenUpdatePr {
  number: number;
  title: string;
  head: string;
  url?: string;
  createdAt: string;
}

export interface WorkflowRun {
  name: string;
  conclusion: string;
  url?: string;
  createdAt: string;
}

export interface DigestInput {
  sources: Record<string, SkillSource>;
  upstream: Record<string, UpstreamCommit>;
  openPrs: OpenUpdatePr[];
  comments: string[];
  runs: WorkflowRun[];
  now: number;
  note?: string;
}

export interface StalePin {
  label: string;
  repo: string;
  ref: string;
  pin: string;
  upstream: string;
  date: string;
  age: string;
}

export interface UnpinnedSource {
  id: string;
  repo: string;
  ref: string;
}

export interface DigestReport {
  stale: StalePin[];
  unpinned: UnpinnedSource[];
  openPrs: OpenUpdatePr[];
  flags: string[];
  parsedComments: number;
  failedRuns: WorkflowRun[];
  note: string;
}

export function buildDigest(input: DigestInput): DigestReport;

export function formatDigest(report: DigestReport, now: number): string;

export function main(argv?: string[]): void;
