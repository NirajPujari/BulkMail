import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyToken } from "@/lib/jwt";
import { ensureQueueWorkerRunning } from "@/lib/email/queue";
import { cleanupTempAttachments } from "@/lib/email/tempFiles";

function getUserIdFromRequest(req: NextRequest): string | null {
  const auth = req.headers.get("authorization");
  if (!auth || !auth.startsWith("Bearer ")) {
    return null;
  }
  const token = auth.slice(7);
  const payload = verifyToken(token);
  return payload ? payload.userId : null;
}

export async function POST(req: NextRequest) {
  try {
    const userId = getUserIdFromRequest(req);
    if (!userId) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { campaignId, action } = await req.json();

    if (!campaignId || !["pause", "resume", "cancel"].includes(action)) {
      return NextResponse.json(
        { message: "campaignId and valid action (pause | resume | cancel) are required." },
        { status: 400 }
      );
    }

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
    });

    if (!campaign || campaign.userId !== userId) {
      return NextResponse.json({ message: "Forbidden or not found" }, { status: 403 });
    }

    const appendLog = (existing: string, line: string) =>
      existing ? `${existing}\n${line}` : line;

    if (action === "pause") {
      if (!["sending", "scheduled"].includes(campaign.status)) {
        return NextResponse.json(
          { message: `Cannot pause a campaign with status "${campaign.status}".` },
          { status: 400 }
        );
      }

      const updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: {
          status: "paused",
          logs: appendLog(campaign.logs, "[System] Campaign paused by user."),
        },
      });

      return NextResponse.json({
        message: "Campaign paused.",
        campaign: updated,
      });
    }

    if (action === "resume") {
      if (campaign.status !== "paused") {
        return NextResponse.json(
          { message: `Cannot resume a campaign with status "${campaign.status}".` },
          { status: 400 }
        );
      }

      // Check if another campaign is already actively sending
      const activeOther = await prisma.campaign.findFirst({
        where: {
          userId,
          status: "sending",
          id: { not: campaignId },
        },
      });

      if (activeOther) {
        return NextResponse.json(
          { message: "Another campaign is already sending. Pause or wait for it to finish before resuming." },
          { status: 400 }
        );
      }

      const remainingJobs = await prisma.campaignJob.count({
        where: {
          campaignId,
          status: { in: ["pending", "processing"] },
        },
      });

      if (remainingJobs === 0) {
        await cleanupTempAttachments(campaignId);
        const updated = await prisma.campaign.update({
          where: { id: campaignId },
          data: {
            status: "completed",
            completedAt: new Date(),
            logs: appendLog(campaign.logs, "[System] All jobs already processed. Marked completed."),
          },
        });
        return NextResponse.json({ message: "Campaign already completed.", campaign: updated });
      }

      const updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: {
          status: "sending",
          startedAt: campaign.startedAt || new Date(),
          logs: appendLog(campaign.logs, "[System] Campaign resumed by user."),
        },
      });

      ensureQueueWorkerRunning();

      return NextResponse.json({
        message: "Campaign resumed.",
        campaign: updated,
      });
    }

    if (action === "cancel") {
      if (!["sending", "scheduled", "paused"].includes(campaign.status)) {
        return NextResponse.json(
          { message: `Cannot cancel a campaign with status "${campaign.status}".` },
          { status: 400 }
        );
      }

      await prisma.campaignJob.updateMany({
        where: {
          campaignId,
          status: { in: ["pending", "processing"] },
        },
        data: {
          status: "cancelled",
          lockedAt: null,
          lockedBy: null,
        },
      });

      await cleanupTempAttachments(campaignId);

      const updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: {
          status: "cancelled",
          completedAt: new Date(),
          logs: appendLog(campaign.logs, "[System] Campaign cancelled by user. Temporary PDFs deleted."),
        },
      });

      return NextResponse.json({
        message: "Campaign cancelled.",
        campaign: updated,
      });
    }

    return NextResponse.json({ message: "Unsupported action" }, { status: 400 });
  } catch (error) {
    console.error("Campaign control error:", error);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
