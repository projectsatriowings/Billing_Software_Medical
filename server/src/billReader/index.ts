import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { BillFile, BillJob } from '../../../shared/billReading.ts';
import type { KnownSupplier } from '../../../shared/supplierFile.ts';
import { newId } from '../security.ts';

const IDLE_MS = 3 * 60_000;
const KEEP_MS = 10 * 60_000;
/** Nothing heard for this long: the reader hangs. */
const SILENT_MS = 90_000;
const MAX_WAITING = 6;

interface Job { id: string; owner: string; files: BillFile[]; suppliers: KnownSupplier[]; status: BillJob }
const jobs = new Map<string, Job>();
const queue: Job[] = [];
let current: Job | null = null;
let child: ChildProcess | null = null;
let idle: NodeJS.Timeout | undefined;
let silent: NodeJS.Timeout | undefined;

function finish(job: Job, status: BillJob) {
  job.status = status;
  job.files = [];
  setTimeout(() => jobs.delete(job.id), KEEP_MS).unref();
  if (current !== job) return;
  current = null;
  clearTimeout(silent);
  next();
}

function watch(job: Job) {
  clearTimeout(silent);
  silent = setTimeout(() => { if (current === job) child?.kill(); }, SILENT_MS);
  silent.unref();
}

function reader(): ChildProcess {
  if (child) return child;
  const { WATCH_REPORT_DEPENDENCIES: _, ...env } = process.env; // the dev server would restart for files of the reader
  const c = child = fork(fileURLToPath(new URL('./process.ts', import.meta.url)), [], { execArgv: ['--import', 'tsx'], serialization: 'advanced', env });
  c.on('message', (m: any) => {
    const job = current;
    if (!job || m?.id !== job.id) return;
    if (m.type === 'progress') { job.status = { state: 'reading', text: m.text, part: m.part }; watch(job); }
    if (m.type === 'done') finish(job, { state: 'done', reading: m.reading });
    if (m.type === 'failed') finish(job, { state: 'failed', error: m.error });
  });
  const gone = () => {
    if (child !== c) return;
    child = null;
    if (current) finish(current, { state: 'failed', error: 'This bill could not be read. Please try again or use another file.' });
  };
  c.on('exit', gone);
  c.on('error', gone);
  c.unref();
  c.channel?.unref();
  return c;
}

function next() {
  clearTimeout(idle);
  if (current) return;
  const job = queue.shift();
  if (!job) {
    idle = setTimeout(() => child?.kill(), IDLE_MS);
    idle.unref();
    return;
  }
  current = job;
  watch(job);
  reader().send({ type: 'read', id: job.id, files: job.files, suppliers: job.suppliers });
}

/** Starts reading. One bill at a time, the others wait. Null when too many are waiting. */
export function startReading(owner: string, files: BillFile[], suppliers: KnownSupplier[]): string | null {
  if (queue.length >= MAX_WAITING) return null;
  const job: Job = { id: newId('bill'), owner, files, suppliers, status: { state: 'reading', text: 'Waiting for another bill to finish…', part: 0 } };
  jobs.set(job.id, job);
  queue.push(job);
  next();
  return job.id;
}

export function readingStatus(owner: string, id: string): BillJob | null {
  const job = jobs.get(id);
  return job?.owner === owner ? job.status : null;
}
