export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeName(name: string): string {
  // Drop academic titles so "Dr. Jane Doe" and "Jane Doe" compare equal.
  return normalizeText(name)
    .replace(/\b(dr|prof|professor|mr|mrs|ms|phd|md)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function surnameOf(name: string): string {
  const parts = normalizeName(name).split(' ').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function normalizeDoi(doi: string | null | undefined): string | undefined {
  if (!doi) return undefined;
  const cleaned = doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  return cleaned ? cleaned.toLowerCase() : undefined;
}

export function normalizeOrcid(orcid: string | null | undefined): string | undefined {
  if (!orcid) return undefined;
  const match = orcid.match(/(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/i);
  return match?.[1]?.toUpperCase();
}

export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function errorMessage(error: unknown): string {
  return explainKnownError(error instanceof Error ? error.message : String(error));
}

/**
 * Errors whose raw text helps nobody, in words that say what to do. The local model is reached
 * through an ngrok tunnel; when the laptop or the tunnel is off, ngrok answers with ERR_NGROK_3200.
 */
export function explainKnownError(message: string): string {
  const tunnel = message.match(/endpoint\s+(\S+?\.ngrok[-\w.]*)\s+is offline/i)?.[1];
  if (tunnel || /ERR_NGROK_3200/.test(message)) {
    return `The AI model is offline: its ngrok tunnel${tunnel ? ` (${tunnel})` : ''} is not running. Start the model server and ngrok on the model computer, then try again.`;
  }
  if (/ERR_NGROK_(3004|8012)/.test(message)) {
    return 'The AI model’s ngrok tunnel is up but the model server behind it is not answering. Start the model server, then try again.';
  }
  return message.replace(/\r/g, '').trim();
}

/**
 * Runs tasks with at most `size` at a time. `run` waits for a free slot, starts the task and returns;
 * `drain` waits for every started task. The first task error is rethrown by the next `run` or `drain`.
 */
export class TaskPool {
  private running = new Set<Promise<void>>();
  private error: unknown = null;
  private failed = false;

  constructor(private readonly size: number) {}

  get active(): number {
    return this.running.size;
  }

  private rethrow(): void {
    if (this.failed) throw this.error;
  }

  async run(task: () => Promise<void>): Promise<void> {
    this.rethrow();
    while (this.running.size >= this.size) {
      await Promise.race(this.running);
      this.rethrow();
    }
    const p: Promise<void> = task()
      .catch((error) => {
        if (!this.failed) {
          this.failed = true;
          this.error = error;
        }
      })
      .finally(() => this.running.delete(p));
    this.running.add(p);
  }

  async drain(): Promise<void> {
    while (this.running.size) await Promise.race(this.running);
    this.rethrow();
  }
}
