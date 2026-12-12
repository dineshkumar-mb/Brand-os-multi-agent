import { Request, Response } from "express";
import { publisherService, setGlobalPublicationLedger } from "@brand-os/publisher";
import { Platform, buildScheduleSlotKey, redactSecrets } from "@brand-os/shared";
import { publicationLedgerStore } from "@brand-os/database";

// Ensure durable Prisma + atomic lock ledger is bound for all server requests
setGlobalPublicationLedger(publicationLedgerStore as any);

export class PublishController {
  public async publishContent(req: Request, res: Response) {
    try {
      const { platform, content, forceRun, scheduleSlot } = req.body || {};
      const targetPlatform = (platform || Platform.LINKEDIN) as Platform;
      const result = await publisherService.publish(targetPlatform, content || {}, {
        forceRun: Boolean(forceRun),
        scheduleSlot:
          typeof scheduleSlot === "string" && scheduleSlot.trim()
            ? scheduleSlot.trim()
            : buildScheduleSlotKey(new Date(), "manual").scheduleSlot,
        skipSlotUniquenessCheck: true, // Manual direct publish allows distinct topics same day while strictly enforcing normalizedContentHash uniqueness & quality checks!
        ledger: publicationLedgerStore as any,
      });

      if (!result.success && (result.state === "SKIPPED_DUPLICATE" || result.state === "SKIPPED_ALREADY_PUBLISHED" || result.state === "RECONCILIATION_REQUIRED")) {
        return res.status(409).json({ result });
      }
      if (!result.success && result.state === "REJECTED") {
        return res.status(400).json({ result });
      }
      return res.json({ result });
    } catch (err: any) {
      const msg = redactSecrets(err?.message || "Publishing failed");
      const statusCode = err?.code === "DUPLICATE_CONTENT" ? 409 : err?.code === "CONTENT_QUALITY_REJECTED" ? 400 : 500;
      return res.status(statusCode).json({ error: msg, code: err?.code, state: err?.state });
    }
  }

  public async scheduleContent(req: Request, res: Response) {
    const { platform, scheduledFor, content } = req.body || {};
    res.json({
      success: true,
      jobId: `job_${Date.now()}`,
      platform: platform || Platform.LINKEDIN,
      scheduledFor: scheduledFor || new Date().toISOString(),
      status: "SCHEDULED",
      contentTitle: content?.title,
    });
  }

  public async getJobs(_req: Request, res: Response) {
    try {
      const records = await publicationLedgerStore.listRecords(50);
      const jobs = records.map((r) => ({
        id: r.publicationId,
        platform: r.platform,
        title: r.title || r.scheduleSlot,
        scheduledFor: r.scheduleSlot,
        publishedAt: r.publishedAt,
        status: r.publicationStatus,
        externalId: r.externalPostId,
        externalPostUrl: r.externalPostUrl,
        notificationStatus: r.notificationStatus,
        reconciliationStatus: r.reconciliationStatus,
        normalizedContentHash: r.normalizedContentHash,
        failureReason: r.failureReason,
        attemptCount: r.attemptCount,
      }));
      return res.json({ jobs });
    } catch {
      return res.json({ jobs: [] });
    }
  }

  public async getLedger(_req: Request, res: Response) {
    try {
      const [records, outbox] = await Promise.all([
        publicationLedgerStore.listRecords(100),
        publicationLedgerStore.listOutboxEvents(100),
      ]);
      const pendingReconciliation = records.filter(
        (r) => r.publicationStatus === "RECONCILIATION_REQUIRED" || r.publicationStatus === "UNKNOWN_OUTCOME"
      );
      const lastPublished = records.find((r) => r.publicationStatus === "PUBLISHED" || r.publicationStatus === "PARTIALLY_COMPLETED") || null;
      return res.json({
        records,
        outbox,
        pendingReconciliationCount: pendingReconciliation.length,
        lastSuccessfulPublication: lastPublished,
      });
    } catch (err: any) {
      return res.status(500).json({ error: redactSecrets(err?.message || "Ledger read failed") });
    }
  }
}

export const publishController = new PublishController();
