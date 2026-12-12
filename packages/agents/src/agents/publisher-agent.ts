import {
  AgentType,
  AgentResult,
  Platform,
  PublishMode,
  LinkedInPostPayload,
  DevToArticlePayload,
  PublicationState,
} from "@brand-os/shared";
import { publisherService, setGlobalPublicationLedger } from "@brand-os/publisher";
import { publicationLedgerStore } from "@brand-os/database";

export interface PublishingReport {
  linkedInResult?: any;
  devToResult?: any;
  mode: PublishMode;
  publishedAt: string;
}

export class PublisherAgent {
  public async publishContent(
    post: LinkedInPostPayload,
    devToArticle?: DevToArticlePayload,
    options: { mode?: PublishMode; forceRun?: boolean; accountId?: string } = {},
    pipelineId?: string
  ): Promise<AgentResult<PublishingReport>> {
    if (typeof setGlobalPublicationLedger === "function") {
      setGlobalPublicationLedger(publicationLedgerStore as any);
    }
    const startTime = Date.now();
    const mode = options.mode || PublishMode.AUTO;
    const warnings: string[] = [];
    const errors: string[] = [];
    console.log(`[Publisher Agent] Dispatching content payloads via centralized coordinator (Mode: ${mode})...`);

    // Publish to LinkedIn (centralized PublicationCoordinator enforces reservation, dedup & reconciliation)
    let linkedInResult: any = null;
    try {
      linkedInResult = await publisherService.publish(Platform.LINKEDIN, post, {
        mode,
        pipelineId,
        forceRun: options.forceRun,
        accountId: options.accountId,
      });
    } catch (err: any) {
      const msg = err?.message || "LinkedIn publication error";
      console.error("[Publisher Agent ❌] LinkedIn coordinator threw:", msg);
      linkedInResult = {
        success: false,
        platform: Platform.LINKEDIN,
        externalId: "",
        url: "",
        publishedAt: new Date().toISOString(),
        mode: mode === PublishMode.SIMULATION ? "SIMULATION" : "LIVE",
        state: err?.state || PublicationState.FAILED_PERMANENT,
        aggregateOutcome: err?.state || "FAILED_PERMANENT",
        reason: msg,
        error: msg,
      };
      errors.push(msg);
    }

    // Publish / Draft to Dev.to independently — secondary platform errors NEVER fail LinkedIn receipt!
    let devToResult: any = null;
    if (devToArticle) {
      try {
        devToResult = await publisherService.publish(Platform.DEVTO, devToArticle as any, {
          mode,
          pipelineId,
          forceRun: options.forceRun,
        });
        if (devToResult && !devToResult.success) {
          warnings.push(`Secondary Dev.to publish incomplete: ${devToResult.reason || devToResult.state}`);
        }
      } catch (err: any) {
        const msg = err?.message || "Dev.to publication warning";
        console.warn("[Publisher Agent ⚠️] Dev.to publish warning (LinkedIn status preserved):", msg);
        devToResult = {
          success: false,
          platform: Platform.DEVTO,
          externalId: "",
          url: "",
          publishedAt: new Date().toISOString(),
          mode: mode === PublishMode.SIMULATION ? "SIMULATION" : "LIVE",
          state: err?.state || PublicationState.FAILED_RETRYABLE,
          reason: msg,
          error: msg,
        };
        warnings.push(`Dev.to secondary publish warning: ${msg}`);
      }
    }

    const linkedInHandledSafely = Boolean(
      linkedInResult?.success ||
        linkedInResult?.state === PublicationState.SKIPPED_DUPLICATE ||
        linkedInResult?.state === PublicationState.SKIPPED_ALREADY_PUBLISHED
    );

    const executionTimeMs = Date.now() - startTime;
    return {
      success: Boolean(linkedInResult?.success),
      confidenceScore: linkedInResult?.success ? 98 : linkedInHandledSafely ? 85 : 20,
      data: {
        linkedInResult,
        devToResult,
        mode,
        publishedAt: new Date().toISOString(),
      },
      validationResult: {
        passed: Boolean(linkedInResult?.success),
        errors,
        warnings,
      },
      metadata: {
        agentType: AgentType.PUBLISHER,
        timestamp: new Date().toISOString(),
        executionTimeMs,
        pipelineId,
      },
    };
  }
}
