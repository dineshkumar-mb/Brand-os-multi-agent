import { describe, it, expect, vi, beforeEach } from "vitest";
import { createClient } from "redis";
import { probeRedis } from "../redis-probe";
vi.mock("redis", () => ({ createClient: vi.fn() }));
const fake = () => ({
  isOpen: true, on: vi.fn(), connect: vi.fn().mockResolvedValue(undefined),
  ping: vi.fn().mockResolvedValue("PONG"), disconnect: vi.fn().mockResolvedValue(undefined),
});
describe("bounded Redis preflight", () => {
  beforeEach(() => vi.clearAllMocks());
  it("cleans up after successful PING", async () => {
    const c = fake(); vi.mocked(createClient).mockReturnValue(c as any);
    expect(await probeRedis("rediss://localhost")).toEqual({ success: true });
    expect(c.disconnect).toHaveBeenCalledOnce();
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ socket: { connectTimeout: 10000, reconnectStrategy: false } }));
  });
  it("bounds hung PING and cleans up", async () => {
    const c = fake(); c.ping.mockImplementation(() => new Promise(() => {})); vi.mocked(createClient).mockReturnValue(c as any);
    expect(await probeRedis("redis://localhost", 10)).toEqual({ success: false, reason: "TIMEOUT" });
    expect(c.disconnect).toHaveBeenCalledOnce();
  });
  it("handles hung connect and closes open client", async () => {
    const c = fake(); c.connect.mockImplementation(() => new Promise(() => {})); vi.mocked(createClient).mockReturnValue(c as any);
    expect(await probeRedis("redis://localhost", 10)).toEqual({ success: false, reason: "TIMEOUT" });
    expect(c.disconnect).toHaveBeenCalledOnce();
  });
  it("redacts credential-bearing exceptions", async () => {
    const c = fake(); c.connect.mockRejectedValue(new Error("WRONGPASS rediss://user:secret@host")); vi.mocked(createClient).mockReturnValue(c as any);
    expect(await probeRedis("rediss://user:secret@host")).toEqual({ success: false, reason: "AUTH_REJECTED" });
    expect(c.disconnect).toHaveBeenCalledOnce();
  });
  it("rejects malformed/missing urls", async () => {
    expect(await probeRedis(undefined)).toEqual({ success:false, reason:"MISSING_URL" });
    expect(await probeRedis("https://example.invalid")).toEqual({ success:false, reason:"INVALID_URL_SCHEME" });
    expect(createClient).not.toHaveBeenCalled();
  });
});
