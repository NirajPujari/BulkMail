import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyToken } from "@/lib/jwt";
import { checkQuotaAvailable } from "@/lib/email/quota";
import { ensureQueueWorkerRunning } from "@/lib/email/queue";
import { saveTempAttachments, cleanupTempAttachments } from "@/lib/email/tempFiles";
import { EmailAttachment } from "@/lib/email/mail";
import { RecipientVariableItem } from "@/types/campaign";

const MAX_PDF_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per PDF
const MAX_TOTAL_PDF_BYTES = 20 * 1024 * 1024; // 20 MB total (stays under Gmail 25 MB MIME limit)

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

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        googleConnected: true,
        googleEmail: true,
      },
    });

    if (!user || !user.googleConnected || !user.googleEmail) {
      return NextResponse.json(
        { message: "Google account not connected. Please connect your Google account before sending emails." },
        { status: 400 }
      );
    }

    const contentType = req.headers.get("content-type") || "";
    let id: string | null = null;
    let subject = "";
    let body = "";
    let recipientsRaw = "";
    let recipientData: RecipientVariableItem[] | null = null;
    let scheduledAtRaw: string | null = null;
    const pdfAttachments: EmailAttachment[] = [];

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      id = (formData.get("id") as string) || null;
      subject = ((formData.get("subject") as string) || "").trim();
      body = (formData.get("body") as string) || "";
      recipientsRaw = (formData.get("recipients") as string) || "";
      scheduledAtRaw = (formData.get("scheduledAt") as string) || null;

      const recipientDataStr = formData.get("recipientData") as string | null;
      if (recipientDataStr) {
        try {
          recipientData = JSON.parse(recipientDataStr);
        } catch {
          recipientData = null;
        }
      }

      const uploadedFiles = formData.getAll("pdfs");
      let totalBytes = 0;

      for (const entry of uploadedFiles) {
        if (entry instanceof File && entry.size > 0) {
          const isPdf =
            entry.type === "application/pdf" ||
            entry.name.toLowerCase().endsWith(".pdf");
          if (!isPdf) {
            return NextResponse.json(
              { message: `Invalid file "${entry.name}". Only PDF files are allowed.` },
              { status: 400 }
            );
          }
          if (entry.size > MAX_PDF_FILE_BYTES) {
            return NextResponse.json(
              { message: `PDF "${entry.name}" exceeds the 10 MB per-file limit.` },
              { status: 400 }
            );
          }
          totalBytes += entry.size;
          if (totalBytes > MAX_TOTAL_PDF_BYTES) {
            return NextResponse.json(
              { message: "Total temporary PDF attachments exceed the 20 MB limit." },
              { status: 400 }
            );
          }

          const arrayBuf = await entry.arrayBuffer();
          pdfAttachments.push({
            filename: entry.name,
            contentType: "application/pdf",
            content: Buffer.from(arrayBuf),
          });
        }
      }
    } else {
      const json = await req.json();
      id = json.id || null;
      subject = (json.subject || "").trim();
      body = json.body || "";
      recipientsRaw = json.recipients || "";
      recipientData = Array.isArray(json.recipientData) ? json.recipientData : null;
      scheduledAtRaw = json.scheduledAt || null;
    }

    if (!subject || !body) {
      return NextResponse.json(
        { message: "Subject and body are required" },
        { status: 400 }
      );
    }

    let targetRecipients: RecipientVariableItem[] = [];
    if (Array.isArray(recipientData) && recipientData.length > 0) {
      targetRecipients = recipientData.filter((r) => r.email && r.email.includes("@"));
    } else if (recipientsRaw) {
      const parsedEmails = recipientsRaw
        .split(/[\n,;]+/)
        .map((email: string) => email.trim())
        .filter((email: string) => email.length > 0 && email.includes("@"));
      targetRecipients = parsedEmails.map((email: string) => ({ email, variables: {} }));
    }

    if (targetRecipients.length === 0) {
      return NextResponse.json(
        { message: "No valid recipient email addresses found" },
        { status: 400 }
      );
    }

    // Parse optional scheduledAt
    let scheduledDate: Date | null = null;
    let isScheduled = false;
    if (scheduledAtRaw) {
      const parsedDate = new Date(scheduledAtRaw);
      if (isNaN(parsedDate.getTime())) {
        return NextResponse.json(
          { message: "Invalid scheduledAt date format." },
          { status: 400 }
        );
      }
      if (parsedDate.getTime() > Date.now() + 5000) {
        scheduledDate = parsedDate;
        isScheduled = true;
      }
    }

    // Pre-flight daily quota check for immediate sends
    if (!isScheduled) {
      const quotaCheck = await checkQuotaAvailable(userId, targetRecipients.length);
      if (!quotaCheck.allowed) {
        return NextResponse.json(
          { message: quotaCheck.message },
          { status: 400 }
        );
      }

      const activeCampaign = await prisma.campaign.findFirst({
        where: { userId, status: "sending" },
      });
      if (activeCampaign) {
        return NextResponse.json(
          { message: "A campaign is already running. Pause or cancel it, or schedule this campaign for later." },
          { status: 400 }
        );
      }
    }

    const recipientsDbPayload = JSON.stringify(targetRecipients);
    const initialStatus = isScheduled ? "scheduled" : "sending";
    const now = new Date();
    const tempPdfNote =
      pdfAttachments.length > 0
        ? `\n[System] Attached ${pdfAttachments.length} temporary PDF(s) (will auto-delete after dispatch).`
        : "";
    const initialLog = isScheduled
      ? `[System] Scheduled campaign "${subject}" for ${scheduledDate!.toISOString()} (${targetRecipients.length} recipient(s)).${tempPdfNote}`
      : `[System] Queued persistent campaign "${subject}" for ${targetRecipients.length} recipient(s).${tempPdfNote}`;

    let campaignId = id;
    if (campaignId) {
      const existing = await prisma.campaign.findUnique({ where: { id: campaignId } });
      if (!existing || existing.userId !== userId) {
        return NextResponse.json({ message: "Forbidden or not found" }, { status: 403 });
      }

      await prisma.campaignJob.deleteMany({ where: { campaignId } });
      await cleanupTempAttachments(campaignId);

      await prisma.campaign.update({
        where: { id: campaignId },
        data: {
          status: initialStatus,
          subject,
          body,
          recipients: recipientsDbPayload,
          totalCount: targetRecipients.length,
          sentCount: 0,
          scheduledAt: scheduledDate,
          startedAt: isScheduled ? null : now,
          completedAt: null,
          logs: initialLog,
        },
      });
    } else {
      const campaign = await prisma.campaign.create({
        data: {
          subject,
          body,
          recipients: recipientsDbPayload,
          status: initialStatus,
          sentCount: 0,
          totalCount: targetRecipients.length,
          scheduledAt: scheduledDate,
          startedAt: isScheduled ? null : now,
          logs: initialLog,
          userId,
        },
      });
      campaignId = campaign.id;
    }

    // Persist individual recipient jobs in PostgreSQL
    await prisma.campaignJob.createMany({
      data: targetRecipients.map((item) => ({
        campaignId: campaignId!,
        recipientEmail: item.email,
        variables: JSON.stringify(item.variables || {}),
        status: "pending",
        runAt: scheduledDate || now,
      })),
    });

    // Store temporary PDFs in OS temp dir (never saved to DB)
    if (pdfAttachments.length > 0) {
      await saveTempAttachments(campaignId, pdfAttachments);
    }

    // Wake up persistent queue worker
    ensureQueueWorkerRunning();

    return NextResponse.json({
      message: isScheduled
        ? "Campaign scheduled in persistent queue."
        : "Campaign queued in persistent background worker.",
      campaignId,
      status: initialStatus,
      scheduledAt: scheduledDate,
      tempPdfCount: pdfAttachments.length,
    });
  } catch (error) {
    console.error("Queue campaign error:", error);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
