/** The part of VS Code's CancellationToken that the queue uses. */
export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

/** The error of a job that was dropped before it started, because nobody waited for it any more. */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled.');
  }
}

interface Job {
  start: () => void;
  reject: (error: Error) => void;
  started: boolean;
  /** Tokens of those who wait for the job, which have not been cancelled. */
  holders: number;
  /** Whether someone waits for the job without a token, so that it is never dropped. */
  kept: boolean;
  listeners: { dispose(): void }[];
}

/**
 * Runs jobs one after another, at most `limit` at a time, in the order they
 * were added. Jobs have keys, so that several callers can wait for the same
 * job; a job that has not started yet is dropped once all of them have been
 * cancelled.
 */
export class JobQueue {
  private active = 0;
  private readonly waiting: Job[] = [];
  private readonly jobs = new Map<string, Job>();

  constructor(readonly limit: number) {}

  /** Number of running jobs. */
  get running(): number {
    return this.active;
  }

  /**
   * Adds a job. Call `hold` afterwards for each caller that waits for it;
   * until then, it is not dropped.
   */
  add<T>(key: string, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        started: false,
        holders: 0,
        kept: false,
        listeners: [],
        reject,
        start: () => {
          job.started = true;
          this.active++;
          // Frees the slot before callers continue. A task that throws at once
          // frees it as well.
          const done = () => {
            this.active--;
            this.finish(key, job);
            this.next();
          };
          Promise.resolve().then(task).then(
            (value) => { done(); resolve(value); },
            (error: unknown) => { done(); reject(error); }
          );
        },
      };
      this.jobs.set(key, job);
      this.waiting.push(job);
      this.next();
    });
  }

  /**
   * Records that a caller waits for the job with this key, if it has not
   * finished. Without a token, the job is kept even if others cancel.
   */
  hold(key: string, token?: CancellationToken): void {
    const job = this.jobs.get(key);
    if (!job) return;
    if (!token) {
      job.kept = true;
      return;
    }
    job.holders++;
    const release = () => {
      job.holders--;
      this.drop(key, job);
    };
    if (token.isCancellationRequested) release();
    else job.listeners.push(token.onCancellationRequested(release));
  }

  private drop(key: string, job: Job): void {
    if (job.started || job.kept || job.holders > 0) return;
    const index = this.waiting.indexOf(job);
    if (index >= 0) this.waiting.splice(index, 1);
    this.finish(key, job);
    job.reject(new Cancelled());
  }

  private finish(key: string, job: Job): void {
    if (this.jobs.get(key) === job) this.jobs.delete(key);
    for (const listener of job.listeners) listener.dispose();
    job.listeners = [];
  }

  private next(): void {
    while (this.active < this.limit) {
      const job = this.waiting.shift();
      if (!job) return;
      job.start();
    }
  }
}
