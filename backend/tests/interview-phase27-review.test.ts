import { randomInt } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { clearAiProviderCooldownsForTests } from "../src/modules/ai/provider.js";
import { evaluateQuestionBankAnswer } from "../src/modules/interview/evaluation.repository.js";

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock("../src/config/prisma.js", () => ({ getPrismaClient: () => db }));
vi.mock("../src/modules/auth/mail.js", () => ({
  deliver: vi.fn(async () => {}),
}));
const failLoad = { on: false };
vi.mock("../src/modules/interview/coaching.js", async (orig) => {
  const real =
    await orig<typeof import("../src/modules/interview/coaching.js")>();
  return {
    ...real,
    loadUserProjectConnections: async (
      ...args: Parameters<typeof real.loadUserProjectConnections>
    ) => {
      if (failLoad.on) throw new Error("context loader failed");
      return real.loadUserProjectConnections(...args);
    },
  };
});

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync("prisma/migrations")
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await pg.exec(
      readFileSync("prisma/migrations/" + name + "/migration.sql", "utf8"),
    );
  }
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      "postgresql://postgres@127.0.0.1:" +
      port +
      "/postgres?sslmode=disable&connection_limit=1",
  });
}, 60000);

afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

const api = request(createApp());
const password = "test-only-password";

async function verifiedUser(email: string, credits = 3) {
  const res = await api
    .post("/api/v1/auth/signup")
    .send({ email, fullName: "Phase27 Candidate", password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);
  const id = res.body.data.user.id as string;
  const token = `Bearer ${res.body.data.accessToken as string}`;
  await db.user.update({ where: { id }, data: { emailVerified: true } });
  await api
    .get("/api/v1/billing/usage-meter")
    .set("Authorization", token)
    .expect(200);
  await db.usageCredit.update({
    where: { userId: id },
    data: { aiCreditsRemaining: credits, bonusRemaining: 0 },
  });
  return { id, token };
}

let prevEnv: {
  prep: boolean;
  ai: boolean;
  rag: boolean;
  gemini: string;
  priority: string[];
  evalCap: number;
  batchCap: number;
};

beforeEach(() => {
  prevEnv = {
    prep: env.ENABLE_INTERVIEW_PREP,
    ai: env.ENABLE_INTERVIEW_AI,
    rag: env.ENABLE_INTERVIEW_RAG,
    gemini: env.GEMINI_API_KEY,
    priority: [...env.AI_PROVIDER_PRIORITY],
    evalCap: env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY,
    batchCap: env.INTERVIEW_FREE_AI_BATCHES_PER_DAY,
  };
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_AI = true;
  env.ENABLE_INTERVIEW_RAG = true;
  env.GEMINI_API_KEY = "AIzaSyTestKeyForMockingOnly123456";
  env.AI_PROVIDER_PRIORITY = ["gemini"];
  env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = 10;
  env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = 10;
  clearAiProviderCooldownsForTests();
});

afterAll(() => {
  if (prevEnv) {
    env.ENABLE_INTERVIEW_PREP = prevEnv.prep;
    env.ENABLE_INTERVIEW_AI = prevEnv.ai;
    env.ENABLE_INTERVIEW_RAG = prevEnv.rag;
    env.GEMINI_API_KEY = prevEnv.gemini;
    env.AI_PROVIDER_PRIORITY = prevEnv.priority;
    env.INTERVIEW_FREE_AI_EVALUATIONS_PER_DAY = prevEnv.evalCap;
    env.INTERVIEW_FREE_AI_BATCHES_PER_DAY = prevEnv.batchCap;
  }
  clearAiProviderCooldownsForTests();
  vi.unstubAllGlobals();
});

describe("Phase 27 review — evaluation context failure", () => {
  it("does not leave credits or daily quota reserved when a context loader throws", async () => {
    const u = await verifiedUser("p27-loader-fail@example.org", 1);
    const questionId = (
      await api
        .post("/api/v1/interview/questions/generate")
        .set("Authorization", u.token)
        .send({
          category: "TECHNICAL",
          count: 2,
          difficulty: "INTERMEDIATE",
          useAi: false,
        })
        .expect(201)
    ).body.data.questions[0].id as string;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    failLoad.on = true;
    try {
      await expect(
        evaluateQuestionBankAnswer(u.id, questionId, {
          answer:
            "Redis keeps hot keys in memory with TTL expiry and a database fallback.",
          useAi: true,
          idempotencyKey: "loader-fail-eval",
        }),
      ).rejects.toThrow("context loader failed");
    } finally {
      failLoad.on = false;
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(
      (await db.usageCredit.findUniqueOrThrow({ where: { userId: u.id } }))
        .aiCreditsRemaining,
    ).toBe(1);
    expect(
      await db.aiOperationLedger.count({
        where: { userId: u.id, status: "RESERVED" },
      }),
    ).toBe(0);
    const quota = await db.aiProviderUsage.findMany({
      where: { vendor: { contains: u.id } },
      select: { reservedCount: true },
    });
    expect(quota.reduce((n, r) => n + r.reservedCount, 0)).toBe(0);
  });
});
