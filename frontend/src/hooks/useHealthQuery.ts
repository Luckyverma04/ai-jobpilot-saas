import { useQuery } from '@tanstack/react-query';
import { fetchSystemHealth } from '@/api/health';

export function useHealthQuery() {
  return useQuery({
    queryKey: ['system-health'],
    queryFn: ({ signal }) => fetchSystemHealth(signal),
    // The badge only needs to notice an outage; polling every 30 s woke the server constantly.
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
}
