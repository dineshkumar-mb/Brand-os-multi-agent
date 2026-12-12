import { Platform, PublishMode, PublicationState } from "@brand-os/shared";
import {
  publicationCoordinator,
  CoordinatedPublishRequest,
  CoordinatedPublishResult,
  PublicationGuardError,
} from "./coordinator";

export * from "./linkedin-content";
export * from "./ledger-adapter";
export * from "./reconciliation";
export * from "./coordinator";

export class MissingAccessTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingAccessTokenError";
  }
}

export interface PublishOptions {
  mode?: PublishMode;
  accountId?: string;
  organizationId?: string;
  pipelineId?: string;
  executionId?: string;
  correlationId?: string;
  scheduleSlot?: string;
  publicationDate?: string;
  forceRun?: boolean;
  skipSlotUniquenessCheck?: boolean;
  verifiedEvidenceTexts?: string[];
  allowMockTransportInTest?: boolean;
  ledger?: CoordinatedPublishRequest["ledger"];
  fetchImpl?: typeof fetch;
  notificationDispatcher?: CoordinatedPublishRequest["notificationDispatcher"];
}

export interface PublishResult {
  success: boolean;
  platform: Platform;
  externalId: string;
  url: string;
  publishedAt: string;
  mode: "LIVE" | "SIMULATION";
  retries: number;
  latencyMs: number;
  reason?: string;
  message?: string;
  publicationId?: string;
  state?: string;
  aggregateOutcome?: string;
  normalizedContentHash?: string;
  exactContentHash?: string;
  scheduleSlot?: string;
  subStatuses?: CoordinatedPublishResult["subStatuses"];
  rawResponse?: any;
}

export interface IPublisherAdapter {
  publishPost(content: any, options?: PublishOptions): Promise<PublishResult>;
}

async function delegateToCoordinator(
  platform: Platform,
  content: any,
  options?: PublishOptions
): Promise<PublishResult> {
  try {
    const res = await publicationCoordinator.publish({
      platform,
      content: content || {},
      mode: options?.mode,
      accountId: options?.accountId,
      organizationId: options?.organizationId,
      pipelineId: options?.pipelineId,
      executionId: options?.executionId,
      correlationId: options?.correlationId,
      scheduleSlot: options?.scheduleSlot,
      publicationDate: options?.publicationDate,
      forceRun: options?.forceRun,
      skipSlotUniquenessCheck: options?.skipSlotUniquenessCheck,
      verifiedEvidenceTexts: options?.verifiedEvidenceTexts,
      allowMockTransportInTest: options?.allowMockTransportInTest,
      ledger: options?.ledger,
      fetchImpl: options?.fetchImpl,
      notificationDispatcher: options?.notificationDispatcher,
    });
    if (!res.success && res.state === PublicationState.RECONCILIATION_REQUIRED) {
      throw new PublicationGuardError("RECONCILIATION_REQUIRED", PublicationState.RECONCILIATION_REQUIRED, res.reason || "Verify LinkedIn activity before retrying.");
    }
    return {
      success: res.success,
      platform: res.platform,
      externalId: res.externalId,
      url: res.url,
      publishedAt: res.publishedAt,
      mode: res.mode,
      retries: res.retries,
      latencyMs: res.latencyMs,
      reason: res.reason,
      message: res.message,
      publicationId: res.publicationId,
      state: res.state,
      aggregateOutcome: res.aggregateOutcome,
      normalizedContentHash: res.normalizedContentHash,
      exactContentHash: res.exactContentHash,
      scheduleSlot: res.scheduleSlot,
      subStatuses: res.subStatuses,
      rawResponse: res.rawResponse,
    };
  } catch (err: any) {
    if (err instanceof PublicationGuardError && err.code === "MISSING_CREDENTIALS") {
      throw new MissingAccessTokenError(err.message);
    }
    throw err;
  }
}

export class LinkedInPublisherAdapter implements IPublisherAdapter {
  async publishPost(content: any, options?: PublishOptions): Promise<PublishResult> {
    return delegateToCoordinator(Platform.LINKEDIN, content, options);
  }
}

export class MediumPublisherAdapter implements IPublisherAdapter {
  async publishPost(content: any, options?: PublishOptions): Promise<PublishResult> {
    return delegateToCoordinator(Platform.MEDIUM, content, options);
  }
}

export class DevtoPublisherAdapter implements IPublisherAdapter {
  async publishPost(content: any, options?: PublishOptions): Promise<PublishResult> {
    return delegateToCoordinator(Platform.DEVTO, content, options);
  }
}

export class PublisherService {
  private adapters: Map<Platform, IPublisherAdapter> = new Map();

  constructor() {
    this.adapters.set(Platform.LINKEDIN, new LinkedInPublisherAdapter());
    this.adapters.set(Platform.MEDIUM, new MediumPublisherAdapter());
    this.adapters.set(Platform.DEVTO, new DevtoPublisherAdapter());
  }

  async publish(platform: Platform, content: any, options?: PublishOptions): Promise<PublishResult> {
    const adapter = this.adapters.get(platform);
    if (!adapter) {
      throw new Error(`Publisher adapter for platform '${platform}' is not configured.`);
    }
    return await adapter.publishPost(content, options);
  }
}

export const publisherService = new PublisherService();
