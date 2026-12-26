export type SnapshotLimits = {
  maxRequests: number;
  maxTotalBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxConcurrency: number;
  maxDurationMs: number;
};

export const DEFAULT_SNAPSHOT_LIMITS: Readonly<SnapshotLimits> = {
  maxRequests: 24,
  maxTotalBytes: 16 * 1024 * 1024,
  maxFiles: 8,
  maxFileBytes: 128 * 1024,
  maxConcurrency: 4,
  maxDurationMs: 30_000,
};

export class SnapshotConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotConfigurationError";
  }
}

const LIMIT_ENV: Record<keyof SnapshotLimits, { name: string; maximum: number }> = {
  maxRequests: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_REQUESTS",
    maximum: 100,
  },
  maxTotalBytes: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_TOTAL_BYTES",
    maximum: 32 * 1024 * 1024,
  },
  maxFiles: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_FILES",
    maximum: 40,
  },
  maxFileBytes: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_FILE_BYTES",
    maximum: 512 * 1024,
  },
  maxConcurrency: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_CONCURRENCY",
    maximum: 4,
  },
  maxDurationMs: {
    name: "DIFFSCOPE_SNAPSHOT_MAX_DURATION_MS",
    maximum: 30_000,
  },
};

export class SnapshotBudgetError extends Error {
  constructor(
    public readonly reason:
      | "request-budget"
      | "byte-budget"
      | "file-budget"
      | "duration",
    message: string,
  ) {
    super(message);
    this.name = "SnapshotBudgetError";
  }
}

export function readSnapshotLimits(
  environment: Record<string, string | undefined> = process.env,
): SnapshotLimits {
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS };

  for (const key of Object.keys(LIMIT_ENV) as (keyof SnapshotLimits)[]) {
    const { name, maximum } = LIMIT_ENV[key];
    const configured = environment[name];
    if (configured === undefined || configured.trim() === "") continue;

    const value = Number(configured);
    if (
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > maximum
    ) {
      throw new SnapshotConfigurationError(
        `${name} must be an integer between 1 and ${maximum}.`,
      );
    }
    limits[key] = value;
  }

  return limits;
}

export class SnapshotBudget {
  private requestCount = 0;
  private downloadedBytes = 0;
  private consideredFiles = 0;
  private readonly deadline: number;

  constructor(
    readonly limits: SnapshotLimits,
    startedAt = Date.now(),
  ) {
    this.deadline = startedAt + limits.maxDurationMs;
  }

  get requestsUsed(): number {
    return this.requestCount;
  }

  get bytesDownloaded(): number {
    return this.downloadedBytes;
  }

  get filesConsidered(): number {
    return this.consideredFiles;
  }

  remainingMs(): number {
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) {
      throw new SnapshotBudgetError(
        "duration",
        "Repository snapshot time limit reached.",
      );
    }
    return remaining;
  }

  reserveRequest(): void {
    this.remainingMs();
    if (this.requestCount >= this.limits.maxRequests) {
      throw new SnapshotBudgetError(
        "request-budget",
        "Repository snapshot request limit reached.",
      );
    }
    this.requestCount += 1;
  }

  recordDownloadedBytes(byteLength: number): void {
    if (this.downloadedBytes + byteLength > this.limits.maxTotalBytes) {
      throw new SnapshotBudgetError(
        "byte-budget",
        "Repository snapshot download limit reached.",
      );
    }
    this.downloadedBytes += byteLength;
  }

  considerFile(): boolean {
    if (this.consideredFiles >= this.limits.maxFiles) return false;
    this.consideredFiles += 1;
    return true;
  }
}
