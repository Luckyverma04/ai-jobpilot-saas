import type { ApiErrorDetail, ApiResponse } from '@jobpilot/shared';

export function buildSuccessResponse<T>(data: T, requestId?: string): ApiResponse<T> {
  return {
    success: true,
    data,
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
    },
  };
}

export function buildErrorResponse(
  error: ApiErrorDetail,
  requestId?: string
): ApiResponse<never> {
  return {
    success: false,
    error,
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
    },
  };
}
