import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LinkedInPublisherAdapter, MissingAccessTokenError, MediumPublisherAdapter } from "../index";
import { Platform } from "@brand-os/shared";

describe("Publisher Adaptors & Failover Tests", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.LINKEDIN_ACCESS_TOKEN;
    delete process.env.LINKEDIN_ORGANIZATION_ID;
    delete process.env.LINKEDIN_PERSON_URN;
    delete process.env.MEDIUM_INTEGRATION_TOKEN;
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
  });

  it("should throw MissingAccessTokenError in LinkedIn LIVE mode when credentials are missing", async () => {
    delete process.env.LINKEDIN_ACCESS_TOKEN;
    const adapter = new LinkedInPublisherAdapter();
    
    await expect(
      adapter.publishPost({ title: "Test Title", fullText: "Test body" }, { mode: "LIVE" as any })
    ).rejects.toThrow(MissingAccessTokenError);
  });

  it("should format LinkedIn activity URLs correctly and preserve raw responses", async () => {
    process.env.LINKEDIN_ACCESS_TOKEN = "valid_linkedin_oauth_access_token_value_of_good_length";
    process.env.LINKEDIN_PERSON_URN = "urn:li:person:12345";

    const mockResponsePayload = { id: "urn:li:ugcPost:888777666" };

    // Mock fetch for profile endpoint and ugcPosts post request
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("userinfo") || url.includes("/me")) {
        return { ok: true, json: async () => ({ sub: "12345" }) };
      }
      if (url.includes("ugcPosts")) {
        return {
          ok: true,
          json: async () => mockResponsePayload,
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", mockFetch);

    const adapter = new LinkedInPublisherAdapter();
    const result = await adapter.publishPost({ title: "My Tech Post", fullText: "Short body here..." }, { mode: "LIVE" as any });

    expect(result.success).toBe(true);
    expect(result.externalId).toBe("urn:li:ugcPost:888777666");
    expect(result.url).toBe("https://www.linkedin.com/feed/update/urn:li:ugcPost:888777666");
    expect(result.rawResponse).toEqual(mockResponsePayload);
  });

  it.each(["timeout", "502", "missing-id"] as const)(
    "should not make a second LinkedIn POST for an ambiguous %s",
    async (failure) => {
      process.env.LINKEDIN_ACCESS_TOKEN = "dummy-test-token";
      process.env.LINKEDIN_PERSON_URN = "urn:li:person:test";
      process.env.LINKEDIN_ORGANIZATION_ID = "fallback-org";
      const post = vi.fn(async () => {
        if (failure === "timeout") throw new Error("response lost");
        if (failure === "502") return new Response("bad gateway", { status: 502 });
        return new Response(null, { status: 201 });
      });
      vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) =>
        options?.method === "POST" ? post() : Response.json({ sub: "test" })));
      await expect(new LinkedInPublisherAdapter().publishPost({ title: "Test" }, { mode: "LIVE" as any }))
        .rejects.toThrow("Verify LinkedIn activity before retrying");
      expect(post).toHaveBeenCalledTimes(1);
    },
  );

  it("uses the receipt header even if the response body is empty", async () => {
    process.env.LINKEDIN_ACCESS_TOKEN = "dummy-test-token";
    process.env.LINKEDIN_PERSON_URN = "urn:li:person:test";
    const id = "urn:li:share:12345";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) =>
      options?.method === "POST"
        ? new Response(null, { status: 201, headers: { "x-restli-id": id } })
        : Response.json({ sub: "test" })));
    const result = await new LinkedInPublisherAdapter().publishPost({ title: "Test" }, { mode: "LIVE" as any });
    expect(result.externalId).toBe(id);
  });

  it("should retry explicit 429 throttle for Medium publishing and halt safely on ambiguous 502 without blind retry", async () => {
    process.env.MEDIUM_INTEGRATION_TOKEN = "valid_medium_token_format_val";
    
    let attemptsCount = 0;
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("v1/me")) {
        return { ok: true, json: async () => ({ data: { id: "user_med_id" } }) };
      }
      if (url.includes("users/user_med_id/posts")) {
        attemptsCount++;
        if (attemptsCount === 1) {
          return { ok: false, status: 429, text: async () => "Too Many Requests" };
        }
        return {
          ok: true,
          json: async () => ({ data: { id: "post_111", url: "https://medium.com/p/post_111" } }),
        };
      }
      return { ok: true };
    });
    vi.stubGlobal("fetch", mockFetch);

    const adapter = new MediumPublisherAdapter();
    const result = await adapter.publishPost({ title: "My Medium Article", fullMarkdown: "Technical description" }, { mode: "LIVE" as any });

    expect(result.success).toBe(true);
    expect(attemptsCount).toBe(2);
    expect(result.retries).toBe(1);
    expect(result.externalId).toBe("post_111");

    // Verify ambiguous 502 NEVER triggers a blind second POST
    let postsOn502 = 0;
    const mock502 = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("v1/me")) {
        return { ok: true, json: async () => ({ data: { id: "user_med_id" } }) };
      }
      if (url.includes("users/user_med_id/posts")) {
        postsOn502++;
        return { ok: false, status: 502, text: async () => "Bad Gateway" };
      }
      return { ok: true };
    });
    vi.stubGlobal("fetch", mock502);

    await expect(
      adapter.publishPost({ title: "Medium 502 Quarantined", fullMarkdown: "Ambiguous gateway failure test." }, { mode: "LIVE" as any })
    ).rejects.toMatchObject({ code: "RECONCILIATION_REQUIRED" });
    expect(postsOn502).toBe(1);
  });
});
