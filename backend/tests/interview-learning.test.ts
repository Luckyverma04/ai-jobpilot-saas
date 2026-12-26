import { randomInt, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { Express } from "express";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { readiness } from "../src/modules/interview/progress.js";
import { reserveProviderBudget } from "../src/modules/ai/budget.js";
import { retryWrite, exclusive } from "../src/modules/interview/controls.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;

vi.mock("../src/config/prisma.js", () => ({ getPrismaClient: () => db }));
vi.mock("../src/modules/auth/mail.js", () => ({
  deliver: vi.fn(async () => {}),
}));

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
const signup = (email: string) =>
  api
    .post("/api/v1/auth/signup")
    .send({ email, fullName: "Interview User", password, acceptedTerms: true, termsVersion: '2026-12-v1' })
    .expect(201);

beforeEach(() => {
  env.ENABLE_INTERVIEW_PREP = false;
});

it("plans from owned profiles, enforces dates and versions and sends at most one due notification", async () => {
  const a = (await signup("roadmap-a@example.org")).body.data;
  const b = (await signup("roadmap-b@example.org")).body.data;
  const base = "/api/v1/interview/roadmap";
  const auth = (u = a) => ({ Authorization: "Bearer " + u.accessToken });
  await api.get(base).expect(401);
  await api.get(base).set(auth()).expect(403);
  await db.user.updateMany({
    where: { id: { in: [a.user.id, b.user.id] } },
    data: { emailVerified: true },
  });
  await api.get(base).set(auth()).expect(403);
  env.ENABLE_INTERVIEW_PREP = true;
  await db.userSkill.createMany({
    data: [
      { userId: a.user.id, name: "PostgreSQL" },
      { userId: b.user.id, name: "Redis" },
    ],
  });
  const profile = (
    await api
      .post("/api/v1/interview/profile")
      .set(auth())
      .send({ targetRole: "Backend developer" })
      .expect(201)
  ).body.data;
  const body = {
    profileId: profile.id,
    days: 7,
    minutes: 40,
    reminders: true,
    timezone: "UTC",
    version: 0,
  };
  await api.post(base).set(auth(b)).send(body).expect(404);
  await api
    .post(base)
    .set(auth())
    .send({ ...body, jobId: randomUUID() })
    .expect(404);
  await api
    .post(base)
    .set(auth())
    .send({ ...body, days: 4 })
    .expect(400);
  await api
    .post(base)
    .set(auth())
    .send({ ...body, timezone: "Not/Real" })
    .expect(400);
  await api
    .post(base)
    .set(auth())
    .send({ ...body, days: undefined, targetDate: "2000-01-01" })
    .expect(400);
  const created = (await api.post(base).set(auth()).send(body).expect(200)).body
    .data;
  expect(created.tasks).toHaveLength(7);
  expect(created.tasks[0].topic).toBe("PostgreSQL");
  expect(JSON.stringify(created.tasks)).not.toContain("Redis");
  expect(created.tasks[0].minutes).toBe(40);
  expect(
    (await api.get(base).set(auth(b)).expect(200)).body.data.plan,
  ).toBeNull();
  await api.post(base).set(auth()).send(body).expect(409);
  const sent = await Promise.all(
    [1, 2].map(() =>
      api
        .post(base + "/remind")
        .set(auth())
        .send({})
        .expect(200),
    ),
  );
  expect(sent.filter((r) => r.body.data.sent)).toHaveLength(1);
  const edit = { taskId: created.tasks[0].id, version: 1, done: true };
  await api.patch(base).set(auth(b)).send(edit).expect(409);
  const updated = (await api.patch(base).set(auth()).send(edit).expect(200))
    .body.data;
  expect(updated.tasks[0].done).toBe(true);
  await api.patch(base).set(auth()).send(edit).expect(409);
  await api
    .patch(base)
    .set(auth())
    .send({ ...edit, version: 2, done: false })
    .expect(200);
  await api
    .patch(base)
    .set(auth())
    .send({ taskId: edit.taskId, date: created.targetDate, version: 3 })
    .expect(400);
  await api
    .patch(base)
    .set(auth())
    .send({ taskId: edit.taskId, date: created.tasks[2].date, version: 3 })
    .expect(200);
  await api
    .patch(base)
    .set(auth())
    .send({ version: 4, reminders: false })
    .expect(200);
  const next = await api
    .post(base)
    .set(auth())
    .send({
      ...body,
      version: 5,
      days: undefined,
      targetDate: created.targetDate,
    })
    .expect(200);
  expect(next.body.data.tasks).toHaveLength(7);
});
it("gates practice, rejects executable assumptions and isolates saved attempts and replay keys", async () => {
  const a = (await signup("practice-a@example.org")).body.data;
  const b = (await signup("practice-b@example.org")).body.data;
  await db.user.updateMany({
    where: { id: { in: [a.user.id, b.user.id] } },
    data: { emailVerified: true },
  });
  const auth = (u = a) => ({ Authorization: "Bearer " + u.accessToken });
  const base = "/api/v1/interview/practice/";
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_CODING = false;
  await api
    .get(base + "sql")
    .set(auth())
    .expect(403);
  env.ENABLE_INTERVIEW_CODING = true;
  try {
    await api
      .get(base + "no-such-topic")
      .set(auth())
      .expect(404);
    for (const exerciseId of ["sql", "links"]) {
      const path = base + exerciseId;
      const payload = {
        requestId: randomUUID(),
        answer: 'throw new Error("never run"); // index and cache',
        exerciseId,
      };
      await api
        .post(path)
        .set(auth())
        .send({ ...payload, userId: b.user.id })
        .expect(400);
      await api
        .post(path)
        .set(auth())
        .send({ ...payload, answer: " ".repeat(5) })
        .expect(400);
      const first = (await api.post(path).set(auth()).send(payload).expect(200))
        .body.data;
      expect(first.review.dimensions.length).toBe(
        exerciseId === "links" ? 10 : 3,
      );
      await api.post(path).set(auth()).send(payload).expect(200);
      await api
        .post(path)
        .set(auth())
        .send({ ...payload, answer: "different" })
        .expect(409);
      expect(
        (await api.get(path).set(auth()).expect(200)).body.data,
      ).toHaveLength(1);
      expect(
        (await api.get(path).set(auth(b)).expect(200)).body.data,
      ).toHaveLength(0);
    }
  } finally {
    env.ENABLE_INTERVIEW_CODING = false;
  }
});

it("requires distinct evidence and weights engineer topics without counting retries", () => {
  const item = {
    id: "a",
    score: 90,
    topic: "Trees",
    dimension: "CODING",
    role: "Engineer",
    job: null,
    date: "2026-01-01",
    limited: true,
  };
  expect(readiness([]).score).toBeNull();
  expect(readiness([item, item, item]).score).toBeNull();
  expect(
    readiness([
      item,
      { ...item, id: "b" },
      { ...item, id: "c", dimension: "PROJECT", score: 30 },
    ]).score,
  ).toBe(70);
});
it("bounds transaction retries and skips permanent failures", async () => {
  const f = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error(), { code: "P2034" }));
  await expect(retryWrite(f)).rejects.toThrow();
  expect(f).toHaveBeenCalledTimes(3);
});
it("enforces free usage after deletion, limits admin access, and isolates history", async () => {
  env.ENABLE_INTERVIEW_PREP = true;
  const a = (await signup("control@example.org")).body.data,
    b = (await signup("viewer@example.org")).body.data;
  await db.user.updateMany({
    where: { id: { in: [a.user.id, b.user.id] } },
    data: { emailVerified: true },
  });
  const auth = (u = a) => ({ Authorization: "Bearer " + u.accessToken });
  const base = "/api/v1/interview/";
  await api
    .get(base + "admin")
    .set(auth(b))
    .expect(403);
  await api.get(base + "analytics").expect(401);
  const original = env.ADMIN_EMAILS;
  env.ADMIN_EMAILS = ["control@example.org"];
  try {
    const req = {
      user: { id: a.user.id },
      path: "/test-evaluation",
      body: { idempotencyKey: "retry-test", answer: "private example" },
    } as unknown as import("express").Request;
    await expect(
      exclusive(async () => {
        throw new Error("synthetic failure");
      })(req),
    ).rejects.toThrow();
    const dead = await db.interviewFailure.findMany({
      where: { userId: a.user.id },
    });
    expect(dead).toHaveLength(1);
    expect(JSON.stringify(dead)).not.toContain("private example");
    await exclusive(async () => true)(req);
    expect(
      await db.interviewFailure.count({ where: { userId: a.user.id } }),
    ).toBe(0);
    const config = (
      await api
        .get(base + "admin")
        .set(auth())
        .expect(200)
    ).body.data;
    expect(config.policy.FREE.questions).toBe(10);
    await api
      .patch(base + "admin")
      .set(auth())
      .send({ ...config.policy, prompts: "Explain an index." })
      .expect(200);
    expect(
      (
        await api
          .get(base + "prompts")
          .set(auth(b))
          .expect(200)
      ).body.data,
    ).toEqual(["Explain an index."]);
    const session = (
      await api
        .post(base + "sessions")
        .set(auth())
        .send({ targetRole: "Engineer", questionCount: 2, useAi: false })
        .expect(201)
    ).body.data.session;
    const snapshot = (
      await api
        .get(base + "analytics")
        .set(auth())
        .expect(200)
    ).body.data;
    expect(snapshot.history[0].id).toBe(session.id);
    expect(snapshot.readiness.score).toBeNull();
    expect(
      (
        await api
          .get(base + "analytics")
          .set(auth(b))
          .expect(200)
      ).body.data.history,
    ).toHaveLength(0);
    await api
      .delete(base + "sessions/" + session.id)
      .set(auth())
      .expect(200);
    await api
      .post(base + "sessions")
      .set(auth())
      .send({ targetRole: "Engineer", questionCount: 2, useAi: false })
      .expect(429);
    await api
      .patch(base + "admin")
      .set(auth(b))
      .send(config.policy)
      .expect(403);
    await api
      .patch(base + "admin")
      .set(auth())
      .send({ ...config.policy, enabled: false })
      .expect(200);
    await api
      .get(base + "analytics")
      .set(auth(b))
      .expect(403);
    await api
      .patch(base + "admin")
      .set(auth())
      .send(config.policy)
      .expect(200);
  } finally {
    env.ADMIN_EMAILS = original;
  }
}, 30000);

it("shares provider capacity across simultaneous free and premium reservations", async () => {
  const attempts = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      reserveProviderBudget({
        vendor: "gemini",
        pool: i % 2 ? "FREE" : "PREMIUM",
        dailyBudget: 2,
        poolBudget: null,
        monthlySpendLimitUsd: 0,
      }),
    ),
  );
  expect(attempts.filter((a) => a.allowed)).toHaveLength(2);
});

it("rate-limits POST /interview/roadmap/remind per user instead of across shared IPs", async () => {
  env.ENABLE_INTERVIEW_PREP = true;
  const a = (await signup("remind-a@example.org")).body.data;
  const b = (await signup("remind-b@example.org")).body.data;
  await db.user.updateMany({
    where: { id: { in: [a.user.id, b.user.id] } },
    data: { emailVerified: true },
  });

  for (let i = 0; i < 30; i += 1) {
    await api
      .post("/api/v1/interview/roadmap/remind")
      .set("Authorization", "Bearer " + a.accessToken)
      .send({})
      .expect(200);
  }

  await api
    .post("/api/v1/interview/roadmap/remind")
    .set("Authorization", "Bearer " + b.accessToken)
    .send({})
    .expect(200);

  await api
    .post("/api/v1/interview/roadmap/remind")
    .set("Authorization", "Bearer " + a.accessToken)
    .send({})
    .expect(429);
}, 30000);

/** The production frontend build in front of the real API, as one origin. */
async function builtApp(before?: (app: Express) => void) {
  const { default: express } = await import("express");
  const { resolve } = await import("node:path");
  const app = express(),
    dist = resolve("../frontend/dist");
  before?.(app);
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_, res) =>
    res.sendFile(resolve(dist, "index.html")),
  );
  app.use(createApp());
  return app;
}

it.runIf(process.env.INTERVIEW_BROWSER === "1")(
  "Playwright sign-in goes to setup until it is finished, then to the dashboard",
  async () => {
    const { chromium } = await import("playwright");
    const { existsSync } = await import("node:fs");
    const { once } = await import("node:events");
    const email = "setup@example.org";
    const account = (await signup(email)).body.data;
    await db.user.update({
      where: { id: account.user.id },
      data: { emailVerified: true },
    });
    const app = await builtApp();
    const browser = await chromium.launch({
      chromiumSandbox: true,
      ...(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }),
    });
    const allowed = env.corsOrigins.length;
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const origin =
        "http://127.0.0.1:" + (server.address() as { port: number }).port;
      env.corsOrigins.push(origin);
      const signIn = async (destination: string) => {
        // A new context has no cookies, so this is a real sign-in every time.
        const context = await browser.newContext({ reducedMotion: "reduce" });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        await page.route("**/*", (route) =>
          route
            .request()
            .url()
            .startsWith(origin + "/")
            ? route.continue()
            : route.abort(),
        );
        await page.goto(origin + "/login");
        await page.locator('input[name="email"]').fill(email);
        await page.locator('input[name="password"]').fill(password);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.waitForURL("**/" + destination);
        await context.close();
      };
      await signIn("welcome");
      await api
        .post("/api/v1/onboarding/complete")
        .set("Authorization", "Bearer " + account.accessToken)
        .expect(200);
      await signIn("dashboard");
    } finally {
      env.corsOrigins.length = allowed;
      try {
        await browser.close();
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }
  },
  60000,
);

it.runIf(process.env.INTERVIEW_BROWSER === "1")(
  "Playwright production build, verified API and persisted practice on desktop and mobile",
  async () => {
    const { chromium } = await import("playwright");
    const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { once } = await import("node:events");
    const { buildSuccessResponse } =
      await import("../src/utils/apiResponse.js");
    env.ENABLE_INTERVIEW_PREP = true;
    env.ENABLE_INTERVIEW_CODING = true;
    const account = (await signup("browser@example.org")).body.data;
    await db.user.update({
      where: { id: account.user.id },
      data: { emailVerified: true },
    });
    account.user.emailVerified = true;
    await api
      .post("/api/v1/interview/questions/generate")
      .set("Authorization", "Bearer " + account.accessToken)
      .send({ count: 2, useAi: false })
      .expect(201);
    // Setup is finished, so signing in again later lands on the dashboard.
    await api
      .post("/api/v1/onboarding/complete")
      .set("Authorization", "Bearer " + account.accessToken)
      .expect(200);
    // Only bootstrap refresh is stubbed. Protected requests use a real signed access token.
    const app = await builtApp((stub) =>
      stub.post("/api/v1/auth/refresh", (_, res) => {
        res.json(buildSuccessResponse(account, "local"));
      }),
    );
    const browser = await chromium.launch({
      chromiumSandbox: true,
      ...(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }),
    });
    const allowed = env.corsOrigins.length;
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const origin =
        "http://127.0.0.1:" + (server.address() as { port: number }).port;
      env.corsOrigins.push(origin);
      const page = await browser.newPage({ reducedMotion: "reduce" });
      await page.route("**/*", (route) =>
        route
          .request()
          .url()
          .startsWith(origin + "/")
          ? route.continue()
          : route.abort(),
      );
      const errors: string[] = [];
      page.on("response", (r) => {
        if (r.status() >= 400)
          console.log(new URL(r.url()).pathname, r.status());
      });
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(8000);
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await page.goto(origin + "/interview/analytics");
      await page
        .getByText("Complete more practice sessions to calculate readiness.")
        .first()
        .waitFor();
      await page
        .getByRole("button", { name: "Open Interview Prep menu" })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: /^Coding\b/ })
        .first()
        .press("Enter");
      await page
        .getByLabel("Solution and complexity")
        .fill("Use a hash map with O(n) time and O(n) space.");
      await page.getByRole("button", { name: "Review and save" }).click();
      await page.getByRole("button", { name: "Retry this answer" }).waitFor();
      await page.reload();
      await page.getByRole("button", { name: "Retry this answer" }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("button", { name: "Open Interview Prep menu" })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: /^History\b/ })
        .first()
        .press("Enter");
      await page.getByRole("heading", { name: "Practice history" }).waitFor();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page
        .getByRole("button", { name: "Open Interview Prep menu" })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: /^Analytics\b/ })
        .first()
        .press("Enter");
      await page.getByText("Practice readiness", { exact: true }).waitFor();
      await page
        .getByRole("link", { name: "Download anonymous summary" })
        .waitFor();
      expect(errors).toEqual([]);
      await page.getByRole("link", { name: "Questions", exact: true }).click();
      await page
        .getByRole("button", { name: "Practice an answer" })
        .first()
        .click();
      const form = page.getByRole("dialog", { name: "Practice an answer" });
      await form
        .locator("textarea")
        .fill("I used a hash map and explained the time and space tradeoffs.");
      await form.getByRole("button", { name: "Review my answer" }).click();
      await form.getByText(/Limited rubric feedback/).waitFor();
      expect(errors).toEqual([]);
      const files = (await page.coverage.stopJSCoverage()).filter((x) =>
        x.url.startsWith(origin + "/assets/"),
      );
      const functions = files.flatMap((x) => x.functions);
      const coverage = {
        scripts: files.length,
        functions: functions.length,
        called: functions.filter((f) => f.ranges[0]?.count).length,
      };
      expect(coverage.called).toBeGreaterThan(0);
      mkdirSync("../test-results/interview", { recursive: true });
      writeFileSync(
        "../test-results/interview/browser-coverage.json",
        JSON.stringify(coverage),
      );
      const { checkDrawers } = await import("./workspaceDrawers.js");
      const previous = env.ADMIN_EMAILS;
      try {
        env.ADMIN_EMAILS = [account.user.email];
        account.user.isAdmin = true;
        await checkDrawers(page, origin, db, account.user.id,account.user.email,password);
        expect(errors).toEqual([]);
      } finally {
        env.ADMIN_EMAILS = previous;
      }
    } finally {
      env.corsOrigins.length = allowed;
      try {
        await browser.close();
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }
  },
  150000,
);
