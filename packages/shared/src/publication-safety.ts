import crypto from "crypto";

// ============================================================
// PUBLICATION STATE MACHINE & CHANNEL STATUSES
// ============================================================

export const PublicationState = {
  DRAFT: "DRAFT",
  VALIDATING: "VALIDATING",
  REJECTED: "REJECTED",
  APPROVED: "APPROVED",
  RESERVED: "RESERVED",
  PUBLISHING: "PUBLISHING",
  PUBLISHED: "PUBLISHED",
  PARTIALLY_COMPLETED: "PARTIALLY_COMPLETED",
  FAILED_RETRYABLE: "FAILED_RETRYABLE",
  FAILED_PERMANENT: "FAILED_PERMANENT",
  SKIPPED_DUPLICATE: "SKIPPED_DUPLICATE",
  SKIPPED_ALREADY_PUBLISHED: "SKIPPED_ALREADY_PUBLISHED",
  UNKNOWN_OUTCOME: "UNKNOWN_OUTCOME",
  RECONCILIATION_REQUIRED: "RECONCILIATION_REQUIRED",
} as const;

export type PublicationState = (typeof PublicationState)[keyof typeof PublicationState];

export type ChannelStepStatus =
  | "NOT_APPLICABLE"
  | "PENDING"
  | "RESERVED"
  | "PUBLISHED"
  | "FAILED_RETRYABLE"
  | "FAILED_PERMANENT"
  | "SKIPPED_DUPLICATE"
  | "SKIPPED_ALREADY_PUBLISHED"
  | "UNKNOWN_OUTCOME"
  | "RECONCILIATION_REQUIRED";

export type SideEffectStepStatus = "NOT_APPLICABLE" | "PENDING" | "SUCCESS" | "FAILED" | "SKIPPED";

export interface SubOperationStatuses {
  linkedin: ChannelStepStatus;
  medium: ChannelStepStatus;
  devto: ChannelStepStatus;
  historyPersistence: SideEffectStepStatus;
  imageUpload: SideEffectStepStatus;
  analyticsCollection: SideEffectStepStatus;
  emailNotification: SideEffectStepStatus;
  telegramNotification: SideEffectStepStatus;
  commentProcessing: SideEffectStepStatus;
}

export type PublicationAggregateOutcome =
  | "PUBLISHED"
  | "PUBLISHED_WITH_NOTIFICATION_WARNING"
  | "PUBLISHED_WITH_PARTIAL_WARNING"
  | "SKIPPED_DUPLICATE"
  | "SKIPPED_ALREADY_PUBLISHED"
  | "REJECTED"
  | "NO_POST_TODAY"
  | "RECONCILIATION_REQUIRED"
  | "UNKNOWN_OUTCOME"
  | "FAILED_RETRYABLE"
  | "FAILED_PERMANENT";

export function createDefaultSubStatuses(): SubOperationStatuses {
  return {
    linkedin: "NOT_APPLICABLE",
    medium: "NOT_APPLICABLE",
    devto: "NOT_APPLICABLE",
    historyPersistence: "PENDING",
    imageUpload: "NOT_APPLICABLE",
    analyticsCollection: "PENDING",
    emailNotification: "NOT_APPLICABLE",
    telegramNotification: "PENDING",
    commentProcessing: "NOT_APPLICABLE",
  };
}

export function deriveAggregateOutcome(
  primaryPlatform: "LINKEDIN" | "MEDIUM" | "DEVTO",
  state: PublicationState,
  statuses: SubOperationStatuses
): PublicationAggregateOutcome {
  if (state === PublicationState.RECONCILIATION_REQUIRED) return "RECONCILIATION_REQUIRED";
  if (state === PublicationState.UNKNOWN_OUTCOME) return "UNKNOWN_OUTCOME";
  if (state === PublicationState.SKIPPED_DUPLICATE) return "SKIPPED_DUPLICATE";
  if (state === PublicationState.SKIPPED_ALREADY_PUBLISHED) return "SKIPPED_ALREADY_PUBLISHED";
  if (state === PublicationState.REJECTED) return "REJECTED";
  if (state === PublicationState.FAILED_RETRYABLE) return "FAILED_RETRYABLE";
  if (state === PublicationState.FAILED_PERMANENT) return "FAILED_PERMANENT";

  const primaryKey = primaryPlatform.toLowerCase() as "linkedin" | "medium" | "devto";
  if (statuses[primaryKey] === "PUBLISHED") {
    const notificationFailed =
      statuses.emailNotification === "FAILED" || statuses.telegramNotification === "FAILED";
    const secondaryOrSideEffectFailed =
      statuses.historyPersistence === "FAILED" ||
      statuses.analyticsCollection === "FAILED" ||
      statuses.imageUpload === "FAILED" ||
      statuses.medium === "FAILED_RETRYABLE" ||
      statuses.medium === "FAILED_PERMANENT" ||
      statuses.devto === "FAILED_RETRYABLE" ||
      statuses.devto === "FAILED_PERMANENT";

    if (notificationFailed && !secondaryOrSideEffectFailed) {
      return "PUBLISHED_WITH_NOTIFICATION_WARNING";
    }
    if (notificationFailed || secondaryOrSideEffectFailed) {
      return "PUBLISHED_WITH_PARTIAL_WARNING";
    }
    return "PUBLISHED";
  }

  return "FAILED_RETRYABLE";
}

// ============================================================
// STRUCTURED LOGGING & SECRET REDACTION
// ============================================================

const SECRET_ENV_KEYS = [
  "LINKEDIN_ACCESS_TOKEN",
  "LINKEDIN_CLIENT_SECRET",
  "LINKEDIN_REFRESH_TOKEN",
  "MEDIUM_INTEGRATION_TOKEN",
  "DEVTO_API_KEY",
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "NVIDIA_NIM_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "RESEND_API_KEY",
  "TELEGRAM_BOT_TOKEN",
  "JWT_SECRET",
  "DATABASE_URL",
  "REDIS_URL",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "CRON_SECRET",
];

export function hashAccountIdentifier(accountId: string): string {
  const clean = (accountId || "default").trim();
  return crypto.createHash("sha256").update(clean).digest("hex").slice(0, 12);
}

export function redactSecrets(input: unknown, env: NodeJS.ProcessEnv = process.env): string {
  let raw = typeof input === "string" ? input : JSON.stringify(input ?? "");
  if (!raw) return "";

  // Redact explicit configured env secret values when length >= 8
  for (const key of SECRET_ENV_KEYS) {
    const val = env[key];
    if (val && val.trim().length >= 8) {
      raw = raw.split(val.trim()).join(`[REDACTED:${key}]`);
    }
  }

  // Pattern-based redaction for tokens, URLs with credentials, headers, cookies
  raw = raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/(Authorization|x-api-key|api-key|Set-Cookie|Cookie)\s*[:=]\s*["']?[^\s"',}]+["']?/gi, "$1=[REDACTED]")
    .replace(/(postgres(?:ql)?|redis(?:s)?|mongodb(?:\+srv)?):\/\/[^:\s/@]+:[^@\s/@]+@/gi, "$1://[REDACTED_CREDENTIALS]@")
    .replace(/\b(AQ[A-Za-z0-9_-]{30,}|sk-[A-Za-z0-9_-]{20,}|re_[A-Za-z0-9_-]{16,}|gh[ps]_[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{25,})\b/g, "[REDACTED_SECRET]");

  return raw;
}

export interface StructuredPublicationLog {
  timestamp: string;
  correlationId: string;
  pipelineId?: string;
  publicationId?: string;
  executionId?: string;
  platform?: string;
  accountHash?: string;
  contentHash?: string;
  scheduleSlot?: string;
  stage: string;
  status: string;
  errorCategory?: string;
  retryCount?: number;
  message?: string;
  [extra: string]: unknown;
}

export function formatStructuredLog(entry: Omit<StructuredPublicationLog, "timestamp">): string {
  const cleanEntry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    ...entry,
  };
  if (typeof cleanEntry.message === "string") {
    cleanEntry.message = redactSecrets(cleanEntry.message);
  }
  return redactSecrets(JSON.stringify(cleanEntry));
}

export function logStructuredEvent(entry: Omit<StructuredPublicationLog, "timestamp">): void {
  const serialized = formatStructuredLog(entry);
  console.log(`[BRANDOS_EVENT] ${serialized}`);
}

// ============================================================
// TIMEZONE & SCHEDULE SLOT HELPERS (IST LOCAL / UTC STORED)
// ============================================================

export function getLocalDateInTimezone(date: Date = new Date(), timeZone: string = "Asia/Kolkata"): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to IST manual offset (+05:30)
  }
  const shifted = new Date(date.getTime() + 330 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export function buildScheduleSlotKey(
  date: Date = new Date(),
  slotKind: string = "daily",
  timeZone: string = process.env.CONTENT_TIMEZONE || "Asia/Kolkata"
): { publicationDate: string; scheduleSlot: string; timezone: string } {
  const publicationDate = getLocalDateInTimezone(date, timeZone);
  return {
    publicationDate,
    scheduleSlot: `${timeZone}:${publicationDate}:${slotKind}`,
    timezone: timeZone,
  };
}

// ============================================================
// CONTENT NORMALIZATION & FINGERPRINTING (LAYERS 1-3, 5)
// ============================================================

export interface ContentFingerprints {
  exactContentHash: string;
  normalizedContentHash: string;
  semanticFingerprint: string;
  simHash: string;
  normalizedText: string;
  technicalSignature: string;
  canonicalUrls: string[];
}

export function stripTrackingParamsFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const trackingKeys = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "ref",
      "fbclid",
      "gclid",
      "mc_cid",
      "mc_eid",
      "si",
      "trk",
      "lipi",
    ];
    for (const k of trackingKeys) {
      parsed.searchParams.delete(k);
    }
    const qs = parsed.searchParams.toString();
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${qs ? `?${qs}` : ""}`.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function extractCanonicalUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>\]"']+/gi) || [];
  return Array.from(new Set(matches.map(stripTrackingParamsFromUrl)));
}

/**
 * Technical signature preserves version numbers, code blocks, mathematical operators,
 * project names, and distinct technical identifiers so genuinely different technical posts
 * remain distinguishable even with similar framing.
 */
export function extractTechnicalSignature(text: string): string {
  const normalized = text.normalize("NFKC");
  const versions = (normalized.match(/\bv?\d+(?:\.\d+){1,3}\b/g) || []).map((v) => v.toLowerCase());
  const codeTokens = (normalized.match(/`[^`]+`/g) || []).map((c) => c.toLowerCase().trim());
  const bigO = (normalized.match(/\bO\([^)]+\)/gi) || []).map((o) => o.toLowerCase().replace(/\s+/g, ""));
  const urls = extractCanonicalUrls(normalized).filter((u) => !u.includes("lnkd.in/") && u !== "https://example.org");
  return Array.from(new Set([...versions, ...codeTokens, ...bigO, ...urls])).sort().join("|");
}

/**
 * Normalize text for duplicate detection while preserving technical identifiers, numbers,
 * and version strings inside the core prose. Removes formatting noise, trailing hashtag
 * permutations, tracking URLs, standalone short-links, emojis, and excess whitespace.
 */
export function normalizeContentText(text: string): string {
  if (!text) return "";
  const canonical = text
    .normalize("NFKC")
    // Strip/normalize URLs & hashtags BEFORE markdown punctuation stripping (`*_~`) so underscores inside URLs (utm_source) stay intact
    .replace(/https?:\/\/[^\s)>\]"']+/gi, (match) => {
      const cleaned = stripTrackingParamsFromUrl(match);
      if (cleaned.includes("lnkd.in/") || cleaned === "https://example.org") return " ";
      return " ";
    })
    // Remove hashtags (#Tag) so reordering or swapping hashtags alone never bypasses dedup
    .replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, " ")
    // Normalize code markers minimally while preserving inner tokens
    .replace(/```[a-zA-Z0-9_-]*\n?/g, " ")
    .replace(/```/g, " ")
    .replace(/[`*_~]/g, " ")
    .toLowerCase()
    // Keep letters, digits, and dots inside versions cleanly by normalizing punctuation to spaces
    .replace(/(\d)\.(\d)/g, "$1dot$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(\d+)dot(\d+)\b/g, "$1.$2")
    .replace(/\s+/g, " ")
    .trim();
  return canonical;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function tokenizeSignificantWords(text: string): string[] {
  return normalizeContentText(text)
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function computeWordShingles(words: string[], k: number = 3): Set<string> {
  const shingles = new Set<string>();
  if (words.length < k) {
    if (words.length > 0) shingles.add(words.join(" "));
    return shingles;
  }
  for (let i = 0; i <= words.length - k; i++) {
    shingles.add(words.slice(i, i + k).join(" "));
  }
  return shingles;
}

export function computeSimHash64(text: string): string {
  const words = tokenizeSignificantWords(text);
  const bits = new Array<number>(64).fill(0);
  for (const w of words) {
    const hash = crypto.createHash("sha256").update(w).digest();
    for (let i = 0; i < 64; i++) {
      const byteIdx = Math.floor(i / 8);
      const bitIdx = i % 8;
      const isSet = (hash[byteIdx] & (1 << bitIdx)) !== 0;
      bits[i] += isSet ? 1 : -1;
    }
  }
  let hex = "";
  for (let nibble = 0; nibble < 16; nibble++) {
    let val = 0;
    for (let b = 0; b < 4; b++) {
      if (bits[nibble * 4 + b] > 0) val |= 1 << b;
    }
    hex += val.toString(16);
  }
  return hex;
}

export function computeContentFingerprints(text: string): ContentFingerprints {
  const cleanExact = (text || "").replace(/\r\n/g, "\n").trim();
  const normalizedText = normalizeContentText(cleanExact);
  const technicalSignature = extractTechnicalSignature(cleanExact);
  const simHash = computeSimHash64(cleanExact);
  const semanticSeed = Array.from(new Set(tokenizeSignificantWords(cleanExact))).sort().join(" ");
  return {
    exactContentHash: sha256Hex(cleanExact),
    normalizedContentHash: sha256Hex(`${normalizedText}::${technicalSignature}`),
    semanticFingerprint: sha256Hex(semanticSeed || normalizedText),
    simHash,
    normalizedText,
    technicalSignature,
    canonicalUrls: extractCanonicalUrls(cleanExact),
  };
}

export function computeNearDuplicateSimilarity(textA: string, textB: string): {
  exactNormalizedMatch: boolean;
  tokenJaccard: number;
  shingleJaccard: number;
  cosineSimilarity: number;
  maxSimilarity: number;
  weightedSimilarity: number;
} {
  const normA = normalizeContentText(textA);
  const normB = normalizeContentText(textB);
  const sigA = extractTechnicalSignature(textA);
  const sigB = extractTechnicalSignature(textB);
  const exactNormalizedMatch = Boolean(normA && normA === normB && sigA === sigB);

  const wordsA = tokenizeSignificantWords(textA);
  const wordsB = tokenizeSignificantWords(textB);
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);

  let intersection = 0;
  for (const w of setA) {
    if (setB.has(w)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  const tokenJaccard = union === 0 ? 0 : intersection / union;

  const shinglesA = computeWordShingles(wordsA, 3);
  const shinglesB = computeWordShingles(wordsB, 3);
  let shingleInter = 0;
  for (const s of shinglesA) {
    if (shinglesB.has(s)) shingleInter++;
  }
  const shingleUnion = new Set([...shinglesA, ...shinglesB]).size;
  const shingleJaccard = shingleUnion === 0 ? 0 : shingleInter / shingleUnion;

  // Term-frequency cosine similarity
  const freqA = new Map<string, number>();
  const freqB = new Map<string, number>();
  for (const w of wordsA) freqA.set(w, (freqA.get(w) || 0) + 1);
  for (const w of wordsB) freqB.set(w, (freqB.get(w) || 0) + 1);
  const vocab = new Set([...freqA.keys(), ...freqB.keys()]);
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const t of vocab) {
    const a = freqA.get(t) || 0;
    const b = freqB.get(t) || 0;
    dot += a * b;
    magA += a * a;
    magB += b * b;
  }
  const cosineSimilarity = magA === 0 || magB === 0 ? 0 : dot / (Math.sqrt(magA) * Math.sqrt(magB));

  const weightedSimilarity = Number((tokenJaccard * 0.35 + shingleJaccard * 0.20 + cosineSimilarity * 0.45).toFixed(4));
  const maxSimilarity = Number(Math.max(tokenJaccard, shingleJaccard, cosineSimilarity).toFixed(4));

  return {
    exactNormalizedMatch,
    tokenJaccard: Number(tokenJaccard.toFixed(4)),
    shingleJaccard: Number(shingleJaccard.toFixed(4)),
    cosineSimilarity: Number(cosineSimilarity.toFixed(4)),
    maxSimilarity,
    weightedSimilarity,
  };
}

// ============================================================
// LAYER 5: INTERNAL SENTENCE, PARAGRAPH & BULLET DUPLICATION
// ============================================================

export interface InternalDuplicationIssue {
  type: "REPEATED_SENTENCE" | "REPEATED_PARAGRAPH" | "REPEATED_BULLET" | "NEAR_IDENTICAL_SENTENCE" | "REPEATED_INTRO_CONCLUSION" | "REPEATED_HEADING";
  detail: string;
}

export function detectInternalContentDuplication(text: string): InternalDuplicationIssue[] {
  const issues: InternalDuplicationIssue[] = [];
  if (!text || !text.trim()) return issues;

  // Strip fenced code blocks so legitimate repeated syntax lines inside code do not trigger false positives
  const proseOnly = text.replace(/```[\s\S]*?```/g, "\n");

  // 1. Repeated paragraphs (>= 35 normalized chars)
  const paragraphs = proseOnly
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const seenParagraphs = new Set<string>();
  for (const p of paragraphs) {
    const normP = normalizeContentText(p);
    if (normP.length < 35) continue;
    if (seenParagraphs.has(normP)) {
      issues.push({ type: "REPEATED_PARAGRAPH", detail: `Repeated paragraph detected: "${p.slice(0, 70)}..."` });
    }
    seenParagraphs.add(normP);
  }

  // 2. Repeated sentences & near-identical sentences
  const sentences = proseOnly
    .split(/\n+|[.!?]+(?:\s+|$)/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const seenSentences: Array<{ raw: string; norm: string }> = [];
  for (const raw of sentences) {
    // Ignore short labels or standalone headings <= 4 words without verb context
    const norm = normalizeContentText(raw);
    if (norm.length < 28) continue;
    const isExactDup = seenSentences.some((s) => s.norm === norm);
    if (isExactDup) {
      issues.push({ type: "REPEATED_SENTENCE", detail: `Repeated sentence in post: "${raw.slice(0, 80)}"` });
      continue;
    }
    if (norm.length >= 45) {
      const near = seenSentences.find((s) => {
        if (s.norm.length < 45) return false;
        const sim = computeNearDuplicateSimilarity(s.raw, raw);
        return sim.tokenJaccard >= 0.85 && sim.cosineSimilarity >= 0.85;
      });
      if (near) {
        issues.push({
          type: "NEAR_IDENTICAL_SENTENCE",
          detail: `Near-identical sentences inside same post: "${raw.slice(0, 60)}"`,
        });
      }
    }
    seenSentences.push({ raw, norm });
  }

  // 3. Duplicate bullet points
  const bullets = proseOnly
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(?:•|-|\*|\d+[.)])\s+/.test(l));
  const seenBullets = new Set<string>();
  for (const b of bullets) {
    const normB = normalizeContentText(b.replace(/^(?:•|-|\*|\d+[.)])\s+/, ""));
    if (normB.length < 20) continue;
    if (seenBullets.has(normB)) {
      issues.push({ type: "REPEATED_BULLET", detail: `Duplicate bullet point: "${b.slice(0, 60)}"` });
    }
    seenBullets.add(normB);
  }

  // 4. Repeated Markdown headings
  const headings = proseOnly
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^#{1,4}\s+/.test(l));
  const seenHeadings = new Set<string>();
  for (const h of headings) {
    const normH = normalizeContentText(h.replace(/^#{1,4}\s+/, ""));
    if (!normH) continue;
    if (seenHeadings.has(normH)) {
      issues.push({ type: "REPEATED_HEADING", detail: `Repeated heading: "${h.slice(0, 60)}"` });
    }
    seenHeadings.add(normH);
  }

  // 5. Repeated intro & conclusion
  if (paragraphs.length >= 3) {
    const first = paragraphs[0];
    const last = paragraphs.find((_, idx) => idx === paragraphs.length - 1) || "";
    const sim = computeNearDuplicateSimilarity(first, last);
    if (normMinLen(first, last) >= 40 && (sim.exactNormalizedMatch || sim.cosineSimilarity >= 0.88)) {
      issues.push({ type: "REPEATED_INTRO_CONCLUSION", detail: "Introduction and conclusion repeat the same phrasing." });
    }
  }

  return issues;
}

function normMinLen(a: string, b: string): number {
  return Math.min(normalizeContentText(a).length, normalizeContentText(b).length);
}

// ============================================================
// PHASE 7 & 8: IDENTITY, BOILERPLATE & EVIDENCE VALIDATOR
// ============================================================

export interface ContentQualityViolation {
  code:
    | "EMPTY_CONTENT"
    | "MALFORMED_JSON_LEAK"
    | "REPEATED_INTERNAL_CONTENT"
    | "BANNED_BOILERPLATE"
    | "UNSUPPORTED_METRIC_CLAIM"
    | "UNSUPPORTED_EMPLOYMENT_CLAIM"
    | "REPETITIVE_TEMPLATE_PHRASE";
  message: string;
  matchedText?: string;
}

export interface ContentQualityValidationOptions {
  verifiedEvidenceTexts?: string[];
  allowHypotheticalNumbers?: boolean;
  strictBoilerplate?: boolean;
}

export const BANNED_BOILERPLATE_PHRASES: RegExp[] = [
  /added operational overhead in exchange for fault isolation/i,
  /the real payoff(?: in [^\n.]+)? isn'?t the(?: api)? syntax/i,
  /our [^\n.]+ integration test suite was completely green\.?\s*\n*\s*the workflow still failed under real load/i,
  /black-box ai workflows fail user trust/i,
  /in today's rapidly evolving/i,
  /in the ever-changing world of/i,
  /in the modern digital landscape/i,
  /as technology continues to evolve/i,
  /how does your team handle(?: the [^\n?]+)? trade-?off under production load\?/i,
  /what do you think\?\s*$|agree or disagree\?\s*$|drop your thoughts below/i,
];

const UNSUPPORTED_METRIC_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?%\s*(?:faster|quicker|speedup|reduction|less|fewer|lower|higher|improvement|improved|boost|gain|saved|increase|decrease|latency|re-?renders?|sprint|cost|overhead|memory|cpu|error)\b/i,
  /\b(?:reduced|cut|saved|improved|lowered|increased|boosted|delivered)\s+(?:[^\n.]{0,35}\s+)?(?:by\s+)?\d+(?:\.\d+)?%/i,
  /\bsub-?\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds?)\b/i,
  /\b\d+(?:\.\d+)?x\s+(?:faster|throughput|speedup|improvement)\b/i,
  /\b(?:p99|p95|latency)\s+(?:of|spikes of|dropped from|from)\s+\d+(?:\.\d+)?\s*(?:ms|s)\b/i,
  /\b\d+[kKmM]\+?\s*(?:concurrent users|daily active users|monthly users|requests\/sec|rps|req\/s|engineers on our team)\b/i,
  /\bsaved\s+\$[\d,]+/i,
];

const PERSONAL_PROJECT_NAMES = [
  "taskflow",
  "emi management",
  "loan intelligence",
  "hrms",
  "face recognition hrms",
  "ai code reviewer",
  "ai code review",
  "ai mock interview",
  "carrier-os",
  "career os",
  "brandos",
  "brand os",
  "streamify",
];

/**
 * Validates identity truthfulness, employer project separation, absence of
 * unsubstantiated metrics, boilerplate suppression, and intra-post uniqueness.
 */
export function validateTechnicalContentQuality(
  text: string,
  options: ContentQualityValidationOptions = {}
): { passed: boolean; violations: ContentQualityViolation[] } {
  const violations: ContentQualityViolation[] = [];
  const raw = (text || "").trim();

  if (!raw) {
    violations.push({ code: "EMPTY_CONTENT", message: "Generated content is empty." });
    return { passed: false, violations };
  }

  // Reject unparsed JSON payloads leaking directly into post body
  if (/^\s*[\[{]/.test(raw) && (raw.includes('"fullText"') || raw.includes('"hook"') || raw.includes('"situation"'))) {
    violations.push({ code: "MALFORMED_JSON_LEAK", message: "Raw JSON structure leaked into rendered post content." });
  }

  // Intra-post repetition
  for (const dup of detectInternalContentDuplication(raw)) {
    violations.push({ code: "REPEATED_INTERNAL_CONTENT", message: dup.detail });
  }

  // Banned boilerplate / stock openings
  for (const pattern of BANNED_BOILERPLATE_PHRASES) {
    const match = raw.match(pattern);
    if (match) {
      violations.push({
        code: "BANNED_BOILERPLATE",
        message: `Replace generic boilerplate phrase with a concrete project observation: "${match[0]}".`,
        matchedText: match[0],
      });
    }
  }

  // Employment identity rules:
  // - Innotrat Labs: June 2025 - November 2026 (past employment, never "currently working at Innotrat Labs")
  // - Only InnoIDE is an Innotrat Labs professional project; personal projects cannot be attributed to employers.
  if (/(?:currently|presently|now)\s+(?:work(?:ing)?|employed|full stack developer)\s+at\s+innotrat/i.test(raw)) {
    violations.push({
      code: "UNSUPPORTED_EMPLOYMENT_CLAIM",
      message: "Must not describe Dinesh Kumar as currently employed at Innotrat Labs (role was June 2025 - November 2026).",
    });
  }

  const lower = raw.toLowerCase();
  const sentences = raw.split(/\n+|[.!?]+(?:\s+|$)/);
  for (const sent of sentences) {
    const sl = sent.toLowerCase();
    const mentionsEmployer = sl.includes("innotrat") || sl.includes("neelan oxysoft");
    if (mentionsEmployer) {
      const attributedPersonal = PERSONAL_PROJECT_NAMES.find((proj) => sl.includes(proj));
      if (attributedPersonal) {
        violations.push({
          code: "UNSUPPORTED_EMPLOYMENT_CLAIM",
          message: `Personal project "${attributedPersonal}" must not be attributed to former employers (Innotrat Labs or Neelan Oxysoft).`,
          matchedText: sent.trim(),
        });
      }
      if (sl.includes("neelan oxysoft") && sl.includes("innoide")) {
        violations.push({
          code: "UNSUPPORTED_EMPLOYMENT_CLAIM",
          message: "InnoIDE is an Innotrat Labs project, not Neelan Oxysoft.",
          matchedText: sent.trim(),
        });
      }
    }
  }

  // Unsupported performance / adoption / scale claims unless verified explicitly
  const evidenceCorpus = (options.verifiedEvidenceTexts || []).join("\n").toLowerCase();
  for (const sent of sentences) {
    const trimmed = sent.trim();
    if (!trimmed) continue;
    const isExplicitlyHypothetical = /\b(?:hypothetical|for example|suppose|example scenario|synthetic benchmark|illustrative)\b/i.test(trimmed);
    if (options.allowHypotheticalNumbers && isExplicitlyHypothetical) continue;

    for (const pattern of UNSUPPORTED_METRIC_PATTERNS) {
      const m = trimmed.match(pattern);
      if (m) {
        const token = m[0].toLowerCase();
        const isBackedByEvidence = Boolean(evidenceCorpus && evidenceCorpus.includes(token));
        if (!isBackedByEvidence) {
          violations.push({
            code: "UNSUPPORTED_METRIC_CLAIM",
            message: `Unverified quantitative/performance claim detected ("${m[0]}"). Replace with qualitative engineering observation backed by real code/implementation.`,
            matchedText: m[0],
          });
        }
      }
    }
  }

  // Team size claims (>1 person "our 10-person team", "50+ engineers")
  const teamMatch = raw.match(/\b(?:our\s+\d+\+?-?(?:person|member|engineer|developer)\s+team|\d+\+\s+engineers)\b/i);
  if (teamMatch && !(evidenceCorpus && evidenceCorpus.includes(teamMatch[0].toLowerCase()))) {
    violations.push({
      code: "UNSUPPORTED_EMPLOYMENT_CLAIM",
      message: `Unsupported team size claim detected: "${teamMatch[0]}".`,
      matchedText: teamMatch[0],
    });
  }

  // Unused var guard for lower
  void lower;

  return {
    passed: violations.length === 0,
    violations,
  };
}

/**
 * Strips known unsupported metric modifiers so fallback/rewritten content preserves technical substance cleanly.
 */
export function sanitizeUnsupportedClaims(text: string): string {
  return text
    .replace(/\bdelivering\s+sub-?\d+(?:\.\d+)?\s*(?:ms|s|seconds?)\b/gi, "delivering responsive")
    .replace(/\bsub-?\d+(?:\.\d+)?\s*(?:ms|s|seconds?)\b/gi, "responsive")
    .replace(/\b\d+(?:\.\d+)?%\s*(?:faster|reduction|less|lower|higher|improvement)\b/gi, "measurable improvement in")
    .replace(/,\s*cutting component re-renders by \d+% and improving load speed by \d+%/gi, " with predictable state management and memoized component boundaries")
    .replace(/Saved \d+% sprint planning time/gi, "Automated sprint ticket generation")
    .replace(/Delivered \d+% faster financial query resolution/gi, "Automated source-grounded financial document queries")
    .trim();
}
