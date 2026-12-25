import { prisma } from "@/lib/db";
import { sendProviderEmail } from "./dispatcher";
import { getUserQuotaInfo, incrementUserQuota } from "./quota";
import { renderTemplate } from "./template";
import { cleanupTempAttachments, loadTempAttachments } from "./tempFiles";

interface ClaimedJob {
  id: string;
  campaignId: string;
  recipientEmail: string;
  variables: string;
  attempts: number;
  maxAttempts: number;
}

interface WorkerState {
  isRunning: boolean;
  scheduledTimer: ReturnType<typeof setTimeout> | null;
  wakeResolve: (() => void) | null;
  workerId: string;
}

const globalForQueue = globalThis as typeof globalThis & {
  __dootxQueueWorker?: WorkerState;
};

const state: WorkerState =
  globalForQueue.__dootxQueueWorker ??
  (globalForQueue.__dootxQueueWorker = {
    isRunning: false,
    scheduledTimer: null,
    wakeResolve: null,
    workerId: `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`,
  });

const STALE_LOCK_MS = 2 * 60 * 1000;
const SEND_DELAY_MS = 1000;

async function appendCampaignLog(campaignId: string, message: string): Promise<void> {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { logs: true },
    });
    const currentLogs = campaign?.logs || "";
    const nextLogs = currentLogs ? `${currentLogs}\n${message}` : message;
    await prisma.campaign.update({
      where: { id: campaignId },
      data: { logs: nextLogs },
    });
  } catch (err) {
    console.error("Failed to append campaign log:", err);
  }
}

async function recoverStaleJobs(): Promise<void> {
  const staleThreshold = new Date(Date.now() - STALE_LOCK_MS);
  const recovered = await prisma.campaignJob.updateMany({
    where: {
      status: "processing",
      lockedAt: { lt: staleThreshold },
    },
    data: {
      status: "pending",
      lockedAt: null,
      lockedBy: null,
    },
  });

  if (recovered.count > 0) {
    console.log(`[Queue] Recovered ${recovered.count} stale processing job(s) after restart/timeout.`);
  }
}

async function activateDueScheduledCampaigns(): Promise<void> {
  const now = new Date();
  const dueCampaigns = await prisma.campaign.findMany({
    where: {
      status: "scheduled",
      scheduledAt: { lte: now },
    },
    select: { id: true, subject: true },
  });

  for (const camp of dueCampaigns) {
    await prisma.campaign.update({
      where: { id: camp.id },
      data: {
        status: "sending",
        startedAt: now,
      },
    });
    await appendCampaignLog(
      camp.id,
      `[System] Scheduled time reached for "${camp.subject}". Starting dispatch...`
    );
  }
}

async function claimNextJob(campaignId: string): Promise<ClaimedJob | null> {
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    UPDATE "campaign_jobs"
    SET
      "status" = 'processing',
      "lockedAt" = NOW(),
      "lockedBy" = ${state.workerId},
      "updatedAt" = NOW()
    WHERE "id" = (
      SELECT "id"
      FROM "campaign_jobs"
      WHERE "campaignId" = ${campaignId}
        AND "status" = 'pending'
        AND "runAt" <= NOW()
      ORDER BY "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "campaignId", "recipientEmail", "variables", "attempts", "maxAttempts"
  `;

  return rows.length > 0 ? rows[0] : null;
}

async function finalizeCampaignIfDone(campaignId: string, totalCount: number): Promise<boolean> {
  const remainingCount = await prisma.campaignJob.count({
    where: {
      campaignId,
      status: { in: ["pending", "processing"] },
    },
  });

  if (remainingCount > 0) {
    return false;
  }

  const [sentCount, failedCount] = await Promise.all([
    prisma.campaignJob.count({ where: { campaignId, status: "sent" } }),
    prisma.campaignJob.count({ where: { campaignId, status: "failed" } }),
  ]);

  const current = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { status: true },
  });

  if (!current || current.status === "cancelled" || current.status === "paused") {
    if (current?.status === "cancelled") {
      await cleanupTempAttachments(campaignId);
    }
    return true;
  }

  const finalStatus = sentCount === 0 && failedCount > 0 ? "failed" : "completed";

  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: finalStatus,
      sentCount,
      completedAt: new Date(),
    },
  });

  await appendCampaignLog(
    campaignId,
    `[System] Persistent queue dispatcher finished.\n[Summary] Sent: ${sentCount}, Failed: ${failedCount}, Total: ${totalCount}`
  );

  // Immediately delete temporary PDFs once campaign finishes
  await cleanupTempAttachments(campaignId);
  return true;
}

function scheduleNextWakeup(delayMs: number): void {
  if (state.scheduledTimer) {
    clearTimeout(state.scheduledTimer);
    state.scheduledTimer = null;
  }
  state.scheduledTimer = setTimeout(() => {
    state.scheduledTimer = null;
    ensureQueueWorkerRunning();
  }, Math.max(500, delayMs));
}

async function runWorkerLoop(): Promise<void> {
  if (state.isRunning) return;
  state.isRunning = true;

  try {
    await recoverStaleJobs();

    while (true) {
      await activateDueScheduledCampaigns();

      const activeCampaign = await prisma.campaign.findFirst({
        where: { status: "sending" },
        orderBy: [{ startedAt: "asc" }, { createdAt: "asc" }],
      });

      if (!activeCampaign) {
        // Check if there is an upcoming scheduled campaign
        const nextScheduled = await prisma.campaign.findFirst({
          where: { status: "scheduled", scheduledAt: { not: null } },
          orderBy: { scheduledAt: "asc" },
          select: { scheduledAt: true },
        });

        if (nextScheduled?.scheduledAt) {
          const waitMs = Math.min(
            Math.max(500, nextScheduled.scheduledAt.getTime() - Date.now()),
            60_000
          );
          scheduleNextWakeup(waitMs);
        }
        break;
      }

      const job = await claimNextJob(activeCampaign.id);

      if (!job) {
        const finalized = await finalizeCampaignIfDone(activeCampaign.id, activeCampaign.totalCount);
        if (!finalized) {
          // Jobs may be waiting for retry backoff (runAt > NOW)
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        continue;
      }

      // Re-check campaign status in case user paused or cancelled mid-flight
      const latestCampaign = await prisma.campaign.findUnique({
        where: { id: activeCampaign.id },
        select: { status: true, subject: true, body: true, userId: true, totalCount: true },
      });

      if (!latestCampaign || latestCampaign.status === "paused") {
        await prisma.campaignJob.update({
          where: { id: job.id },
          data: { status: "pending", lockedAt: null, lockedBy: null },
        });
        continue;
      }

      if (latestCampaign.status === "cancelled") {
        await prisma.campaignJob.update({
          where: { id: job.id },
          data: { status: "cancelled", lockedAt: null, lockedBy: null },
        });
        await cleanupTempAttachments(activeCampaign.id);
        continue;
      }

      // Check user's daily quota before dispatching
      const quota = await getUserQuotaInfo(latestCampaign.userId);
      if (quota.remainingQuota <= 0) {
        await prisma.campaignJob.update({
          where: { id: job.id },
          data: { status: "pending", lockedAt: null, lockedBy: null },
        });
        await prisma.campaign.update({
          where: { id: activeCampaign.id },
          data: { status: "paused" },
        });
        await appendCampaignLog(
          activeCampaign.id,
          `[Quota Reached] Daily Gmail API quota exhausted (${quota.emailsSentToday}/${quota.dailyQuotaLimit}). Campaign paused—resume after quota resets.`
        );
        continue;
      }

      // Parse variables and load temporary PDFs (if any)
      let parsedVars: Record<string, string> = {};
      try {
        parsedVars = JSON.parse(job.variables || "{}");
      } catch {
        parsedVars = {};
      }

      const personalizedSubject = renderTemplate(latestCampaign.subject, parsedVars);
      const personalizedBody = renderTemplate(latestCampaign.body, parsedVars);
      const attachments = await loadTempAttachments(activeCampaign.id);

      await appendCampaignLog(
        activeCampaign.id,
        `[Sending] Dispatching to ${job.recipientEmail}${attachments.length > 0 ? ` (${attachments.length} temp PDF${attachments.length === 1 ? "" : "s"})` : ""}...`
      );

      try {
        const result = await sendProviderEmail({
          userId: latestCampaign.userId,
          to: job.recipientEmail,
          subject: personalizedSubject,
          body: personalizedBody,
          attachments,
        });

        await prisma.campaignJob.update({
          where: { id: job.id },
          data: {
            status: "sent",
            messageId: result.id,
            lockedAt: null,
            lockedBy: null,
          },
        });

        await incrementUserQuota(latestCampaign.userId, 1);

        const sentCount = await prisma.campaignJob.count({
          where: { campaignId: activeCampaign.id, status: "sent" },
        });

        await prisma.campaign.update({
          where: { id: activeCampaign.id },
          data: { sentCount },
        });

        await appendCampaignLog(
          activeCampaign.id,
          `[Success] Delivered to ${job.recipientEmail} (Message ID: ${result.id})`
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const nextAttempts = job.attempts + 1;
        const isPermanentAuthError =
          errMsg.includes("revoked") || errMsg.includes("No connected Google account");

        if (!isPermanentAuthError && nextAttempts < job.maxAttempts) {
          // Retry with 5-second backoff
          await prisma.campaignJob.update({
            where: { id: job.id },
            data: {
              status: "pending",
              attempts: nextAttempts,
              error: errMsg,
              runAt: new Date(Date.now() + 5000),
              lockedAt: null,
              lockedBy: null,
            },
          });
          await appendCampaignLog(
            activeCampaign.id,
            `[Retry ${nextAttempts}/${job.maxAttempts}] Temporary error for ${job.recipientEmail}: ${errMsg}`
          );
        } else {
          await prisma.campaignJob.update({
            where: { id: job.id },
            data: {
              status: "failed",
              attempts: nextAttempts,
              error: errMsg,
              lockedAt: null,
              lockedBy: null,
            },
          });
          await appendCampaignLog(
            activeCampaign.id,
            `[Failed] Error dispatching to ${job.recipientEmail}: ${errMsg}`
          );
        }
      }

      // Respect Gmail API rate limit
      await new Promise((resolve) => setTimeout(resolve, SEND_DELAY_MS));
    }
  } catch (err) {
    console.error("[Queue] Worker loop error:", err);
  } finally {
    state.isRunning = false;
  }
}

/**
 * Ensures the persistent PostgreSQL-backed queue worker is running.
 * Safe to call repeatedly from API routes or instrumentation.
 */
export function ensureQueueWorkerRunning(): void {
  if (state.scheduledTimer) {
    clearTimeout(state.scheduledTimer);
    state.scheduledTimer = null;
  }
  if (!state.isRunning) {
    void runWorkerLoop();
  }
}
