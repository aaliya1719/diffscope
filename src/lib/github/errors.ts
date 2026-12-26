import type { ApiErrorCode } from "@/lib/types";

export class DiffScopeError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly status = 500,
    public readonly retryAt?: string,
  ) {
    super(message);
    this.name = "DiffScopeError";
  }
}
