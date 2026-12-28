import {
  HostErrorCode,
  hostErrorPayloadSchema,
  normalizeHostErrorCode,
} from '../../src/ui-contract.js';

export class HostRequestError extends Error {
  readonly status: number;
  readonly code: HostErrorCode;
  readonly rawCode: string | undefined;
  readonly detail: string | undefined;
  readonly inputTokens: readonly (number | null)[] | undefined;

  constructor(options: {
    status: number;
    code: HostErrorCode;
    rawCode?: string | undefined;
    detail?: string | undefined;
    inputTokens?: readonly (number | null)[] | undefined;
    cause?: unknown;
  }) {
    super(options.rawCode ?? options.code, { cause: options.cause });
    this.name = 'HostRequestError';
    this.status = options.status;
    this.code = options.code;
    this.rawCode = options.rawCode;
    this.detail = options.detail;
    this.inputTokens = options.inputTokens;
  }
}

export function parseHostError(
  status: number,
  rawBody: string,
): HostRequestError {
  if (!rawBody.trim()) {
    return new HostRequestError({
      status,
      code:
        status === 401
          ? HostErrorCode.AUTHENTICATION_REQUIRED
          : HostErrorCode.HOST_ERROR,
    });
  }
  try {
    const parsed = hostErrorPayloadSchema.safeParse(JSON.parse(rawBody));
    if (!parsed.success) {
      return new HostRequestError({
        status,
        code: HostErrorCode.HOST_ERROR,
      });
    }
    const normalized = normalizeHostErrorCode(parsed.data.code);
    return new HostRequestError({
      status,
      code: normalized.code,
      rawCode: normalized.rawCode,
      detail: parsed.data.detail,
      inputTokens: parsed.data.inputTokens,
    });
  } catch (cause) {
    return new HostRequestError({
      status,
      code: HostErrorCode.HOST_ERROR,
      cause,
    });
  }
}
