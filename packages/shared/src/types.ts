import type { DependencyStatus, HealthOverallStatus } from './enums.js';

export interface ApiErrorDetail {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiMeta {
  requestId?: string;
  timestamp: string;
}

export type ApiResponse<T = unknown> =
  | { success: true; data: T; meta: ApiMeta }
  | { success: false; error: ApiErrorDetail; meta: ApiMeta };

export interface UserOwned {
  readonly userId: string;
}

export interface ServiceCheckResult {
  status: DependencyStatus;
  latencyMs?: number;
  message: string;
}

export interface HealthCheckData {
  status: HealthOverallStatus;
  service: string;
  version: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
  checks: {
    api: ServiceCheckResult;
    database: ServiceCheckResult;
  };
}
