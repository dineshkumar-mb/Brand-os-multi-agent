import { computeContentFingerprints } from "@brand-os/shared";
import { IPublicationLedger, LedgerRecord } from "./ledger-adapter";

export interface ReconciliationAttemptResult {
  reconciled: boolean;
  status: "RECONCILED" | "NOT_FOUND_IN_PROVIDER" | "RECONCILIATION_UNAVAILABLE" | "MANUAL_REVIEW_REQUIRED";
  externalPostId?: string;
  externalPostUrl?: string;
  message: string;
}

export class PublicationReconciliationService {
  /**
   * Attempts safe read-only reconciliation for uncertain LinkedIn submissions
   * (`UNKNOWN_OUTCOME` / `RECONCILIATION_REQUIRED`) before any retry can ever run.
   */
  public async reconcileLinkedInRecord(
    record: LedgerRecord,
    ledger: IPublicationLedger,
    options?: {
      accessToken?: string;
      fetchImpl?: typeof fetch;
    }
  ): Promise<ReconciliationAttemptResult> {
    const fetchFn = options?.fetchImpl || fetch;
    const accessToken = (options?.accessToken ?? process.env.LINKEDIN_ACCESS_TOKEN)?.trim();
    const author = record.accountId;

    if (!accessToken || !author || author === "default-linkedin") {
      return {
        reconciled: false,
        status: "RECONCILIATION_UNAVAILABLE",
        message: "LinkedIn credentials or author URN unavailable for automatic reconciliation; manual review preserved.",
      };
    }

    try {
      const authorsParam = `List(${encodeURIComponent(author)})`;
      const url = `https://api.linkedin.com/v2/ugcPosts?q=authors&authors=${authorsParam}&count=10`;
      const res = await fetchFn(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "X-RestLi-Protocol-Version": "2.0.0",
        },
      });

      if (!res.ok) {
        return {
          reconciled: false,
          status: "RECONCILIATION_UNAVAILABLE",
          message: `LinkedIn reconciliation API returned HTTP ${res.status}; preserving pending record.`,
        };
      }

      const payload: any = await res.json().catch(() => null);
      const elements: any[] = Array.isArray(payload?.elements) ? payload.elements : [];

      for (const item of elements) {
        const commentary =
          item?.specificContent?.["com.linkedin.ugc.ShareContent"]?.shareCommentary?.text || "";
        if (!commentary) continue;

        const fp = computeContentFingerprints(commentary);
        if (
          fp.normalizedContentHash === record.normalizedContentHash ||
          fp.exactContentHash === record.originalContentHash
        ) {
          const extId = item.id || item.urn;
          if (extId) {
            const postUrl = `https://www.linkedin.com/feed/update/${extId}`;
            await ledger.markPublished(record.publicationId, {
              externalPostId: extId,
              externalPostUrl: postUrl,
              partial: false,
              reconciledFromPending: true,
              expectedFencingVersion: record.fencingVersion,
            });
            return {
              reconciled: true,
              status: "RECONCILED",
              externalPostId: extId,
              externalPostUrl: postUrl,
              message: `Recovered existing LinkedIn post (${extId}) during reconciliation.`,
            };
          }
        }
      }

      return {
        reconciled: false,
        status: "MANUAL_REVIEW_REQUIRED",
        message: "Reconciled author feed did not return matching post ID; keeping record locked in RECONCILIATION_REQUIRED.",
      };
    } catch (err: any) {
      return {
        reconciled: false,
        status: "RECONCILIATION_UNAVAILABLE",
        message: `Reconciliation query failed safely: ${err?.message || "network error"}`,
      };
    }
  }
}

export const publicationReconciliationService = new PublicationReconciliationService();
