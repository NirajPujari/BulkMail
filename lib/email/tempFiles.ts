import fs from "fs/promises";
import path from "path";
import os from "os";
import { EmailAttachment } from "./mail";

const TEMP_ROOT = path.join(os.tmpdir(), "dootx-temp-pdfs");

interface TempManifestItem {
  storedName: string;
  filename: string;
  contentType: string;
}

function getCampaignTempDir(campaignId: string): string {
  const safeId = campaignId.replace(/[^a-zA-Z0-9_-]/g, "");
  return path.join(TEMP_ROOT, safeId);
}

/**
 * Saves temporary PDF attachments to OS temp storage for the duration of a campaign dispatch.
 * These files are never persisted to the database and are deleted once the campaign finishes or is cancelled.
 */
export async function saveTempAttachments(
  campaignId: string,
  attachments: EmailAttachment[]
): Promise<void> {
  if (!attachments || attachments.length === 0) return;

  const dir = getCampaignTempDir(campaignId);
  await fs.mkdir(dir, { recursive: true });

  const manifest: TempManifestItem[] = [];

  for (let i = 0; i < attachments.length; i++) {
    const att = attachments[i];
    const safeName = att.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storedName = `${i}_${safeName}`;
    await fs.writeFile(path.join(dir, storedName), att.content);
    manifest.push({
      storedName,
      filename: att.filename,
      contentType: att.contentType || "application/pdf",
    });
  }

  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest), "utf-8");
}

/**
 * Loads temporary PDF attachments for a campaign if they exist.
 */
export async function loadTempAttachments(campaignId: string): Promise<EmailAttachment[]> {
  const dir = getCampaignTempDir(campaignId);
  const manifestPath = path.join(dir, "manifest.json");

  try {
    const raw = await fs.readFile(manifestPath, "utf-8");
    const manifest: TempManifestItem[] = JSON.parse(raw);
    const result: EmailAttachment[] = [];

    for (const item of manifest) {
      const content = await fs.readFile(path.join(dir, item.storedName));
      result.push({
        filename: item.filename,
        contentType: item.contentType,
        content,
      });
    }

    return result;
  } catch {
    return [];
  }
}

/**
 * Deletes all temporary PDF attachments for a campaign immediately.
 */
export async function cleanupTempAttachments(campaignId: string): Promise<void> {
  const dir = getCampaignTempDir(campaignId);
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch (err) {
    console.error(`Failed to clean up temp PDFs for campaign ${campaignId}:`, err);
  }
}
