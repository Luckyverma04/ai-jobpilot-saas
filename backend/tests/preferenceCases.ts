import { expect, it } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { JobPreferenceSchema } from '@jobpilot/shared';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';

export function preferenceTests(database: () => PrismaClient) {
  const api = request(createApp());
  const path = '/api/v1/job-preferences';
  const signup = async (email: string) => {
    const response = await api
      .post('/api/v1/auth/signup')
      .send({ email, fullName: 'Test User', password: 'test-only-password', acceptedTerms: true, termsVersion: '2026-12-v1' })
      .expect(201);
    return {
      userId: response.body.data.user.id as string,
      token: 'Bearer ' + response.body.data.accessToken,
    };
  };
  it('protects every preferences route', async () => {
    await api.get(path).expect(401);
    await api.put(path).send({}).expect(401);
    await api
      .patch(path + '/automation-state')
      .send({ automationState: 'ACTIVE' })
      .expect(401);
  });
  it('initializes once, validates merged settings, isolates resumes, and cleans up preferences', async () => {
    const db = database();
    const a = await signup('pref-a@example.org');
    const b = await signup('pref-b@example.org');
    await db.user.updateMany({where:{id:{in:[a.userId,b.userId]}},data:{emailVerified:true}});
    const where = { userId: a.userId };
    const read = async (token: string) =>
      JobPreferenceSchema.parse(
        (await api.get(path).set('Authorization', token).expect(200)).body.data,
      );
    await api
      .put('/api/v1/profile')
      .set('Authorization', a.token)
      .send({ preferredJobTitles: ['Developer'], workMode: 'REMOTE' })
      .expect(200);
    expect(await read(a.token)).toMatchObject({
      jobTitles: ['Developer'],
      remotePreference: 'REMOTE',
      minMatchScore: 70,
      submissionMode: 'SEARCH_ONLY',
      automationState: 'STOPPED',
      searchSchedule: 'MANUAL',
    });
    expect(await db.subscription.findUnique({ where })).toMatchObject({ planCode: 'FREE' });
    expect(await db.usageCredit.findUnique({ where })).toMatchObject({ aiCreditsRemaining: 3 });
    await db.usageCredit.update({ where, data: { aiCreditsRemaining: 17 } });
    const resume = await db.resume.create({ data: { ...where, title: 'A private resume' } });
    const patch = {
      jobTitles: ['Engineer'],
      employmentTypes: ['FREELANCE'],
      salaryMin: 50,
      salaryMax: 80,
      defaultResumeId: resume.id,
    };
    await api.put(path).set('Authorization', a.token).send(patch).expect(200);
    expect(await read(a.token)).toMatchObject(patch);
    expect((await db.usageCredit.findUniqueOrThrow({ where })).aiCreditsRemaining).toBe(17);
    for (const invalid of [
      { salaryMin: 90 },
      { salaryMin: 2, salaryMax: 1 },
      { minMatchScore: 101 },
      { maxApplicationsPerDay: 0 },
      { userId: b.userId },
    ]) {
      await api.put(path).set('Authorization', a.token).send(invalid).expect(400);
    }
    await api.put(path).set('Authorization', b.token).send(patch).expect(404);
    expect(await read(b.token)).toMatchObject({ jobTitles: [], defaultResumeId: null });
    await expect(
      db.jobPreference.update({
        where: { userId: b.userId },
        data: { defaultResumeId: resume.id },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    await api
      .patch(path + '/automation-state')
      .set('Authorization', a.token)
      .send({ jobTitles: [] })
      .expect(400);
    // Reads report FILL_ONLY as stored only while browser automation is switched on.
    env.ENABLE_AUTO_APPLY = true;
    try {
      for (const automationState of ['ACTIVE', 'PAUSED', 'STOPPED']) {
        await api
          .patch(path + '/automation-state')
          .set('Authorization', a.token)
          .send({ automationState, submissionMode: 'FILL_ONLY' })
          .expect(200);
        expect(await read(a.token)).toMatchObject({
          ...patch,
          automationState,
          submissionMode: 'FILL_ONLY',
        });
      }
    } finally {
      env.ENABLE_AUTO_APPLY = false;
    }
    expect((await read(b.token)).submissionMode).toBe('SEARCH_ONLY');
    expect(await db.automationTask.count({ where })).toBe(0);
    await api
      .delete('/api/v1/resumes/' + resume.id)
      .set('Authorization', a.token)
      .expect(200);
    expect((await read(a.token)).defaultResumeId).toBeNull();
    await api.delete('/api/v1/profile/account').set('Authorization', a.token).expect(200);
    expect(await db.jobPreference.findUnique({ where })).toBeNull();
    expect(await db.usageCredit.findUnique({ where })).toBeNull();
    expect(await db.subscription.findUnique({ where })).toBeNull();
    expect(await db.jobPreference.count({ where: { userId: b.userId } })).toBe(1);
  }, 30000);
  it('enforces catalog deduplication, owner boundaries, job uniqueness and log retention', async () => {
    const db = database();
    const fixture = async (email: string) => ({
      userId: (await db.user.create({ data: { email, passwordHash: '!' } })).id,
    });
    const a = await fixture('constraints-a@example.org');
    const b = await fixture('constraints-b@example.org');
    const source = await db.jobSource.create({
      data: { type: 'OTHER', baseUrl: 'https://example.invalid', name: 'Fixture' },
    });
    const data = {
      sourceId: source.id,
      title: 'Fixture',
      externalId: '1',
      fingerprint: 'fixture',
      description: 'Test',
      applyUrl: source.baseUrl,
      jobUrl: source.baseUrl,
      sourcePlatform: 'OTHER' as const,
    };
    const job = await db.job.create({ data });
    await expect(db.job.create({ data: { ...data, externalId: '2' } })).rejects.toMatchObject({
      code: 'P2002',
    });
    const pair = { jobId: job.id, userId: a.userId };
    await db.savedJob.create({ data: pair });
    await expect(db.savedJob.create({ data: pair })).rejects.toMatchObject({ code: 'P2002' });
    const application = { ...pair, applyUrl: job.applyUrl };
    const entry = await db.application.create({ data: application });
    await expect(db.application.create({ data: application })).rejects.toMatchObject({
      code: 'P2002',
    });
    await expect(
      db.applicationAnswer.create({
        data: { applicationId: entry.id, userId: b.userId, question: 'Test', answer: 'Test' },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    const task = await db.automationTask.create({
      data: { userId: a.userId, taskType: 'test', status: 'test' },
    });
    const log = await db.automationLog.create({
      data: {
        taskId: task.id,
        taskUserId: a.userId,
        userId: a.userId,
        level: 'info',
        message: 'Test',
      },
    });
    await db.automationTask.delete({ where: { id: task.id, userId: a.userId } });
    expect(
      await db.automationLog.findUnique({ where: { id: log.id, userId: a.userId } }),
    ).toMatchObject({ taskId: null, taskUserId: null, userId: a.userId });
  }, 20000);
}
