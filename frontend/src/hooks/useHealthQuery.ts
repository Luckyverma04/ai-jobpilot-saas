import { useQuery } from '@tanstack/react-query';
import { fetchSystemHealth } from '@/api/health';

export function useHealthQuery() {
  return useQuery({
    queryKey: ['system-health'],
    queryFn: ({ signal }) => fetchSystemHealth(signal),
    refetchInterval: 30_000,
    retry: 1,
  });
}
