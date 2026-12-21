import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AskRepositoryResponseSchema,
  ProjectAiSummaryResponseSchema,
  ProjectRepositoryDetailSchema,
  ProjectRepositoryListSchema,
  RefreshRepositoryResponseSchema,
} from '@jobpilot/shared';
import { authorized } from '@/api/client';

const base = '/projects/repositories';
export const repositoryKeys = {
  list: ['projects', 'repositories'] as const,
  detail: (id: string) => ['projects', 'repositories', id] as const,
};

export function useRepositories(enabled: boolean) {
  return useQuery({
    queryKey: repositoryKeys.list,
    enabled,
    queryFn: async ({ signal }) =>
      ProjectRepositoryListSchema.parse(await authorized(base, 'GET', undefined, signal)),
  });
}

export function useRepository(id: string | undefined) {
  return useQuery({
    queryKey: repositoryKeys.detail(id ?? ''),
    enabled: Boolean(id),
    queryFn: async ({ signal }) =>
      ProjectRepositoryDetailSchema.parse(
        await authorized(`${base}/${id}`, 'GET', undefined, signal),
      ),
  });
}

export function useConnectRepository() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (url: string) =>
      ProjectRepositoryDetailSchema.parse(await authorized(base, 'POST', { url })),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['projects'] }),
        qc.invalidateQueries({ queryKey: ['interview', 'projects'] }),
      ]),
  });
}

export function useRefreshRepository() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      RefreshRepositoryResponseSchema.parse(await authorized(`${base}/${id}/refresh`, 'POST')),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['projects'] }),
        qc.invalidateQueries({ queryKey: ['interview', 'projects'] }),
      ]),
  });
}

export function useDeleteRepository() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => authorized(`${base}/${id}`, 'DELETE'),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['projects'] }),
        qc.invalidateQueries({ queryKey: ['interview', 'projects'] }),
      ]),
  });
}

export function useAskRepository(id: string) {
  return useMutation({
    mutationFn: async (question: string) =>
      AskRepositoryResponseSchema.parse(
        await authorized(`${base}/${id}/ask`, 'POST', { question }),
      ),
  });
}

export function useRepositorySummary(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      ProjectAiSummaryResponseSchema.parse(await authorized(`${base}/${id}/ai-summary`, 'POST')),
    onSuccess: () => qc.invalidateQueries({ queryKey: repositoryKeys.detail(id) }),
  });
}

const MESSAGES: Record<string, string> = {
  INVALID_REPOSITORY_URL: 'Enter a public GitHub URL like https://github.com/owner/name.',
  REPOSITORY_NOT_FOUND: 'We could not find that repository, or it is not public.',
  GITHUB_RATE_LIMITED: 'GitHub is rate limiting requests right now. Try again in a few minutes.',
  REPOSITORY_TOO_LARGE: 'That repository is too large to analyse. Try a smaller one.',
  REPOSITORY_EXISTS: 'You have already connected this repository.',
  REPOSITORY_LIMIT: 'You have reached your repository limit. Delete one or upgrade your plan.',
  ANALYSIS_RATE_LIMITED: 'You have reached today’s analysis limit. Try again tomorrow.',
  ANALYSIS_TIMEOUT: 'The analysis took too long. Try a smaller repository.',
  NO_SOURCE_FILES: 'No analysable source files were found in that repository.',
  GITHUB_UNAVAILABLE: 'GitHub could not be reached. Try again shortly.',
  ARCHIVE_INVALID: 'The repository archive could not be read.',
};

export function repositoryErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return (typeof code === 'string' && MESSAGES[code]) || 'Something went wrong. Please try again.';
}
