import { QueryClient } from '@tanstack/react-query';
import { HostErrorCode } from '../../src/ui-contract.js';
import { HostRequestError } from './host-error.js';

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 415, 422]);

export function shouldRetryReadQuery(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= 2) {
    return false;
  }
  if (error instanceof HostRequestError) {
    if (
      NON_RETRYABLE_STATUSES.has(error.status) ||
      error.code === HostErrorCode.HOST_CLOSING
    ) {
      return false;
    }
  }
  if (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TypeError')
  ) {
    return error.name !== 'AbortError';
  }
  return true;
}

export function createWorkbenchQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryReadQuery,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
