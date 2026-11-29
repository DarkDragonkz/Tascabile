const statusFor = {
  INVALID_REQUEST: 400,
  UNAUTHORIZED: 401,
  ACCESS_DENIED: 403,
  HUMAN_VERIFICATION_REQUIRED: 403,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  UPSTREAM_INVALID: 502,
  UPSTREAM_REDIRECT: 502,
  UPSTREAM_UNAVAILABLE: 502,
  UPSTREAM_RATE_LIMITED: 503,
  CATALOG_DISABLED: 503,
  BUSY: 503,
  UPSTREAM_TIMEOUT: 504,
} as const;

export class GatewayError extends Error {
  readonly code: keyof typeof statusFor;
  readonly retryable: boolean;
  readonly retryAfter?: number;
  readonly status: number;

  constructor(code: keyof typeof statusFor, retryable = false, retryAfter?: number) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
    this.status = statusFor[code];
  }
}
