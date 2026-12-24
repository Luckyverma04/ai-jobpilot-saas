import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { remove as eraseAccount } from '../src/modules/profiles/profile.service.js';
import { expect, it, vi } from 'vitest';
import { storage, eraseFiles } from '../src/services/storage/index.js';
import { drainStorage } from '../src/services/storage/cleanup.js';
import { remove as deleteResume } from '../src/modules/resumes/resume.service.js';

export function erasureTests(database: () => PrismaClient) {
  it('erases only the authenticated workspace and preserves financial receipts', async () => {
    const db = database();
    const { id: userId } = await db.user.create({
      data: {
        email: 'erase@example.org',
        passwordHash: '!',
        emailVerified: true,
        totpSecretEnc: 'v1:fixture',
        totpEnabledAt: new Date(),
        totpLastStep: 1,
      },
    });
    const where = { userId };
    const other = await db.user.create({
      data: {
        email: 'keep@example.org',
        passwordHash: '!',
        totpSecretEnc: 'v1:fixture',
        totpEnabledAt: new Date(),
      },
    });
    for (const id of [userId, other.id])
      await db.adminRecoveryCode.create({ data: { userId: id, codeHash: 'code-' + id } });
    const source = await db.jobSource.create({
      data: {
        type: 'OTHER',
        name: 'Erasure',
        baseUrl: 'https://erasure.invalid',
      },
    });
    for (const id of [userId, other.id]) {
      const privateJob = await db.job.create({
        data: {
          importedById: id,
          fingerprint: id,
          externalId: id,
          sourceId: source.id,
          title: 'Private job',
          description: 'Private notes',
          jobUrl: source.baseUrl + '/' + id,
          applyUrl: source.baseUrl,
          sourcePlatform: 'OTHER',
        },
      });
      await db.jobFeedback.create({
        data: {
          userId: id,
          jobId: privateJob.id,
          kind: 'NOT_INTERESTED',
          reason: 'Private reason',
        },
      });
      await db.hiddenCompany.create({
        data: { userId: id, companyKey: 'private co', label: 'Private Co' },
      });
      await db.discoveryProfile.create({
        data: { userId: id, likedTags: { 'skill:private': 2 }, dislikedTags: {} },
      });
      await db.companyWatch.create({
        data: { userId: id, companyKey: 'private co', displayName: 'Private Co' },
      });
      await db.jobReport.create({
        data: { userId: id, jobId: privateJob.id, reason: 'SCAM', note: 'Private note' },
      });
      await db.savedSearch.create({
        data: { userId: id, name: 'Private search', query: { q: 'secret' }, frequency: 'DAILY' },
      });
      await db.notificationPreference.create({
        data: {
          userId: id,
          unsubscribeToken: id.replace(/-/g, '') + id.replace(/-/g, ''),
          weeklyEmail: false,
        },
      });
      await db.digestDelivery.create({ data: { userId: id, jobCount: 3, kind: 'WEEKLY', weekKey: '2026-W52' } });
      await db.matchRunLease.create({
        data: {
          userId: id,
          expiresAt: new Date(Date.now() + 60_000),
          instanceId: 'erasure-test',
        },
      });
      const appRow = await db.application.create({
        data: {
          userId: id,
          jobId: privateJob.id,
          applyUrl: source.baseUrl,
          notes: 'Private tracker notes',
          nextFollowUpAt: new Date(),
          interviewAt: new Date(),
          outcomeAskedAt: new Date(),
          outcomeSource: 'MANUAL',
          outcomeUpdatedAt: new Date(),
        },
      });
      await db.outcomeTapToken.create({
        data: {
          promptGroupId: randomUUID(),
          userId: id,
          applicationId: appRow.id,
          tokenHash: randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
          targetStatus: 'INTERVIEW',
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      const resume = await db.resume.create({
        data: { userId: id, title: 'Private CV' },
      });
      const versionId = randomUUID();
      const base = await db.resumeVersion.create({
        data: {
          id: versionId,
          userId: id,
          resumeId: resume.id,
          versionNumber: 1,
          storageKey: 'local:' + id + '/' + resume.id + '/' + versionId + '.pdf',
          originalFileName: 'cv.pdf',
          fileType: 'PDF',
          mimeType: 'application/pdf',
          fileSizeBytes: 1,
          extractedText: 'private',
        },
      });
      const ref = { userId: id, resumeVersionId: base.id, jobId: privateJob.id };
      await db.resumeAnalysis.create({
        data: { ...ref, inputHash: 'fixture', score: 50, report: {} },
      });
      await db.resumeDerivedVersion.create({
        data: { ...ref, label: 'Draft', templateId: 'classic', content: [], atsScore: 50 },
      });
      const profile = await db.interviewProfile.create({
        data: {
          userId: id,
          resumeId: resume.id,
          sourceInputHash: 'a'.repeat(64),
          targetRole: 'Engineer',
        },
      });
      const session = await db.interviewSession.create({
        data: {
          userId: id,
          interviewProfileId: profile.id,
          resumeId: resume.id,
        },
      });
      const turn = await db.interviewTurn.create({
        data: {
          userId: id,
          interviewSessionId: session.id,
          turnNumber: 1,
          candidateAnswer: 'Private answer',
        },
      });
      await db.interviewEvaluation.create({
        data: {
          userId: id,
          interviewSessionId: session.id,
          interviewTurnId: turn.id,
          questionText: 'Question',
          answerSnapshot: 'Private answer',
          score: 50,
          dimensionScores: {},
          improvedAnswer: 'Feedback',
        },
      });
      await db.knowledgeDocument.create({
        data: {
          userId: id,
          title: 'Notes',
          topic: 'SQL',
          sha256: 'b'.repeat(64),
          chunks: {
            create: { content: 'Private study material', chunkIndex: 0 },
          },
        },
      });
      await db.gitHubConnection.create({ data: { userId: id, access: 'encrypted-fixture' } });
      await db.gitHubAuthState.create({
        data: { userId: id, digest: 'fixture', expiresAt: new Date() },
      });
      await db.gmailConnection.create({
        data: {
          userId: id,
          emailAddress: 'private@example.org',
          access: 'encrypted-fixture',
          refresh: 'encrypted-fixture',
          expiresAt: new Date(),
        },
      });
      await db.gmailAuthState.create({
        data: { userId: id, digest: 'fixture', expiresAt: new Date() },
      });
      await db.ingestionSettings.create({ data: { userId: id } });
      const sender = await db.recruitmentSource.create({
        data: {
          userId: id,
          companyName: 'Private Co',
          senderEmail: 'jobs@private.example',
          senderDomain: 'private.example',
        },
      });
      const email = await db.emailMessage.create({
        data: {
          userId: id,
          sourceId: sender.id,
          gmailMessageId: 'fixture',
          receivedAt: new Date(),
        },
      });
      await db.jobEmailReference.create({
        data: {
          userId: id,
          jobId: privateJob.id,
          sourceId: sender.id,
          emailMessageId: email.id,
          confidence: 90,
        },
      });
      await db.gmailSyncRun.create({ data: { userId: id, trigger: 'MANUAL' } });
      await db.jobAlertDelivery.create({ data: { userId: id, jobKey: id } });
      await db.projectRepository.create({
        data: {
          userId: id,
          owner: 'acme',
          name: 'private-repo',
          displayName: 'acme/private-repo',
          url: 'https://github.com/acme/private-repo',
          defaultBranch: 'main',
          commitSha: 'a'.repeat(40),
          analysis: { facts: [] },
          analysisVersion: '1',
        },
      });
      await db.projectAnalysisRun.create({ data: { userId: id } });
      await db.workspaceActivity.create({
        data: {
          userId: id,
          route: '/jobs',
          action: 'visit',
          device: 'desktop',
        },
      });
      await db.aiTaskCheckpoint.create({
        data: {
          userId: id,
          operation: 'test',
          targetId: 'test',
          status: 'FAILED_RECOVERABLE',
          failedStep: 'review',
          errorKind: 'QUOTA',
          context: { answer: 'private' },
        },
      });
      const agentConv = await db.agentConversation.create({
        data: { userId: id, title: 'Private conversation' },
      });
      await db.agentMessage.create({
        data: {
          conversationId: agentConv.id,
          userId: id,
          role: 'USER',
          content: 'Private career message',
        },
      });
      await db.agentPendingAction.create({
        data: {
          userId: id,
          conversationId: agentConv.id,
          type: 'FOLLOW_COMPANY',
          title: 'Follow Private Co',
          description: 'Follow',
          payload: { companyKey: 'private co' },
          payloadHash: 'c'.repeat(64),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      await db.agentMemory.create({
        data: { userId: id, kind: 'GOAL', text: 'Private career goal', source: 'USER' },
      });
      await db.agentSettings.create({
        data: { userId: id, memoryEnabled: false },
      });
      await db.interviewReviewItem.create({
        data: {
          userId: id,
          conceptKey: 'c:redis',
          promptText: 'Explain Redis eviction policies.',
          topic: 'Redis',
        },
      });
      await db.interviewEvent.create({
        data: {
          userId: id,
          companyName: 'Private Co',
          role: 'Backend Engineer',
          scheduledAt: new Date(Date.now() + 86_400_000),
          type: 'TECHNICAL',
        },
      });
      await db.interviewReadinessSnapshot.create({
        data: {
          userId: id,
          date: '2026-12-21',
          overall: 70,
          byCategory: { TECHNICAL: 70 },
          assessmentCount: 2,
        },
      });
    }
    const receipt = await db.billingEvent.create({
      data: {
        userId,
        kind: 'TEST',
        description: 'Receipt',
        delta: 0,
        balance: 0,
      },
    });
    const invoice = await db.invoice.create({
      data: {
        userId,
        invoiceNumber: 'JP-2026-900001',
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 149900,
        taxRateBps: 1800,
        taxPaise: 26982,
        totalPaise: 176882,
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        customerName: 'Erase User',
        customerEmail: 'erase@example.org',
        lines: [{ description: 'Pro Plan', quantity: 1, unitAmountPaise: 149900, amountPaise: 149900 }],
      },
    });
    const otherInvoice = await db.invoice.create({
      data: {
        userId: other.id,
        invoiceNumber: 'JP-2026-900002',
        kind: 'SUBSCRIPTION',
        status: 'PAID',
        planCode: 'PRO',
        billingInterval: 'MONTHLY',
        currency: 'INR',
        subtotalPaise: 42288,
        taxRateBps: 1800,
        taxPaise: 7612,
        totalPaise: 49900,
        provider: 'RAZORPAY',
        providerPaymentId: 'pay_keep_1',
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        customerName: 'Keep User',
        customerEmail: 'keep@example.org',
        lines: [{ description: 'Pro Plan', quantity: 1, unitAmountPaise: 42288, amountPaise: 42288 }],
      },
    });
    await db.refundRequest.createMany({
      data: [
        {
          userId,
          invoiceId: invoice.id,
          reason: 'Please erase my private refund reason',
          status: 'REQUESTED',
          amountPaise: 176882,
          providerPaymentId: 'pay_erase_1',
        },
        {
          userId: other.id,
          invoiceId: otherInvoice.id,
          reason: 'Keep user refund reason',
          status: 'REQUESTED',
          amountPaise: 49900,
          providerPaymentId: 'pay_keep_1',
        },
      ],
    });
    const creditNote = await db.creditNote.create({
      data: {
        userId,
        invoiceId: invoice.id,
        creditNoteNumber: 'CN-2026-900001',
        reason: 'Test refund',
        subtotalPaise: 149900,
        taxPaise: 26982,
        totalPaise: 176882,
      },
    });
    await db.referralCode.create({ data: { userId, code: 'ERASE001' } });
    const refCoupon = await db.coupon.create({
      data: { code: 'ERASECOUPON', discountType: 'PERCENT', discountValue: 10 },
    });
    await db.couponRedemption.create({
      data: { couponId: refCoupon.id, userId, invoiceId: invoice.id, discountPaise: 14990 },
    });
    await db.referral.create({
      data: { referrerUserId: other.id, refereeUserId: userId, code: 'KEEP001' },
    });
    const usage = {
      userId,
      operation: 'test',
      vendor: 'local',
      model: 'local',
      success: true,
      latencyMs: 1,
    };
    const before = await db.aiRequestLog.create({ data: usage });
    await eraseAccount(userId);
    const late = await db.aiRequestLog.create({ data: usage });
    expect(late.userId).toBeNull();
    expect(await db.aiRequestLog.findUnique({ where: { id: before.id } })).toMatchObject({
      userId: null,
    });
    await expect(
      db.notification.create({ data: { userId, title: 'late', body: 'private' } }),
    ).rejects.toMatchObject({ code: 'P2003' });
    expect(await db.user.findUnique({ where: { id: userId } })).toMatchObject({
      email: expect.stringMatching(/@deleted[.]invalid$/),
      fullName: null,
      accountStatus: 'SUSPENDED',
    });
    expect(await db.billingEvent.findUnique({ where: { id: receipt.id } })).not.toBeNull();
    expect(await db.invoice.findUnique({ where: { id: invoice.id } })).toMatchObject({
      userId: null,
      customerName: null,
      customerEmail: null,
    });
    expect(await db.creditNote.findUnique({ where: { id: creditNote.id } })).toMatchObject({
      userId: null,
    });
    expect(await db.refundRequest.count({ where })).toBe(0);
    expect(await db.refundRequest.count({ where: { userId: other.id } })).toBe(1);
    expect(await db.referralCode.count({ where })).toBe(0);
    expect(await db.couponRedemption.count({ where })).toBe(0);
    expect(
      await db.referral.count({
        where: { OR: [{ referrerUserId: userId }, { refereeUserId: userId }] },
      }),
    ).toBe(0);
    for (const id of [userId, other.id]) {
      const expected = id === userId ? 0 : 1;
      const filter = { where: { userId: id } };
      for (const count of await Promise.all([
        db.interviewEvaluation.count(filter),
        db.interviewSession.count(filter),
        db.interviewTurn.count(filter),
        db.interviewProfile.count(filter),
        db.knowledgeDocument.count(filter),
        db.knowledgeChunk.count({ where: { ownerId: id } }),
        db.gitHubConnection.count(filter),
        db.gitHubAuthState.count(filter),
        db.gmailConnection.count(filter),
        db.gmailAuthState.count(filter),
        db.ingestionSettings.count(filter),
        db.recruitmentSource.count(filter),
        db.emailMessage.count(filter),
        db.jobEmailReference.count(filter),
        db.gmailSyncRun.count(filter),
        db.jobAlertDelivery.count(filter),
        db.projectRepository.count(filter),
        db.projectAnalysisRun.count(filter),
        db.workspaceActivity.count(filter),
        db.aiTaskCheckpoint.count(filter),
        db.agentConversation.count(filter),
        db.agentMessage.count(filter),
        db.agentPendingAction.count(filter),
        db.agentMemory.count(filter),
        db.agentSettings.count(filter),
        db.interviewReviewItem.count(filter),
        db.interviewEvent.count(filter),
        db.interviewReadinessSnapshot.count(filter),
        db.job.count({ where: { importedById: id } }),
        db.resume.count(filter),
        db.resumeAnalysis.count(filter),
        db.resumeDerivedVersion.count(filter),
        db.jobFeedback.count(filter),
        db.hiddenCompany.count(filter),
        db.discoveryProfile.count(filter),
        db.companyWatch.count(filter),
        db.jobReport.count(filter),
        db.savedSearch.count(filter),
        db.notificationPreference.count(filter),
        db.digestDelivery.count(filter),
        db.outcomeTapToken.count(filter),
        db.matchRunLease.count(filter),
        db.application.count(filter),
      ]))
        expect(count).toBe(expected);
    }
    expect(await db.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
      totpSecretEnc: null,
      totpEnabledAt: null,
      totpLastStep: null,
    });
    expect(await db.adminRecoveryCode.count({ where })).toBe(0);
    expect(await db.adminRecoveryCode.count({ where: { userId: other.id } })).toBe(1);
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: other.id } })).totpSecretEnc,
    ).toBe('v1:fixture');
    expect(await db.storageDeletionTask.count({ where })).toBe(0);
  }, 30000);

  it('rolls back without removing files and retries only committed storage work', async () => {
    const db = database();
    const { id: userId } = await db.user.create({
      data: { email: 'retry-files@example.org', passwordHash: '!' },
    });
    const { id: resumeId } = await db.resume.create({
      data: { userId, title: 'Sample' },
    });
    const id = randomUUID();
    const storageKey = 'local:' + userId + '/' + resumeId + '/' + id + '.pdf';
    await db.resumeVersion.create({
      data: {
        id,
        userId,
        resumeId,
        storageKey,
        fileType: 'PDF',
        versionNumber: 1,
        originalFileName: 'test.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1,
        extractedText: 'Text',
      },
    });
    const session = await db.interviewSession.create({
      data: { userId, resumeId },
    });
    const remove = vi
      .spyOn(storage, 'remove')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    try {
      await expect(
        db.$transaction(async (tx) => {
          await eraseFiles(tx, userId, resumeId);
          throw Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(remove).not.toHaveBeenCalled();
      expect(await db.storageDeletionTask.count({ where: { userId } })).toBe(0);
      expect(await db.resumeVersion.count({ where: { id } })).toBe(1);
      await deleteResume(userId, resumeId);
      expect(await db.resumeVersion.count({ where: { id } })).toBe(0);
      expect(await db.interviewSession.findUnique({ where: { id: session.id } })).toMatchObject({
        resumeId: null,
      });
      const task = await db.storageDeletionTask.findUniqueOrThrow({
        where: { storageKey },
      });
      expect(task.attempts).toBe(1);
      await drainStorage(db, userId);
      expect(remove).toHaveBeenCalledTimes(1);
      await db.storageDeletionTask.update({
        where: { id: task.id },
        data: { dueAt: new Date(0) },
      });
      await Promise.all([drainStorage(db, userId), drainStorage(db, userId)]);
      expect(remove).toHaveBeenCalledTimes(2);
      expect(remove).toHaveBeenLastCalledWith(userId, expect.objectContaining({ storageKey }));
      expect(await db.storageDeletionTask.count({ where: { userId } })).toBe(0);
    } finally {
      remove.mockRestore();
    }
  }, 30000);
}
