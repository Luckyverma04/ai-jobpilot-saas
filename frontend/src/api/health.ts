import { healthSchema, type HealthCheckData } from '@jobpilot/shared';
import { apiFetch } from './client';

export function fetchSystemHealth(signal?: AbortSignal): Promise<HealthCheckData> {
  return apiFetch('/health', (data, status) => {
    const parsed = healthSchema.safeParse(data);
    if (parsed.success && status === (parsed.data.status === 'down' ? 503 : 200)) {
      return parsed.data;
    }
    return undefined;
  }, { signal });
}
