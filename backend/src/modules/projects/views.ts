import type {
  ProjectFactDto,
  ProjectQuestionDto,
  ProjectSectionDto,
  ProjectViewsDto,
} from '@jobpilot/shared';
import type { AnalysisResult } from './analyze.js';

const implemented = (facts: ProjectFactDto[], ...categories: ProjectFactDto['category'][]) =>
  facts.filter((f) => f.status === 'IMPLEMENTED' && categories.includes(f.category));
const names = (facts: ProjectFactDto[], max = 6) => {
  const labels = [...new Set(facts.map((f) => f.label))];
  return labels.slice(0, max).join(', ') + (labels.length > max ? ` and ${labels.length - max} more` : '');
};
const ids = (facts: ProjectFactDto[]) => facts.map((f) => f.id).slice(0, 60);
const where = (f: ProjectFactDto) =>
  f.evidence[0] ? `${f.evidence[0].path}:${f.evidence[0].startLine}` : 'n/a';

function section(title: string, facts: ProjectFactDto[], empty: string): ProjectSectionDto {
  return {
    title,
    summary: facts.length ? `${names(facts)}. Evidence: ${facts.slice(0, 3).map(where).join(', ')}.` : empty,
    factIds: ids(facts),
  };
}

export function buildViews(analysis: AnalysisResult): ProjectViewsDto {
  const { facts, dataModel, frameworkIds, dataLibraryIds } = analysis;
  const frameworks = facts.filter((f) => frameworkIds.includes(f.id));
  const dataLibraries = facts.filter((f) => dataLibraryIds.includes(f.id));
  const routes = implemented(facts, 'route');
  const modelFacts = implemented(facts, 'model');
  const auth = implemented(facts, 'auth');
  const cacheQueue = implemented(facts, 'cache', 'queue');
  const docker = implemented(facts, 'docker');
  const deploy = implemented(facts, 'deploy', 'ci');
  const tests = implemented(facts, 'testing');

  const parts = [
    frameworks.length || dataLibraries.length ? `Built with ${names([...frameworks, ...dataLibraries])}.` : 'No web framework or data library was detected.',
    routes.length ? `It defines ${routes.length} HTTP route${routes.length === 1 ? '' : 's'}.` : '',
    modelFacts.length ? `It declares ${modelFacts.length} data model${modelFacts.length === 1 ? '' : 's'}.` : '',
    auth.length ? `Authentication uses ${names(auth)}.` : '',
    cacheQueue.length ? `Caching and queues: ${names(cacheQueue)}.` : '',
    docker.length ? 'Docker configuration is present.' : '',
    deploy.length ? `Delivery configuration: ${names(deploy)}.` : '',
    tests.length ? `Tests: ${names(tests)}.` : '',
  ].filter(Boolean);
  const overviewFacts = [...frameworks, ...dataLibraries, ...routes.slice(0, 5), ...modelFacts.slice(0, 5), ...auth, ...cacheQueue, ...docker, ...deploy, ...tests];

  const middleware = implemented(facts, 'middleware');
  const lifecycle = [
    { title: 'Entry point', detail: `Requests enter through ${names(frameworks.slice(0, 3))}.`, facts: frameworks.slice(0, 3) },
    { title: 'Middleware', detail: `Middleware registered: ${names(middleware)}.`, facts: middleware },
    { title: 'Authentication', detail: `Authentication building blocks: ${names(auth)}.`, facts: auth },
    { title: 'Routes', detail: `${routes.length} route(s), for example ${names(routes, 3)}.`, facts: routes.slice(0, 5) },
    { title: 'Data layer', detail: `Models: ${names(modelFacts)}.`, facts: modelFacts.slice(0, 8) },
    { title: 'Caching and queues', detail: `Supporting services: ${names(cacheQueue)}.`, facts: cacheQueue },
  ]
    .filter((s) => s.facts.length)
    .map((s, i) => ({ step: i + 1, title: s.title, detail: s.detail.slice(0, 400), factIds: ids(s.facts) }));

  return {
    overview: { title: 'Overview', summary: parts.join(' ').slice(0, 1500), factIds: ids(overviewFacts) },
    requestLifecycle: lifecycle,
    dataModel,
    auth: section('Authentication', auth, 'No authentication code was detected.'),
    cachingAndQueues: section('Caching and queues', cacheQueue, 'No caching or queue usage was detected.'),
    docker: section('Docker', docker, 'No Dockerfile or compose file was found.'),
    deployment: section('Deployment and CI', deploy, 'No deployment configuration or CI workflow was found.'),
    risks: facts
      .filter((f) => f.status === 'SUGGESTED')
      .map((f) => ({ title: f.label, detail: f.reason ?? f.detail, factId: f.id })),
  };
}

const outline = (f: ProjectFactDto, extra: string[] = []) =>
  [f.detail, ...extra, ...f.evidence.slice(0, 2).map((e) => `Evidence: ${e.path}:${e.startLine}-${e.endLine}`)]
    .map((line) => line.slice(0, 400))
    .slice(0, 8);

export function buildQuestions(analysis: AnalysisResult): ProjectQuestionDto[] {
  const { facts, frameworkIds, dataLibraryIds } = analysis;
  const impl = (c: ProjectFactDto['category']) => facts.filter((f) => f.status === 'IMPLEMENTED' && f.category === c);
  const out: ProjectQuestionDto[] = [];
  const seen = new Set<string>();
  const push = (q: Omit<ProjectQuestionDto, 'kind'> & { kind?: ProjectQuestionDto['kind'] }, cap: number) => {
    if (out.length >= cap || seen.has(q.question)) return;
    seen.add(q.question);
    out.push({ kind: 'IMPLEMENTED', ...q });
  };
  const authFacts = impl('auth');
  const modelFacts = impl('model');
  const middleware = impl('middleware');

  for (const f of impl('queue').filter((q) => /^queue:[a-z]+:.+/.test(q.id) && q.id !== 'queue:retries')) {
    const lib = f.label.split(' ')[0]!;
    const queueName = /"([^"]+)"/.exec(f.label)?.[1] ?? f.label;
    push({ id: 'q:' + f.id, question: `Why did you use ${lib} for the "${queueName}" queue, and how do you handle retries and failures?`, difficulty: 'HARD', category: 'queue', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  }
  for (const f of impl('cache').filter((c) => c.id === 'cache:redis'))
    push({ id: 'q:' + f.id, question: 'What do you cache in Redis, and how do you handle expiry and invalidation?', difficulty: 'MEDIUM', category: 'cache', evidenceRefs: [f.id, ...impl('cache').filter((c) => c.id === 'cache:ttl').map((c) => c.id)], answerOutline: outline(f, impl('cache').filter((c) => c.id === 'cache:ttl').map((c) => c.detail)) }, 20);
  for (const f of authFacts.slice(0, 3))
    push({ id: 'q:' + f.id, question: `How does ${f.label} work in this project, and how do you protect routes and store credentials?`, difficulty: 'MEDIUM', category: 'auth', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('relation').slice(0, 3)) {
    const [from, to] = f.label.split(' → ');
    push({ id: 'q:' + f.id, question: `How do ${from} and ${to} relate, and how do you query across them?`, difficulty: 'HARD', category: 'relation', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  }
  for (const f of modelFacts.slice(0, 3))
    push({ id: 'q:' + f.id, question: `How did you design ${f.label}, and why those fields?`, difficulty: 'MEDIUM', category: 'model', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('route').slice(0, 2)) {
    const refs = [f.id, ...middleware.slice(0, 2).map((m) => m.id), ...modelFacts.slice(0, 1).map((m) => m.id)];
    push({ id: 'q:lifecycle:' + f.id, question: `Walk me through the request lifecycle of ${f.label}.`, difficulty: 'MEDIUM', category: 'route', evidenceRefs: refs, answerOutline: outline(f, [...(middleware.length ? [`Middleware registered in the repo: ${middleware.slice(0, 3).map((m) => m.label).join(', ')}.`] : []), ...(modelFacts.length ? [`Data layer: ${modelFacts[0]!.label}.`] : [])]) }, 20);
  }
  for (const f of middleware.slice(0, 2))
    push({ id: 'q:' + f.id, question: `What does ${f.label} do in your middleware stack, and why does its order matter?`, difficulty: 'MEDIUM', category: 'middleware', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('docker').slice(0, 2))
    push({ id: 'q:' + f.id, question: f.id.startsWith('docker:service:') ? `Why does your compose file define ${f.label.replace('Compose service ', 'the ')}, and how do the services connect?` : `Walk me through ${f.label}: base image, exposed port and start command.`, difficulty: 'MEDIUM', category: 'docker', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('ci').slice(0, 1))
    push({ id: 'q:' + f.id, question: `What does your CI pipeline (${f.label}) run, and what would you add?`, difficulty: 'MEDIUM', category: 'ci', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('deploy').slice(0, 1))
    push({ id: 'q:' + f.id, question: `How is this project deployed (${f.label}), and how do you manage configuration between environments?`, difficulty: 'EASY', category: 'deploy', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('testing').slice(0, 1))
    push({ id: 'q:' + f.id, question: 'How do you test this project, and what is not covered?', difficulty: 'EASY', category: 'testing', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of facts.filter((x) => [...frameworkIds, ...dataLibraryIds].includes(x.id) && x.status === 'IMPLEMENTED').slice(0, 3))
    push({ id: 'q:' + f.id, question: `Why did you choose ${f.label}, and what trade-offs did you consider?`, difficulty: 'EASY', category: 'stack', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);
  for (const f of impl('config').filter((c) => c.id !== 'config:npm-scripts').slice(0, 1))
    push({ id: 'q:' + f.id, question: 'How do you manage configuration and secrets, and which environment variables does the app need?', difficulty: 'EASY', category: 'config', evidenceRefs: [f.id], answerOutline: outline(f) }, 20);

  for (const f of facts.filter((x) => x.status === 'SUGGESTED').slice(0, 5)) {
    const related = facts.filter((x) => x.status === 'IMPLEMENTED' && x.category === f.category).slice(0, 1);
    push({ id: 'q:' + f.id, question: `How would you add ${f.label}? (Suggestion: not implemented in this repository)`, difficulty: 'HARD', category: f.category, kind: 'SUGGESTION', evidenceRefs: [f.id, ...related.map((r) => r.id)], answerOutline: [`Why: ${f.reason}`, f.detail, ...related.map((r) => `Related existing code: ${r.label} at ${where(r)}`)].map((l) => l.slice(0, 400)) }, 25);
  }
  return out.slice(0, 25);
}
