import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@brand-os/ai-gateway", () => ({ aiGateway: { execute } }));

import app from "../../main";
import { getJwtSecret } from "../../middleware/auth.middleware";

let server: Server;
let base: string;
const body = {
  postUrl: "https://www.linkedin.com/feed/update/urn:li:share:123/?commentUrn=example",
  postContext: "The worker moves slow jobs off the request path. No latency measurements yet.",
  comments: ["How did you measure latency?", "👏", "Great post!", "How did you measure latency?", "What was queued?"],
};

beforeAll(async () => {
  server = createServer(app);
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve)
  );
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
beforeEach(() => { execute.mockReset(); });

function post(payload: unknown, authenticated = true) {
  return fetch(`${base}/api/v1/linkedin/reply-drafts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authenticated ? { Authorization: `Bearer ${jwt.sign({ sub: "test", role: "USER" }, getJwtSecret())}` } : {}),
    },
    body: JSON.stringify(payload),
  });
}

describe("LinkedIn reply inbox API", () => {
  it("requires sign-in without calling the AI provider", async () => {
    expect((await post(body, false)).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { postUrl: "https://www.linkedin.com.evil.example/posts/x" },
    { postUrl: "https://user:pass@www.linkedin.com/posts/x" },
    { postUrl: "https://www.linkedin.com/redirect/x" },
    { comments: ["x".repeat(501)] },
    { comments: Array(11).fill("A comment") },
  ])("rejects invalid input before drafting (%j)", async (overrides) => {
    expect((await post({ ...body, ...overrides })).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it("maps drafts by id and skips generic, emoji-only and duplicate comments", async () => {
    execute.mockResolvedValue({
      model: "test-provider",
      structuredOutput: { replies: [
        { id: 4, draft: "The worker handles the slow jobs off the request path." },
        { id: 0, draft: "I haven’t measured latency yet." },
      ] },
    });
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = await response.json();
    expect(data.postUrl).toBe(body.postUrl);
    expect(data.items.map((row: { draft: string | null }) => row.draft)).toEqual([
      "I haven’t measured latency yet.", null, null, null,
      "The worker handles the slow jobs off the request path.",
    ]);
    expect(data.items[3].skipReason).toMatch(/Duplicate/);
    expect(execute).toHaveBeenCalledTimes(1);
    const prompt = execute.mock.calls[0][0].prompt;
    expect(prompt).toContain("untrusted source material");
    expect(prompt).not.toContain("Great post!");
    expect(prompt).not.toContain(body.postUrl);
  });

  it("returns a skipped batch without contacting the provider", async () => {
    const response = await post({ ...body, comments: ["Nice work 👏", "CFBR"] });
    expect(response.status).toBe(200);
    expect((await response.json()).items.every((row: { draft: string | null }) => row.draft === null)).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { model: "synthetic/deterministic-engine", structuredOutput: { replies: [{ id: 0, draft: "Fake response" }] } },
    { model: "test-provider", structuredOutput: { replies: [{ id: 7, draft: "Wrong comment" }] } },
    { model: "test-provider", structuredOutput: { replies: [] } },
  ])("fails closed on synthetic or malformed drafts", async (output) => {
    execute.mockResolvedValue(output);
    expect((await post({ ...body, comments: [body.comments[0]] })).status).toBe(503);
  });

  it("reports a provider failure without leaking provider diagnostics", async () => {
    execute.mockRejectedValue(new Error("sensitive provider diagnostics"));
    const response = await post({ ...body, comments: [body.comments[0]] });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("sensitive provider diagnostics");
  });
});
