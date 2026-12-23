import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AnalyzeStarRequestDto,
  CompanyPrepResponseSchema,
  CreateInterviewEventSchema,
  CreateInterviewSessionResponseSchema,
  CreateKnowledgeDocumentSchema,
  DueReviewsResponseSchema,
  EvaluateTurnResponseSchema,
  GenerateJobPrepResponseSchema,
  GenerateProjectDeepDiveResponseSchema,
  GradeReviewResponseSchema,
  InterviewDashboardResponseSchema,
  InterviewEventDtoSchema,
  InterviewEventPlanResponseSchema,
  InterviewEventsListResponseSchema,
  InterviewFeaturesSchema,
  InterviewJobPrepReportSchema,
  InterviewPaginatedQuestionsSchema,
  InterviewPaginatedSessionsSchema,
  InterviewProfileDtoSchema,
  InterviewQuestionDtoSchema,
  InterviewQuestionGenerateResponseSchema,
  InterviewSessionDetailSchema,
  KnowledgeDocumentDtoSchema,
  KnowledgeLibraryListResponseSchema,
  KnowledgeSearchResponseSchema,
  ManualJobPrepResponseSchema,
  ProjectDeepDiveListResponseSchema,
  ReadinessTrendResponseSchema,
  RevisionScheduleResponseSchema,
  StarAnalysisSchema,
  SubmitInterviewAnswerResponseSchema,
  type AnalyzeInterviewProfileRequestDto,
  type CreateInterviewEventDto,
  type CreateInterviewSessionDto,
  type CreateKnowledgeDocumentDto,
  type EvaluateTurnRequestDto,
  type GenerateInterviewQuestionsDto,
  type GenerateJobPrepRequestDto,
  type GenerateProjectDeepDiveRequestDto,
  type GradeReviewRequestDto,
  type InterviewDashboardResponseDto,
  type InterviewFeaturesDto,
  type InterviewJobPrepReportDto,
  type SubmitInterviewAnswerDto,
  type InterviewPaginatedQuestionsDto,
  type InterviewProfileCreateDto,
  type InterviewProfileUpdateDto,
  type InterviewUserCorrectionsDto,
  type KnowledgeLibraryListResponseDto,
  type KnowledgeSearchRequestDto,
  type ManualJobPrepRequestDto,
  type ProjectDeepDiveListResponseDto,
  type UpdateInterviewEventDto,
  type UpdateInterviewQuestionStateDto,
} from '@jobpilot/shared';
import { z } from 'zod';
import { authorized, useSession } from '@/api/client';

export const interviewKeys = {
  features: ['interview', 'features'] as const,
  dashboard: ['interview', 'dashboard'] as const,
  questions: (filters: Record<string, string>) => ['interview', 'questions', filters] as const,
  jobPrep: (jobId: string, resumeId?: string) =>
    ['interview', 'job-prep', jobId, resumeId ?? 'default'] as const,
  library: ['interview', 'library'] as const,
  projects: ['interview', 'projects'] as const,
  sessions: ['interview', 'sessions'] as const,
  sessionDetail: (sessionId: string) => ['interview', 'session', sessionId] as const,
  reviewsDue: ['interview', 'reviews', 'due'] as const,
  events: ['interview', 'events'] as const,
  eventPlan: (eventId: string) => ['interview', 'events', eventId, 'plan'] as const,
  readinessTrend: (days: number) => ['interview', 'readiness', 'trend', days] as const,
  companyPrep: (jobId: string) => ['interview', 'company-prep', jobId] as const,
  revisionSchedule: ['interview', 'revision-schedule'] as const,
};

export function useInterviewFeatures() {
  const user = useSession();
  return useQuery<InterviewFeaturesDto>({
    queryKey: interviewKeys.features,
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) =>
      InterviewFeaturesSchema.parse(await authorized('/interview/features', 'GET', undefined, signal)),
  });
}

// Fails closed: automation stays hidden until the server says it is enabled.
export function useAutoApplyEnabled() {
  return useInterviewFeatures().data?.autoApplyEnabled === true;
}

export function useInterviewDashboard(enabled: boolean) {
  return useQuery<InterviewDashboardResponseDto>({
    queryKey: interviewKeys.dashboard,
    enabled,
    queryFn: async ({ signal }) =>
      InterviewDashboardResponseSchema.parse(
        await authorized('/interview/dashboard', 'GET', undefined, signal),
      ),
  });
}

export function useCreateInterviewProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: InterviewProfileCreateDto) =>
      InterviewProfileDtoSchema.parse(await authorized('/interview/profile', 'POST', payload)),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
  });
}

export function useUpdateInterviewProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      profileId,
      payload,
    }: {
      profileId: string;
      payload: InterviewProfileUpdateDto;
    }) =>
      InterviewProfileDtoSchema.parse(
        await authorized(`/interview/profile/${profileId}`, 'PATCH', payload),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
  });
}

export function useDeleteInterviewProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (profileId: string) =>
      authorized(`/interview/profile/${profileId}`, 'DELETE'),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
  });
}

const AnalyzeResponseSchema = z.strictObject({
  profile: InterviewProfileDtoSchema,
  cached: z.boolean(),
});

export function useAnalyzeInterviewProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: AnalyzeInterviewProfileRequestDto) =>
      AnalyzeResponseSchema.parse(await authorized('/interview/profile/analyze', 'POST', payload)),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
  });
}

export function useSaveInterviewCorrections() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      profileId,
      payload,
    }: {
      profileId: string;
      payload: InterviewUserCorrectionsDto;
    }) =>
      InterviewProfileDtoSchema.parse(
        await authorized(`/interview/profile/${profileId}/corrections`, 'PATCH', payload),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
  });
}

export function useInterviewQuestions(
  enabled: boolean,
  filters: {
    search?: string;
    topic?: string;
    category?: string;
    difficulty?: string;
    bookmarkedOnly?: boolean;
    unansweredOnly?: boolean;
    resumeId?: string;
    page?: number;
  },
) {
  const params: Record<string, string> = {};
  if (filters.search?.trim()) params.search = filters.search.trim();
  if (filters.topic) params.topic = filters.topic;
  if (filters.category) params.category = filters.category;
  if (filters.difficulty) params.difficulty = filters.difficulty;
  if (filters.bookmarkedOnly) params.bookmarkedOnly = 'true';
  if (filters.unansweredOnly) params.unansweredOnly = 'true';
  if (filters.resumeId) params.resumeId = filters.resumeId;
  if (filters.page && filters.page > 1) params.page = String(filters.page);

  const qs = new URLSearchParams(params).toString();

  return useQuery<InterviewPaginatedQuestionsDto>({
    queryKey: interviewKeys.questions(params),
    enabled,
    queryFn: async ({ signal }) =>
      InterviewPaginatedQuestionsSchema.parse(
        await authorized(
          qs ? `/interview/questions?${qs}` : '/interview/questions',
          'GET',
          undefined,
          signal,
        ),
      ),
  });
}

export function useGenerateInterviewQuestions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: GenerateInterviewQuestionsDto) =>
      InterviewQuestionGenerateResponseSchema.parse(
        await authorized('/interview/questions/generate', 'POST', payload),
      ),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['interview', 'questions'] }),
        qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
      ]);
    },
  });
}

export function useUpdateInterviewQuestionState() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      questionId,
      payload,
    }: {
      questionId: string;
      payload: UpdateInterviewQuestionStateDto;
    }) =>
      InterviewQuestionDtoSchema.parse(
        await authorized(`/interview/questions/${questionId}`, 'PATCH', payload),
      ),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['interview', 'questions'] }),
        qc.invalidateQueries({ queryKey: ['interview', 'job-prep'] }),
      ]),
  });
}

export function useJobPrepReport(enabled: boolean, jobId?: string, resumeId?: string) {
  return useQuery<InterviewJobPrepReportDto>({
    queryKey: interviewKeys.jobPrep(jobId ?? '', resumeId),
    enabled: enabled && Boolean(jobId),
    queryFn: async ({ signal }) => {
      const qs = resumeId ? `?resumeId=${encodeURIComponent(resumeId)}` : '';
      return InterviewJobPrepReportSchema.parse(
        await authorized(`/interview/jobs/${jobId}/prep${qs}`, 'GET', undefined, signal),
      );
    },
  });
}

export function useGenerateJobPrep(jobId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: GenerateJobPrepRequestDto) => {
      if (!jobId) throw new Error('Select a job first.');
      return GenerateJobPrepResponseSchema.parse(
        await authorized(`/interview/jobs/${jobId}/prep`, 'POST', payload),
      );
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['interview', 'job-prep', jobId] }),
        qc.invalidateQueries({ queryKey: ['interview', 'questions'] }),
        qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
      ]);
    },
  });
}

export function useCreateManualJobPrep() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: ManualJobPrepRequestDto) =>
      ManualJobPrepResponseSchema.parse(
        await authorized('/interview/jobs/manual', 'POST', payload),
      ),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['interview', 'questions'] }),
        qc.invalidateQueries({ queryKey: interviewKeys.dashboard }),
      ]);
    },
  });
}

export function useKnowledgeLibrary(enabled: boolean) {
  return useQuery<KnowledgeLibraryListResponseDto>({
    queryKey: interviewKeys.library,
    enabled,
    queryFn: async ({ signal }) =>
      KnowledgeLibraryListResponseSchema.parse(
        await authorized('/interview/library/documents', 'GET', undefined, signal),
      ),
  });
}

export function useAddKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateKnowledgeDocumentDto) =>
      KnowledgeDocumentDtoSchema.parse(
        await authorized(
          '/interview/library/documents',
          'POST',
          CreateKnowledgeDocumentSchema.parse(payload),
        ),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.library }),
  });
}

export function useUploadKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (form: FormData) =>
      KnowledgeDocumentDtoSchema.parse(
        await authorized('/interview/library/upload', 'POST', form),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.library }),
  });
}

export function useSearchKnowledgeLibrary() {
  return useMutation({
    mutationFn: async (payload: KnowledgeSearchRequestDto) =>
      KnowledgeSearchResponseSchema.parse(
        await authorized('/interview/library/search', 'POST', payload),
      ),
  });
}

export function useReindexKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (documentId: string) =>
      KnowledgeDocumentDtoSchema.parse(
        await authorized(`/interview/library/documents/${documentId}/reindex`, 'POST', {}),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.library }),
  });
}

export function useToggleSaveKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ documentId, save }: { documentId: string; save: boolean }) =>
      KnowledgeDocumentDtoSchema.parse(
        await authorized(
          `/interview/library/documents/${documentId}/save`,
          save ? 'POST' : 'DELETE',
          save ? {} : undefined,
        ),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.library }),
  });
}

export function useDeleteKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (documentId: string) =>
      authorized(`/interview/library/documents/${documentId}`, 'DELETE'),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.library }),
  });
}

export function useProjectDeepDives(enabled: boolean) {
  return useQuery<ProjectDeepDiveListResponseDto>({
    queryKey: interviewKeys.projects,
    enabled,
    queryFn: async ({ signal }) =>
      ProjectDeepDiveListResponseSchema.parse(
        await authorized('/interview/projects', 'GET', undefined, signal),
      ),
  });
}

export function useGenerateProjectDeepDive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: GenerateProjectDeepDiveRequestDto) =>
      GenerateProjectDeepDiveResponseSchema.parse(
        await authorized('/interview/projects', 'POST', payload),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.projects }),
  });
}

export function useDeleteProjectDeepDive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (guideId: string) =>
      authorized(`/interview/projects/${guideId}`, 'DELETE'),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.projects }),
  });
}

export function useMockSessions(enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.sessions,
    enabled,
    queryFn: async ({ signal }) =>
      InterviewPaginatedSessionsSchema.parse(
        await authorized('/interview/sessions?page=1&limit=20', 'GET', undefined, signal),
      ),
  });
}

export function useMockSessionDetail(sessionId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.sessionDetail(sessionId ?? 'none'),
    enabled: enabled && Boolean(sessionId),
    queryFn: async ({ signal }) =>
      InterviewSessionDetailSchema.parse(
        await authorized(`/interview/sessions/${sessionId}`, 'GET', undefined, signal),
      ),
  });
}

export function useCreateMockSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateInterviewSessionDto) =>
      CreateInterviewSessionResponseSchema.parse(
        await authorized('/interview/sessions', 'POST', payload),
      ),
    onSuccess: (data) => {
      qc.setQueryData(interviewKeys.sessionDetail(data.session.id), data.session);
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
      void qc.invalidateQueries({ queryKey: interviewKeys.dashboard });
    },
  });
}

export function useSubmitMockAnswer(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: SubmitInterviewAnswerDto) =>
      SubmitInterviewAnswerResponseSchema.parse(
        await authorized(`/interview/sessions/${sessionId}/answer`, 'POST', payload),
      ),
    onSuccess: (data) => {
      qc.setQueryData(interviewKeys.sessionDetail(sessionId), data.session);
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
      void qc.invalidateQueries({ queryKey: interviewKeys.dashboard });
    },
  });
}

export function usePauseMockSession(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      InterviewSessionDetailSchema.parse(
        await authorized(`/interview/sessions/${sessionId}/pause`, 'POST'),
      ),
    onSuccess: (session) => {
      qc.setQueryData(interviewKeys.sessionDetail(sessionId), session);
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
    },
  });
}

export function useResumeMockSession(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      InterviewSessionDetailSchema.parse(
        await authorized(`/interview/sessions/${sessionId}/resume`, 'POST'),
      ),
    onSuccess: (session) => {
      qc.setQueryData(interviewKeys.sessionDetail(sessionId), session);
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
    },
  });
}

export function useEndMockSession(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      InterviewSessionDetailSchema.parse(
        await authorized(`/interview/sessions/${sessionId}/end`, 'POST'),
      ),
    onSuccess: (session) => {
      qc.setQueryData(interviewKeys.sessionDetail(sessionId), session);
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
      void qc.invalidateQueries({ queryKey: interviewKeys.dashboard });
    },
  });
}

export function useDeleteMockSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string) =>
      authorized(`/interview/sessions/${sessionId}`, 'DELETE'),
    onSuccess: (_data, sessionId) => {
      qc.removeQueries({ queryKey: interviewKeys.sessionDetail(sessionId) });
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
      void qc.invalidateQueries({ queryKey: interviewKeys.dashboard });
    },
  });
}

export function useEvaluateMockTurn(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      turnId,
      payload,
    }: {
      turnId: string;
      payload: EvaluateTurnRequestDto;
    }) =>
      EvaluateTurnResponseSchema.parse(
        await authorized(`/interview/sessions/${sessionId}/turns/${turnId}/evaluate`, 'POST', payload),
      ),
    onSuccess: (data) => {
      if (data.session) {
        qc.setQueryData(interviewKeys.sessionDetail(sessionId), data.session);
      } else {
        void qc.invalidateQueries({ queryKey: interviewKeys.sessionDetail(sessionId) });
      }
      void qc.invalidateQueries({ queryKey: interviewKeys.sessions });
      void qc.invalidateQueries({ queryKey: interviewKeys.reviewsDue });
      void qc.invalidateQueries({ queryKey: interviewKeys.revisionSchedule });
    },
  });
}

export function useDueReviews(enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.reviewsDue,
    enabled,
    queryFn: async ({ signal }) =>
      DueReviewsResponseSchema.parse(
        await authorized('/interview/reviews/due', 'GET', undefined, signal),
      ),
  });
}

export function useGradeReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ reviewId, payload }: { reviewId: string; payload: GradeReviewRequestDto }) =>
      GradeReviewResponseSchema.parse(
        await authorized(`/interview/reviews/${reviewId}/grade`, 'POST', payload),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: interviewKeys.reviewsDue });
      void qc.invalidateQueries({ queryKey: interviewKeys.revisionSchedule });
    },
  });
}

export function useInterviewEvents(enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.events,
    enabled,
    queryFn: async ({ signal }) =>
      InterviewEventsListResponseSchema.parse(
        await authorized('/interview/events', 'GET', undefined, signal),
      ),
  });
}

export function useCreateInterviewEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateInterviewEventDto) =>
      InterviewEventDtoSchema.parse(
        await authorized('/interview/events', 'POST', CreateInterviewEventSchema.parse(payload)),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: interviewKeys.events });
      void qc.invalidateQueries({ queryKey: interviewKeys.revisionSchedule });
    },
  });
}

export function useUpdateInterviewEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ eventId, payload }: { eventId: string; payload: UpdateInterviewEventDto }) =>
      InterviewEventDtoSchema.parse(await authorized(`/interview/events/${eventId}`, 'PATCH', payload)),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: interviewKeys.events });
      void qc.invalidateQueries({ queryKey: interviewKeys.eventPlan(vars.eventId) });
      void qc.invalidateQueries({ queryKey: interviewKeys.revisionSchedule });
    },
  });
}

export function useDeleteInterviewEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (eventId: string) => authorized(`/interview/events/${eventId}`, 'DELETE'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: interviewKeys.events });
      void qc.invalidateQueries({ queryKey: interviewKeys.revisionSchedule });
    },
  });
}

export function useInterviewEventPlan(eventId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.eventPlan(eventId ?? ''),
    enabled: enabled && Boolean(eventId),
    queryFn: async ({ signal }) =>
      InterviewEventPlanResponseSchema.parse(
        await authorized(`/interview/events/${eventId}/plan`, 'GET', undefined, signal),
      ),
  });
}

export function useReadinessTrend(days: number, enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.readinessTrend(days),
    enabled,
    queryFn: async ({ signal }) =>
      ReadinessTrendResponseSchema.parse(
        await authorized(`/interview/readiness/trend?days=${days}`, 'GET', undefined, signal),
      ),
  });
}

export function useCompanyPrep(jobId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.companyPrep(jobId ?? ''),
    enabled: enabled && Boolean(jobId),
    queryFn: async ({ signal }) =>
      CompanyPrepResponseSchema.parse(
        await authorized(`/interview/company-prep?jobId=${encodeURIComponent(jobId ?? '')}`, 'GET', undefined, signal),
      ),
  });
}

export function useRevisionSchedule(enabled: boolean) {
  return useQuery({
    queryKey: interviewKeys.revisionSchedule,
    enabled,
    queryFn: async ({ signal }) =>
      RevisionScheduleResponseSchema.parse(
        await authorized('/interview/revision-schedule', 'GET', undefined, signal),
      ),
  });
}

export function useAnalyzeStar() {
  return useMutation({
    mutationFn: async (payload: AnalyzeStarRequestDto) =>
      StarAnalysisSchema.parse(await authorized('/interview/star/analyze', 'POST', payload)),
  });
}
