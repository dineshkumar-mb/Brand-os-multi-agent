import { createClient } from "redis";

export type RedisProbeResult = { success: true } | { success: false; reason: string };

// A single bounded connect + PING, without reconnect loops, offline queues or credential-bearing errors.
export async function probeRedis(url: string | undefined, timeoutMs = 10000): Promise<RedisProbeResult> {
  if (!url) return { success: false, reason: "MISSING_URL" };
  try {
    const parsed = new URL(url);
    if (!["redis:", "rediss:"].includes(parsed.protocol)) return { success: false, reason: "INVALID_URL_SCHEME" };
  } catch {
    return { success: false, reason: "INVALID_URL" };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let client: ReturnType<typeof createClient> | undefined;
  let reason = "CONNECTION_FAILED";
  try {
    client = createClient({
      url,
      socket: { connectTimeout: timeoutMs, reconnectStrategy: false },
      disableOfflineQueue: true,
    });
    client.on("error", () => {});
    const connection = client;
    await Promise.race([
      (async () => {
        await connection.connect();
        if (await connection.ping() !== "PONG") throw new Error("UNEXPECTED_PING");
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reason = "TIMEOUT"; reject(new Error("TIMEOUT")); }, timeoutMs);
      }),
    ]);
    return { success: true };
  } catch (error: unknown) {
    const err = error as { code?: string; message?: string };
    // Classify only; never emit a raw URL, Redis password, or error message.
    if (reason !== "TIMEOUT") {
      if (/timeout/i.test(err.message ?? "") || err.code === "ETIMEDOUT") reason = "TIMEOUT";
      else if (/WRONGPASS|NOAUTH|AUTH failed/i.test(err.message ?? "")) reason = "AUTH_REJECTED";
      else if (["ENOTFOUND", "EAI_AGAIN"].includes(err.code ?? "")) reason = "DNS_FAILED";
      else if (err.code === "ECONNREFUSED") reason = "CONNECTION_REFUSED";
      else if (err.code === "ECONNRESET") reason = "CONNECTION_RESET";
      else if (/TLS|CERT|SSL|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(err.code ?? "")) reason = "TLS_FAILED";
    }
    return { success: false, reason };
  } finally {
    if (timer) clearTimeout(timer);
    if (client?.isOpen) {
      try { await client.disconnect(); } catch { /* already closed */ }
    }
  }
}
