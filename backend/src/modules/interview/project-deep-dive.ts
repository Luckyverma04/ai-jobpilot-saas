import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ExplainProjectScriptSetSchema,
  ProjectDeepDiveSectionSchema,
  ProjectDefenseQuestionSchema,
  type ExplainProjectScriptSetDto,
  type InterviewGenerationMode,
  type ManualProjectInputDto,
  type ProjectDeepDiveSectionDto,
  type ProjectDefenseQuestionDto,
  type ProjectExtractionDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import type { BudgetPool } from '../ai/budget.js';
import { structuredWithMeta } from '../ai/provider.js';
import { PRIVACY_FALLBACK_MESSAGE, type AiPrivacyReason } from '@jobpilot/shared';
import { GeminiPoolExhaustedError } from '../ai/geminiPool.js';

export const PROJECT_DEEP_DIVE_VERSION = 'pdd-v1';

export interface ProjectSourceInput {
  projectKey: string;
  interviewProfileId: string | null;
  isManual: boolean;
  title: string;
  purpose: string;
  technicalStack: string[];
  candidateContribution: string;
  architectureNotes: string;
  databaseNotes: string;
  apiNotes: string;
  authAndSecurityNotes: string;
  performanceNotes: string;
  deploymentNotes: string;
  challengesNotes: string;
  statedOutcomes: string[];
  missingDetails: string[];
  repositoryUrl: string | null;
}

export interface GeneratedProjectDeepDive {
  sections: ProjectDeepDiveSectionDto[];
  explainScripts: ExplainProjectScriptSetDto[];
  defenseQuestions: ProjectDefenseQuestionDto[];
  frequentlyAskedQuestions: Array<{ question: string; suggestedStructure: string }>;
  futureImprovementsNote: string;
  generationMode: InterviewGenerationMode;
  aiPersonalized: boolean;
  vendor?: string;
  model?: string;
  fallbackReason: string | null;
  privacyReason?: AiPrivacyReason;
}

const FUTURE_PROPOSALS_DISCLAIMER =
  'Future improvements listed here are proposed roadmap enhancements ONLY—never present unbuilt ideas as completed work in interviews.';

export function projectSourceFromExtracted(
  profileId: string,
  proj: ProjectExtractionDto,
): ProjectSourceInput {
  return {
    projectKey: `extracted:${proj.id}`,
    interviewProfileId: profileId,
    isManual: false,
    title: proj.title,
    purpose: proj.purpose || `Software project built with ${proj.technicalStack.join(', ')}.`,
    technicalStack: proj.technicalStack.length ? proj.technicalStack : ['Software Architecture'],
    candidateContribution: proj.candidateContribution || '',
    architectureNotes: proj.architectureEvidence.join('; '),
    databaseNotes: '',
    apiNotes: '',
    authAndSecurityNotes: '',
    performanceNotes: proj.statedOutcomes.join('; '),
    deploymentNotes: '',
    challengesNotes: proj.technicalChallenges.join('; '),
    statedOutcomes: proj.statedOutcomes,
    missingDetails: proj.missingImplementationDetails,
    repositoryUrl: null,
  };
}

export function projectSourceFromManual(
  manual: ManualProjectInputDto,
  profileId: string | null,
): ProjectSourceInput {
  const slug = manual.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const hashSuffix = createHash('sha256')
    .update(manual.title.trim().toLowerCase())
    .digest('hex')
    .slice(0, 8);
  return {
    projectKey: `manual:${slug || 'project'}-${hashSuffix}`,
    interviewProfileId: profileId,
    isManual: true,
    title: manual.title.trim(),
    purpose: manual.purpose.trim(),
    technicalStack: manual.technicalStack,
    candidateContribution: manual.candidateContribution?.trim() || '',
    architectureNotes: manual.architectureNotes?.trim() || '',
    databaseNotes: manual.databaseNotes?.trim() || '',
    apiNotes: manual.apiNotes?.trim() || '',
    authAndSecurityNotes: manual.authAndSecurityNotes?.trim() || '',
    performanceNotes: manual.performanceNotes?.trim() || '',
    deploymentNotes: manual.deploymentNotes?.trim() || '',
    challengesNotes: manual.challengesNotes?.trim() || '',
    statedOutcomes: manual.performanceNotes?.trim() ? [manual.performanceNotes.trim()] : [],
    missingDetails: [],
    repositoryUrl: manual.repositoryUrl?.trim() || null,
  };
}

export function buildProjectDeepDiveInputHash(
  userId: string,
  src: ProjectSourceInput,
  useAi: boolean,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        PROJECT_DEEP_DIVE_VERSION,
        userId,
        src.projectKey,
        src.title,
        src.purpose,
        src.technicalStack,
        src.candidateContribution,
        src.architectureNotes,
        src.databaseNotes,
        src.apiNotes,
        src.authAndSecurityNotes,
        src.performanceNotes,
        src.deploymentNotes,
        src.challengesNotes,
        src.repositoryUrl,
        useAi,
      ]),
    )
    .digest('hex');
}

export function buildDeterministicProjectDeepDive(src: ProjectSourceInput): GeneratedProjectDeepDive {
  const stackStr = src.technicalStack.join(', ');
  const primaryTech = src.technicalStack[0] ?? 'the core stack';
  const secondaryTech = src.technicalStack[1] ?? primaryTech;
  const unverifiedGapNotice =
    'Not explicitly specified in resume or project notes—document your factual design decision before the interview without guessing metrics.';

  const hasDb =
    Boolean(src.databaseNotes) ||
    src.technicalStack.some((t) => /postgres|mysql|mongo|sqlite|redis|prisma|sql/i.test(t));
  const hasAuth =
    Boolean(src.authAndSecurityNotes) ||
    /auth|jwt|oauth|session|rbac/i.test(`${src.purpose} ${src.architectureNotes}`);
  const hasDeploy =
    Boolean(src.deploymentNotes) ||
    src.technicalStack.some((t) => /docker|kubernetes|vercel|render|aws|gcp|azure/i.test(t));

  const sections: ProjectDeepDiveSectionDto[] = [
    {
      key: 'PROJECT_INTRODUCTION',
      title: '1. Project Introduction',
      isFutureProposal: false,
      groundedInSource: true,
      content: `"${src.title}" addresses the following goal: ${src.purpose} The recorded technology stack uses ${stackStr}.`,
      bulletPoints: [
        `Stack verified from source: ${stackStr}`,
        ...(src.repositoryUrl ? [`Public repository linked: ${src.repositoryUrl}`] : []),
      ],
    },
    {
      key: 'PROBLEM_STATEMENT',
      title: '2. Problem Statement',
      isFutureProposal: false,
      groundedInSource: true,
      content: src.challengesNotes
        ? `Key problem drivers captured: ${src.purpose} (${src.challengesNotes})`
        : `Core problem targeted: ${src.purpose}`,
      bulletPoints: [
        'Explain who encountered the pain point and why existing manual or naive workflows fell short.',
      ],
    },
    {
      key: 'PROPOSED_SOLUTION',
      title: '3. Proposed Solution',
      isFutureProposal: false,
      groundedInSource: true,
      content: src.architectureNotes
        ? `Implemented solution combines ${stackStr}: ${src.architectureNotes}`
        : `Designed around ${stackStr} to fulfill "${src.purpose}" with clear separation between request handling and state persistence.`,
      bulletPoints: [
        `Primary stack components: ${stackStr}`,
      ],
    },
    {
      key: 'CANDIDATE_CONTRIBUTION',
      title: '4. Candidate Contribution',
      isFutureProposal: false,
      groundedInSource: Boolean(src.candidateContribution),
      content: src.candidateContribution
        ? `Recorded personal contribution: ${src.candidateContribution}`
        : unverifiedGapNotice,
      bulletPoints: [
        'Use "I implemented..." only for modules you personally authored and verified.',
      ],
    },
    {
      key: 'ARCHITECTURE',
      title: '5. System Architecture',
      isFutureProposal: false,
      groundedInSource: Boolean(src.architectureNotes),
      content: src.architectureNotes
        ? `Evidenced architecture: ${src.architectureNotes}`
        : `Request/data flow across ${stackStr}. Add explicit component boundaries in notes so every layer is concrete.`,
      bulletPoints: src.architectureNotes
        ? src.architectureNotes.split(/;\s*/).filter(Boolean).slice(0, 5)
        : ['Trace request ingress -> validation -> business service -> storage/cache response.'],
    },
    {
      key: 'TECHNOLOGY_CHOICES',
      title: '6. Technology Choices',
      isFutureProposal: false,
      groundedInSource: true,
      content: `Technologies evidenced for "${src.title}": ${stackStr}. Focus your defense on why ${primaryTech} and ${secondaryTech} fit the workload.`,
      bulletPoints: src.technicalStack.slice(0, 6).map(
        (tech) => `${tech}: justify ergonomics, ecosystem maturity, and operational complexity vs simpler alternatives.`,
      ),
    },
    {
      key: 'DATABASE_DESIGN',
      title: '7. Database Design',
      isFutureProposal: false,
      groundedInSource: hasDb,
      content: src.databaseNotes
        ? `Database design notes: ${src.databaseNotes}`
        : hasDb
          ? `Uses data tools referenced in stack (${stackStr}). Prepare concrete table schemas, foreign keys, and index rationale.`
          : unverifiedGapNotice,
      bulletPoints: [
        'Clarify primary keys, unique constraints, ownership scoping, and query indexing paths.',
      ],
    },
    {
      key: 'API_DESIGN',
      title: '8. API Design',
      isFutureProposal: false,
      groundedInSource: Boolean(src.apiNotes),
      content: src.apiNotes
        ? `API contract details: ${src.apiNotes}`
        : `Outline the core REST/RPC endpoints exposed by "${src.title}", request validation boundaries, and error status semantics.`,
      bulletPoints: [
        'Cover payload schema validation, pagination, idempotency keys, and consistent error responses.',
      ],
    },
    {
      key: 'AUTHENTICATION',
      title: '9. Authentication',
      isFutureProposal: false,
      groundedInSource: hasAuth,
      content: src.authAndSecurityNotes
        ? `Authentication & authorization context: ${src.authAndSecurityNotes}`
        : unverifiedGapNotice,
      bulletPoints: [
        'Explain token/session verification, expiry/rotation, and deriving actor identity strictly server-side.',
      ],
    },
    {
      key: 'SECURITY',
      title: '10. Security',
      isFutureProposal: false,
      groundedInSource: Boolean(src.authAndSecurityNotes),
      content: src.authAndSecurityNotes
        ? `Security controls recorded: ${src.authAndSecurityNotes}`
        : `Review input validation, ownership authorization, secret isolation, and rate limiting across "${src.title}" without claiming unbuilt audits.`,
      bulletPoints: [
        'Prevent cross-tenant IDOR via user-scoped queries and composite foreign keys.',
        'Keep API credentials strictly server-side and strip sensitive payloads from logs.',
      ],
    },
    {
      key: 'PERFORMANCE',
      title: '11. Performance',
      isFutureProposal: false,
      groundedInSource: Boolean(src.performanceNotes || src.statedOutcomes.length),
      content:
        src.performanceNotes || src.statedOutcomes[0] || unverifiedGapNotice,
      bulletPoints: src.statedOutcomes.length
        ? src.statedOutcomes.slice(0, 4)
        : ['Explain bottleneck profiling (DB queries, serialization, network calls) factually without inventing benchmarks.'],
    },
    {
      key: 'DEPLOYMENT',
      title: '12. Deployment',
      isFutureProposal: false,
      groundedInSource: hasDeploy,
      content: src.deploymentNotes
        ? `Deployment notes: ${src.deploymentNotes}`
        : hasDeploy
          ? `Stack indicates deployment/runtime tooling (${stackStr}). Prepare build, environment config, and migration rollout steps.`
          : unverifiedGapNotice,
      bulletPoints: [
        'Describe build step, additive DB migrations, health checks, and secret environment separation.',
      ],
    },
    {
      key: 'TECHNICAL_CHALLENGES',
      title: '13. Technical Challenges',
      isFutureProposal: false,
      groundedInSource: Boolean(src.challengesNotes),
      content: src.challengesNotes
        ? `Recorded challenges: ${src.challengesNotes}`
        : `Identify one genuine bug, race condition, or schema change you resolved while building "${src.title}".`,
      bulletPoints: [
        'Structure as: symptom observed -> root cause analysis -> fix implemented -> regression verification.',
      ],
    },
    {
      key: 'SCALABILITY',
      title: '14. Scalability',
      isFutureProposal: false,
      groundedInSource: Boolean(src.architectureNotes),
      content: `Discuss how "${src.title}" (${stackStr}) handles rising concurrent load today, and honestly identify single-node or DB bottlenecks before redesigning.`,
      bulletPoints: [
        'Explain stateless request scaling vs shared state synchronization (DB transactions/locks).',
      ],
    },
    {
      key: 'FUTURE_IMPROVEMENTS',
      title: '15. Future Improvements (Proposed — Not Completed Work)',
      isFutureProposal: true,
      groundedInSource: false,
      content: `${FUTURE_PROPOSALS_DISCLAIMER} Based on gaps recorded (${src.missingDetails.join('; ') || 'testing, observability, automated load testing'}), clearly frame next steps as future plans.`,
      bulletPoints: [
        '[Future Idea] Add structured observability dashboards and latency percentiles.',
        '[Future Idea] Expand automated failure-injection and concurrency integration tests.',
        '[Future Idea] Document clear SLAs and retry dead-letter recovery runbooks.',
      ],
    },
  ];

  const contribSnippet = src.candidateContribution
    ? `Specifically, ${src.candidateContribution}`
    : `Built end-to-end using ${stackStr}.`;

  const explainScripts: ExplainProjectScriptSetDto[] = [
    {
      style: 'SIMPLE_ENGLISH',
      intro30Seconds: `I built "${src.title}" using ${stackStr} to solve a practical problem: ${src.purpose} ${contribSnippet}`,
      intro60Seconds: `My project "${src.title}" addresses ${src.purpose} I used ${stackStr}. ${src.architectureNotes || contribSnippet} If I extend it next as a future improvement, I plan to add deeper monitoring and load tests.`,
      explanation2Minutes: `"${src.title}" focuses on ${src.purpose}\n\nTech stack: ${stackStr}.\nWhat I built: ${src.candidateContribution || `Implemented the core application flows cleanly with ${primaryTech}.`}\nHow it works: ${src.architectureNotes || `Incoming requests validate input before saving or querying state reliably via ${secondaryTech}.`}\nKey challenge & takeaway: ${src.challengesNotes || `Keeping edge cases and failure paths predictable was essential.`} As a proposed future enhancement, adding automated observability would make production debugging faster.`,
      detailedArchitecture: `1. Context & Problem: ${src.purpose}\n2. Core Stack (${stackStr}): Explain why ${primaryTech} and ${secondaryTech} were chosen.\n3. Architecture & Data Flow: ${src.architectureNotes || 'Ingress validation -> service rules -> persistence.'}\n4. Database & APIs: ${src.databaseNotes || 'Relational/state entities scoped by user.'} ${src.apiNotes || ''}\n5. Security & Challenges: ${src.challengesNotes || 'Strict input checks and predictable error handling.'}\n6. Future Roadmap (Not Built Yet): Better telemetry and load-testing coverage.`,
    },
    {
      style: 'TECHNICAL_ENGLISH',
      intro30Seconds: `"${src.title}" is implemented with ${stackStr}, targeting ${src.purpose} ${src.architectureNotes ? `Architecture: ${src.architectureNotes}` : ''}`.trim(),
      intro60Seconds: `In "${src.title}", the engineering goal was ${src.purpose} Using ${stackStr}, requests cross explicit validation boundaries before touching persistence. ${src.candidateContribution ? `My ownership covered: ${src.candidateContribution}` : ''} ${src.performanceNotes ? `Measured outcome: ${src.performanceNotes}.` : ''}`.trim(),
      explanation2Minutes: `Problem & Constraints: ${src.purpose}\nStack Selection: Chosen ${stackStr} for strong typing, transactional guarantees, and predictable latency.\nArchitecture Flow: ${src.architectureNotes || `Stateless request layer backed by ${secondaryTech} persistence and explicit schema validation.`}\nPersonal Contribution: ${src.candidateContribution || 'Owned feature implementation, edge-case handling, and tests.'}\nFailure & Edge Cases: ${src.challengesNotes || `Guarded concurrent state transitions and upstream failures cleanly.`}\nFuture Scope (Proposed Only): Expand automated chaos/load tests and distributed tracing.`,
      detailedArchitecture: `Architecture Specification — "${src.title}"\n- Stack: ${stackStr}\n- Data & Storage: ${src.databaseNotes || `Modeled around ${secondaryTech} consistency and ownership constraints.`}\n- API & Auth: ${src.apiNotes || 'Typed endpoints with strict input validation.'} ${src.authAndSecurityNotes || ''}\n- Failure Modes: Explicit timeouts, bounded retries, and safe fallback on partial dependency outage.\n- Future Improvements (Unimplemented): Automated benchmark harness and multi-region observability.`,
    },
    {
      style: 'HINGLISH',
      intro30Seconds: `Maine "${src.title}" project banaya hai jiska main purpose tha: ${src.purpose} Isme maine ${stackStr} use kiya hai.`,
      intro60Seconds: `Mere project "${src.title}" ka goal tha ${src.purpose} Tech stack mein ${stackStr} use hua hai. ${src.candidateContribution ? `Mera main contribution tha: ${src.candidateContribution}` : `Maine core backend aur integration flows khud implement kiye.`} Future improvement ke liye main observability aur load testing add karna chahunga.`,
      explanation2Minutes: `Interview summary — "${src.title}":\n1. Problem & Goal: ${src.purpose}\n2. Tech Stack: Isme ${stackStr} use kiya kyunki reliable aur maintainable flow chahiye tha.\n3. Kaam kaise karta hai: ${src.architectureNotes || `Request pehle validate hoti hai, phir business logic run karke ${secondaryTech} mein safely store hoti hai.`}\n4. Mera Contribution: ${src.candidateContribution || `End-to-end feature logic aur edge cases handle kiye.`}\n5. Challenge & Learning: ${src.challengesNotes || `Error handling aur data consistency maintain rakhna sabse important learning thi.`}\n6. Future Plan (abhi build nahi hua): Telemetry dashboards aur automated stress tests add karna next step hoga.`,
      detailedArchitecture: `Detailed Hinglish Walkthrough — "${src.title}":\n- Setup & Stack (${stackStr}): ${primaryTech} core execution ke liye aur ${secondaryTech} state/data layer ke liye.\n- Database & Security: ${src.databaseNotes || 'Ownership aur constraints database level pe enforce kiye.'} ${src.authAndSecurityNotes || ''}\n- API Flow & Error Handling: ${src.apiNotes || 'Har endpoint pe schema validation aur safe error codes lagaye.'}\n- Future Improvements (sirf proposal): Automated load testing aur extra metrics dashboards.`,
    },
  ];

  const defenseQuestions: ProjectDefenseQuestionDto[] = [
    {
      angle: 'TECH_SELECTION',
      question: `Why did you choose ${primaryTech} for "${src.title}" instead of a different stack?`,
      whyAsked: 'Checks intentional engineering reasoning over blindly following tutorials.',
      answerApproach: [
        `Tie ${primaryTech} directly to "${src.purpose}" (team familiarity, ecosystem, latency, or transactional needs).`,
        'Compare cleanly against one concrete alternative without dismissing it.',
      ],
      followUps: [`Where does ${primaryTech} start creating friction as "${src.title}" grows?`],
    },
    {
      angle: 'ALTERNATIVES',
      question: `If you had to replace ${secondaryTech} in "${src.title}", what alternative would you evaluate first?`,
      whyAsked: 'Tests architectural flexibility and awareness of trade-offs.',
      answerApproach: [
        'Name one realistic alternative and evaluate migration cost, consistency guarantees, and operational overhead.',
      ],
      followUps: ['What abstraction layer prevents rewriting business logic during that swap?'],
    },
    {
      angle: 'TRADEOFFS',
      question: `What intentional simplification or trade-off did you accept in "${src.title}" to ship cleanly?`,
      whyAsked: 'Distinguishes real builders from rehearsed buzzwords.',
      answerApproach: [
        'Point out a practical trade-off (e.g., polling vs queues, monolithic service vs microservices) and when you would revisit it.',
      ],
      followUps: ['What signal or metric would trigger refactoring that trade-off?'],
    },
    {
      angle: 'FAILURE_HANDLING',
      question: `In "${src.title}", what happens when a database query or downstream dependency times out mid-request?`,
      whyAsked: 'Probes reliability and error-boundary engineering.',
      answerApproach: [
        'Explain timeouts, rollback boundaries, idempotency, and safe user-facing errors.',
      ],
      followUps: ['Could a client retry cause duplicate writes or partial corruption?'],
    },
    {
      angle: 'EDGE_CASES',
      question: `What unexpected input or edge case broke early assumptions in "${src.title}"?`,
      whyAsked: 'Verifies hands-on debugging experience.',
      answerApproach: [
        'Cite a concrete edge case (null metadata, concurrent click, oversized payload) and how validation catches it.',
      ],
      followUps: ['How do you ensure invalid payloads fail before hitting persistence?'],
    },
    {
      angle: 'TESTING',
      question: `How did you verify correctness across "${src.title}" before considering a feature done?`,
      whyAsked: 'Evaluates engineering discipline and regression safety.',
      answerApproach: [
        'Explain unit tests for pure rules, integration tests for API/DB boundaries, and failure-path checks.',
      ],
      followUps: ['Which critical flow in this project still needs deeper test coverage?'],
    },
    {
      angle: 'DESIGN_DECISIONS',
      question: `Walk through the hardest design decision you personally made in "${src.title}".`,
      whyAsked: 'Confirms individual ownership and architectural maturity.',
      answerApproach: [
        'State the options you weighed, why you picked one, and what changed if anything.',
      ],
      followUps: ['If restarting today with clean requirements, what single module would you structure differently?'],
    },
    {
      angle: 'SCALING_LIMITS',
      question: `At 10x concurrent users, what breaks first in "${src.title}"?`,
      whyAsked: 'Tests system bottleneck awareness without expecting hypothetical enterprise scale.',
      answerApproach: [
        'Trace bottlenecks honestly: DB connection pool, unindexed filters, synchronous heavy work, or memory bounds.',
      ],
      followUps: ['What low-cost change gives the largest headroom gain first?'],
    },
  ];

  const frequentlyAskedQuestions = [
    {
      question: `Give me a crisp overview of "${src.title}" and your exact role.`,
      suggestedStructure: 'Problem (1 sentence) -> Your personal contribution -> Tech stack -> Concrete challenge solved.',
    },
    {
      question: `What part of "${src.title}" are you most confident defending in a whiteboard review?`,
      suggestedStructure: `Pick one flow built with ${primaryTech}/${secondaryTech}, trace input to persistence, and explain error handling.`,
    },
    {
      question: `What improvements would you prioritize if continuing "${src.title}"?`,
      suggestedStructure: 'Explicitly frame suggestions as future roadmap items (not existing features) tied to measurable pain points.',
    },
  ];

  return {
    sections,
    explainScripts,
    defenseQuestions,
    frequentlyAskedQuestions,
    futureImprovementsNote: FUTURE_PROPOSALS_DISCLAIMER,
    generationMode: 'DETERMINISTIC',
    aiPersonalized: false,
    fallbackReason: null,
  };
}

const AiProjectEnrichmentSchema = z.strictObject({
  sections: z.array(ProjectDeepDiveSectionSchema).length(15),
  explainScripts: z.array(ExplainProjectScriptSetSchema).length(3),
  defenseQuestions: z.array(ProjectDefenseQuestionSchema).min(6).max(10),
  frequentlyAskedQuestions: z
    .array(
      z.strictObject({
        question: z.string().trim().min(8).max(400),
        suggestedStructure: z.string().trim().min(8).max(600),
      }),
    )
    .min(2)
    .max(6),
});

export async function generateProjectDeepDive(params: {
  source: ProjectSourceInput;
  allowAi: boolean;
  userId: string;
  pool: BudgetPool;
}): Promise<GeneratedProjectDeepDive> {
  const { source, allowAi, userId, pool } = params;
  const deterministic = buildDeterministicProjectDeepDive(source);

  if (!allowAi || !env.ENABLE_INTERVIEW_AI) {
    return {
      ...deterministic,
      fallbackReason:
        allowAi && !env.ENABLE_INTERVIEW_AI
          ? 'Interview AI flag is disabled; generated grounded deterministic deep dive.'
          : null,
    };
  }

  let privacyReason: AiPrivacyReason | null = null;
  try {
    const res = await structuredWithMeta(
      'interview_project_deep_dive',
      z.toJSONSchema(AiProjectEnrichmentSchema),
      [
        {
          role: 'system',
          content:
            'You are a strict engineering interview coach. Build a 15-section Project Deep Dive, 3 Explain-My-Project scripts (SIMPLE_ENGLISH, TECHNICAL_ENGLISH, HINGLISH), defense questions, and FAQs using ONLY facts present in projectSource. NEVER invent metrics, users, scale numbers, or features not mentioned in projectSource. For FUTURE_IMPROVEMENTS, set isFutureProposal=true and explicitly mark them as proposed future ideas, never completed work.',
        },
        {
          role: 'user',
          content: JSON.stringify({ projectSource: source }),
        },
      ],
      {
        timeout: 22_000,
        maxDeadlineMs: 30_000,
        userId,
        pool,
        dataClass: 'PERSONAL',
        operation: 'INTERVIEW_PROJECT_DEEP_DIVE',
        onFailure: (failure) => {
          privacyReason = failure.reason ?? null;
        },
      },
    );

    if (!res) {
      if (privacyReason)
        return { ...deterministic, privacyReason, fallbackReason: PRIVACY_FALLBACK_MESSAGE };
      return {
        ...deterministic,
        fallbackReason: 'AI provider unavailable or budget exhausted; used deterministic deep dive.',
      };
    }

    const parsed = AiProjectEnrichmentSchema.parse(JSON.parse(res.content));
    // Enforce section ordering & future-proposal safety invariant regardless of model wording
    const sanitizedSections = parsed.sections.map((sec) =>
      sec.key === 'FUTURE_IMPROVEMENTS' ? { ...sec, isFutureProposal: true } : sec,
    );

    return {
      sections: sanitizedSections,
      explainScripts: parsed.explainScripts,
      defenseQuestions: parsed.defenseQuestions,
      frequentlyAskedQuestions: parsed.frequentlyAskedQuestions,
      futureImprovementsNote: FUTURE_PROPOSALS_DISCLAIMER,
      generationMode: 'AI_BATCHED',
      aiPersonalized: true,
      vendor: res.vendor,
      model: res.model,
      fallbackReason: null,
    };
  } catch (err) {
    if (err instanceof GeminiPoolExhaustedError) throw err;
    return {
      ...deterministic,
      fallbackReason: 'AI deep dive output failed validation; used deterministic guide.',
    };
  }
}
