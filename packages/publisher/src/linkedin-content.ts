import {
  computeContentFingerprints,
  computeNearDuplicateSimilarity,
  detectInternalContentDuplication,
  normalizeContentText,
  validateTechnicalContentQuality,
} from "@brand-os/shared";
import type { ContentQualityValidationOptions } from "@brand-os/shared";

// Preserved & upgraded from BrandOS-LinkedIn.patch.
// Runs on final rendered text across scheduled, manual, fallback, retried, and forced runs.
export function normalize(text: string): string {
  return normalizeContentText(text);
}

export interface LinkedInContentCheckOptions extends ContentQualityValidationOptions {
  enforceEvidenceValidation?: boolean;
  enforceNearDuplicateCheck?: boolean;
  nearDuplicateRejectThreshold?: number;
  nearDuplicateReviewThreshold?: number;
}

export interface LinkedInContentEvaluation {
  passed: boolean;
  rejectionReasons: string[];
  warningReasons: string[];
  exactHash: string;
  normalizedHash: string;
  semanticFingerprint: string;
  maxSimilarity: number;
  matchedHistoricalText?: string;
}

/**
 * Evaluates final LinkedIn post text and returns structured duplicate & quality diagnostics.
 */
export function evaluateLinkedInContent(
  text: string,
  previous: readonly string[],
  options: LinkedInContentCheckOptions = {}
): LinkedInContentEvaluation {
  const rejectionReasons: string[] = [];
  const warningReasons: string[] = [];
  const raw = (text || "").trim();
  const fingerprints = computeContentFingerprints(raw);

  if (!raw) {
    rejectionReasons.push("LinkedIn post content is empty.");
    return {
      passed: false,
      rejectionReasons,
      warningReasons,
      exactHash: fingerprints.exactContentHash,
      normalizedHash: fingerprints.normalizedContentHash,
      semanticFingerprint: fingerprints.semanticFingerprint,
      maxSimilarity: 0,
    };
  }

  // Layer 1 & 2: Exact + normalized duplicate check (preserving meaningful versions/tech identifiers)
  let maxSimilarity = 0;
  let matchedHistoricalText: string | undefined;

  const rejectThreshold = options.nearDuplicateRejectThreshold ?? 0.90;
  const reviewThreshold = options.nearDuplicateReviewThreshold ?? 0.75;

  for (const oldText of previous) {
    if (!oldText || !oldText.trim()) continue;
    const oldFp = computeContentFingerprints(oldText);
    const sim = computeNearDuplicateSimilarity(raw, oldText);

    if (oldFp.exactContentHash === fingerprints.exactContentHash || sim.exactNormalizedMatch) {
      rejectionReasons.push("LinkedIn post already in history. Review prior activity before publishing.");
      return {
        passed: false,
        rejectionReasons,
        warningReasons,
        exactHash: fingerprints.exactContentHash,
        normalizedHash: fingerprints.normalizedContentHash,
        semanticFingerprint: fingerprints.semanticFingerprint,
        maxSimilarity: 1,
        matchedHistoricalText: oldText.slice(0, 120),
      };
    }

    // Also inspect paragraph-level reuse (catches swapping only the hook on an identical body)
    const curParagraphs = raw.split(/\n\s*\n+/).map((p) => normalizeContentText(p)).filter((p) => p.length >= 60);
    const oldParagraphs = new Set(oldText.split(/\n\s*\n+/).map((p) => normalizeContentText(p)).filter((p) => p.length >= 60));
    const hasSharedBodyParagraph = curParagraphs.some((p) => oldParagraphs.has(p));

    const effectiveSim = hasSharedBodyParagraph
      ? Math.max(sim.weightedSimilarity, sim.cosineSimilarity, 0.82)
      : Math.max(sim.weightedSimilarity, sim.cosineSimilarity * 0.92);

    if (effectiveSim > maxSimilarity) {
      maxSimilarity = Number(effectiveSim.toFixed(4));
      matchedHistoricalText = oldText.slice(0, 120);
    }

    if (options.enforceNearDuplicateCheck !== false && raw.length >= 120 && oldText.length >= 120) {
      if (effectiveSim >= rejectThreshold) {
        rejectionReasons.push(
          `LinkedIn post already matches prior post closely (similarity ${effectiveSim.toFixed(2)} >= ${rejectThreshold}).`
        );
      } else if (effectiveSim >= reviewThreshold) {
        warningReasons.push(
          `Near-duplicate similarity detected (${effectiveSim.toFixed(2)} in review band ${reviewThreshold}-${rejectThreshold}). Regenerate with distinct angle.`
        );
      }
    }
  }

  // Layer 5: Internal sentence, paragraph, bullet & heading duplication
  const internalDups = detectInternalContentDuplication(raw);
  for (const dup of internalDups) {
    if (dup.type === "REPEATED_SENTENCE" || dup.type === "NEAR_IDENTICAL_SENTENCE") {
      rejectionReasons.push("Repeated sentence in LinkedIn post. Revise the draft.");
    } else {
      rejectionReasons.push(dup.detail);
    }
  }

  // Known recurring boilerplate + optional full evidence/employment check
  const qualityResult = validateTechnicalContentQuality(raw, {
    verifiedEvidenceTexts: options.verifiedEvidenceTexts,
    allowHypotheticalNumbers: options.allowHypotheticalNumbers ?? true,
    strictBoilerplate: true,
  });

  for (const v of qualityResult.violations) {
    if (v.code === "BANNED_BOILERPLATE") {
      rejectionReasons.push("Replace the boilerplate trade-off or repetitive cliché with a project-specific example.");
    } else if (v.code === "MALFORMED_JSON_LEAK" || v.code === "EMPTY_CONTENT") {
      rejectionReasons.push(v.message);
    } else if (options.enforceEvidenceValidation) {
      rejectionReasons.push(v.message);
    }
  }

  return {
    passed: rejectionReasons.length === 0,
    rejectionReasons: Array.from(new Set(rejectionReasons)),
    warningReasons: Array.from(new Set(warningReasons)),
    exactHash: fingerprints.exactContentHash,
    normalizedHash: fingerprints.normalizedContentHash,
    semanticFingerprint: fingerprints.semanticFingerprint,
    maxSimilarity,
    matchedHistoricalText,
  };
}

/**
 * Throws descriptive errors expected by BrandOS safety gates and regression tests.
 */
export function checkLinkedInText(
  text: string,
  previous: readonly string[],
  options: LinkedInContentCheckOptions = {}
): void {
  const result = evaluateLinkedInContent(text, previous, options);
  if (!result.passed) {
    throw new Error(result.rejectionReasons[0]);
  }
}
