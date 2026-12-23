import { describe, it, expect, beforeEach, vi } from "vitest";
import { PreflightService } from "../index";

// Mock the config module
vi.mock("@brand-os/config", () => ({
  loadConfig: vi.fn(() => ({
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://localhost:5432",
    REDIS_URL: "redis://localhost:6379",
    JWT_SECRET: "mock_jwt_secret",
  })),
}));

// Mock the database client
vi.mock("@brand-os/database", () => ({
  prisma: {
    $queryRaw: vi.fn().mockImplementation(async () => [{ 1: 1 }]),
  },
}));

// Mock the redis client
vi.mock("redis", () => ({
  createClient: vi.fn().mockImplementation(() => ({
    isOpen: true,
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(true),
    ping: vi.fn().mockResolvedValue("PONG"),
    disconnect: vi.fn().mockResolvedValue(true),
  })),
}));

describe("Preflight Health Check Service Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should successfully pass all health checks under normal mock conditions", async () => {
    const service = new PreflightService();
    const results = await service.run();

    expect(results).toBeDefined();
    expect(results.length).toBeGreaterThan(0);
    const envCheck = results.find(r => r.component === "Environment");
    expect(envCheck?.success).toBe(true);
    const dbCheck = results.find(r => r.component === "Database");
    expect(dbCheck?.success).toBe(true);
  });

  it("should handle database or redis failure gracefully in non-production environments", async () => {
    const { prisma } = await import("@brand-os/database");
    prisma.$queryRaw = vi.fn().mockRejectedValueOnce(new Error("Connection refused"));

    const service = new PreflightService();
    // Should NOT throw in 'test' / development environment since it's a warning only
    const results = await service.run();
    
    const dbCheck = results.find(r => r.component === "Database");
    expect(dbCheck?.success).toBe(false);
    expect(dbCheck?.error).toContain("Connection refused");
  });
  it("blocks production before contacting publishing platforms when Redis fails", async () => {
    const { loadConfig } = await import("@brand-os/config");
    const { createClient } = await import("redis");
    vi.mocked(loadConfig).mockReturnValueOnce({
      ...loadConfig(), NODE_ENV: "production", PUBLISH_MODE: "LIVE",
    });
    vi.mocked(createClient).mockReturnValueOnce({
      isOpen: true, on: vi.fn(), connect: vi.fn().mockRejectedValue(new Error("Redis connection timeout")),
      disconnect: vi.fn(), ping: vi.fn(),
    } as any);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await expect(new PreflightService().run()).rejects.toMatchObject({ code: "REDIS_UNAVAILABLE" });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("throws RESERVATION_STORAGE_UNAVAILABLE code on DB failure when PUBLISH_MODE is lowercase live", async () => {
    const { loadConfig } = await import("@brand-os/config");
    const { prisma } = await import("@brand-os/database");
    vi.mocked(loadConfig).mockReturnValueOnce({
      ...loadConfig(), NODE_ENV: "test", PUBLISH_MODE: "live",
    });
    prisma.$queryRaw = vi.fn().mockRejectedValueOnce(new Error("DB offline"));
    await expect(new PreflightService().run()).rejects.toMatchObject({
      code: "RESERVATION_STORAGE_UNAVAILABLE",
    });
  });

  it("blocks Redis failure when PUBLISH_MODE is lowercase live", async () => {
    const { loadConfig } = await import("@brand-os/config");
    const { createClient } = await import("redis");
    vi.mocked(loadConfig).mockReturnValueOnce({
      ...loadConfig(), NODE_ENV: "test", PUBLISH_MODE: "live",
    });
    vi.mocked(createClient).mockReturnValueOnce({
      isOpen: true, on: vi.fn(), connect: vi.fn().mockRejectedValue(new Error("Redis down")),
      disconnect: vi.fn(), ping: vi.fn(),
    } as any);
    await expect(new PreflightService().run()).rejects.toMatchObject({
      code: "REDIS_UNAVAILABLE",
    });
  });

});
