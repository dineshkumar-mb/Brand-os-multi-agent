import { HookType, Topic, DiscussionCtaType, StoryMode } from "@brand-os/shared";

export class HookEngine {
  /**
   * Shortens long multi-clause topic titles into a concise engineering subject
   * so hooks and CTAs stay readable under LinkedIn's 210-char mobile fold.
   */
  private shortenTitle(title: string, fallback: string): string {
    const stripped = title
      .replace(/^Day \d+:\s*/i, "")
      .replace(/:(.*)$/, "")
      .trim();
    if (stripped.length <= 42) {
      return stripped;
    }
    const parenMatch = stripped.match(/\(([^)]{2,18})\)/);
    if (
      parenMatch &&
      fallback &&
      !stripped.toLowerCase().startsWith(fallback.toLowerCase()) &&
      parenMatch[1].toLowerCase() !== fallback.toLowerCase()
    ) {
      return `${fallback} (${parenMatch[1]})`;
    }
    if (fallback && fallback.length >= 2 && fallback.length <= 28) {
      return fallback;
    }
    return stripped.split(/\s+/).slice(0, 5).join(" ");
  }

  private formatStoryAngleHook(storyAngle: string, quantifiableOutcome?: string): string {
    const cleanAngle = storyAngle.replace(/—/g, ". ").replace(/\s+/g, " ").trim();
    const parts = cleanAngle.split(/[.;]\s+/).filter(Boolean);
    const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    const line1 = parts[0] ? cap(parts[0].endsWith(".") ? parts[0] : `${parts[0]}.`) : cap(cleanAngle);
    const secondRaw = parts.slice(1).join(". ").trim() || (quantifiableOutcome ? `Outcome: ${quantifiableOutcome}` : "");
    const second = cap(secondRaw);
    return second ? `${line1}\n\n${second}` : line1;
  }

  /**
   * Generates a hook string matching the given HookType and StoryMode
   */
  public generateHook(
    hookType: HookType,
    topic: Topic,
    hasBuildMatch: boolean,
    realWorldProblem?: string,
    storyMode?: StoryMode,
    quantifiableOutcome?: string
  ): string {
    const techName = topic.framework || topic.category || topic.title;
    const cleanTitle = this.shortenTitle(topic.title, techName);
    const rawStoryAngle = ((topic as any).storyAngle as string | undefined) || "";
    const storyAngle = rawStoryAngle.includes(" ") && !/^[A-Z0-9_]+$/.test(rawStoryAngle.trim()) ? rawStoryAngle : undefined;

    // When a real portfolio/build storyAngle exists, lead with the concrete build tension
    // instead of generic boilerplate hooks, while keeping each StoryMode distinct.
    if (hasBuildMatch && storyAngle && storyMode) {
      if (
        storyMode === StoryMode.DECISION_STORY ||
        storyMode === StoryMode.BUILD_IN_PUBLIC ||
        storyMode === StoryMode.BEFORE_AFTER ||
        storyMode === StoryMode.ARCHITECTURE_STORY
      ) {
        return this.formatStoryAngleHook(storyAngle, quantifiableOutcome);
      }
      if (storyMode === StoryMode.PERFORMANCE_STORY && quantifiableOutcome) {
        return `What slowed ${cleanTitle} down wasn't syntax.\n\nFixing the execution boundary delivered: ${quantifiableOutcome}`;
      }
      if (storyMode === StoryMode.FAILURE_STORY && realWorldProblem) {
        const prob = realWorldProblem.split(".")[0].trim();
        return `${prob}.\n\nHere is what we changed to keep requests predictable.`;
      }
    }

    // Mode-specific fallback angles when no specific build storyAngle is present
    if (storyMode === StoryMode.FAILURE_STORY) {
      return `The ${cleanTitle} path handled single happy-path requests cleanly.\n\nConcurrent retries revealed the missing lock boundary.`;
    }
    if (storyMode === StoryMode.PERFORMANCE_STORY) {
      return `I assumed the database query in ${techName} was the bottleneck.\n\nRequest profiling pointed to repeated synchronous parsing instead.`;
    }
    if (storyMode === StoryMode.CONTRARIAN_OBSERVATION) {
      return `Adding extra caching to ${cleanTitle} hid a state-staleness bug longer.`;
    }
    if (storyMode === StoryMode.TECH_DISCOVERY) {
      return `Most ${techName} issues I've debugged come down to unclear ownership across service boundaries.`;
    }
    if (storyMode === StoryMode.DECISION_STORY) {
      return `Keeping ${cleanTitle} inside a single synchronous route looked simpler.\n\nBreaking the boundary saved debugging hours later.`;
    }

    switch (hookType) {
      case HookType.ENGINEERING_OBSERVATION:
        return `I expected ${techName} to be a straightforward integration.\n\nThe actual engineering challenge turned out to be how state transitions are handled across bounded contexts.`;

      case HookType.UNEXPECTED_FAILURE:
        return `Local tests for ${cleanTitle} looked fine.\n\nRetries triggered from an upstream timeout exposed a duplicate side-effect gap.`;

      case HookType.ARCHITECTURE_QUESTION:
        return `When should an engineering architecture for ${cleanTitle} give up on synchronous execution?`;

      case HookType.CONTRARIAN_OBSERVATION:
        return `Most discussions about ${cleanTitle} focus on initial setup speed.\n\nVery few talk about what happens when downstream services fail silently.`;

      case HookType.BUILD_EXPERIENCE:
        if (hasBuildMatch && realWorldProblem) {
          return `While debugging ${topic.category} state updates, I ran into a consistency issue I did not expect upfront.`;
        }
        return `While testing ${cleanTitle}, I traced a subtle edge case in how retries and state updates interacted.`;

      case HookType.NEW_TECHNOLOGY:
        return `${cleanTitle} introduced useful workflow patterns.\n\nThe headline features are nice, but the operational state boundary is what matters day to day.`;

      case HookType.DEBUGGING_STORY:
        return `Initial logs in ${techName} pointed to downstream network timeouts.\n\nTracing execution showed lock contention on repeated sequential writes.`;

      case HookType.TRADEOFF:
        return `There were two technically sound ways to structure ${techName}.\n\nNeither option came without operational trade-offs.`;

      case HookType.PERFORMANCE:
        return `The initial ${cleanTitle} flow worked functionally.\n\nUnder concurrent jobs, shared synchronous steps serialized work unnecessarily.`;

      case HookType.ARCHITECTURE_BOUNDARY:
        return `What looked like a small addition to ${techName} required redrawing the queue and API contract boundary.`;

      case HookType.METRIC_BREAKDOWN:
        return `Auditing ${cleanTitle} telemetry step by step showed where uncached calls compounded execution time.`;

      case HookType.HARD_TRUTH:
        return `The hardest part of ${techName} isn't the library API.\n\nIt's deciding what state must stay durable across worker restarts.`;

      case HookType.CURIOSITY_GAP:
        return `Engineers often adopt ${techName} for quick setup.\n\nThe real value comes from explicit state transitions you can inspect later.`;

      case HookType.ARCHITECTURAL_PARADOX:
        return `Simplifying ${cleanTitle} back to synchronous execution removed two lock-contention bugs in local recovery tests.`;

      case HookType.BEFORE_AFTER_TRANSFORMATION:
        return `Early versions of our ${techName} handler coupled external requests directly to inline notifications.\n\nSplitting them changed recovery completely.`;

      case HookType.TELEMETRY_TRAP:
        return `Clean HTTP status codes can mask partial failures in ${techName} unless intermediate steps record durable receipts.`;

      default:
        return `I expected one thing from ${techName}. Production telemetry revealed something completely different.`;
    }
  }

  /**
   * Generates a peer-level technical discussion CTA matching the given DiscussionCtaType
   */
  public generateDiscussionCta(
    ctaType: DiscussionCtaType,
    topic: Topic,
    allowNoCta: boolean = false
  ): string {
    if (allowNoCta && Math.random() < 0.25) {
      return ""; // No CTA option for authentic variety
    }

    const tech = topic.framework || topic.category || "this architecture";
    const cleanTitle = this.shortenTitle(topic.title, tech);
    const titleHasTech = cleanTitle.toLowerCase().includes(tech.toLowerCase()) || cleanTitle.toLowerCase() === tech.toLowerCase();
    const secondaryTech = titleHasTech ? "downstream service" : tech;

    switch (ctaType) {
      case DiscussionCtaType.TRADEOFF_CHOICE:
        return titleHasTech
          ? `How does your team handle the ${cleanTitle} trade-off under production load?`
          : `How does your team handle the ${cleanTitle} trade-off when scaling ${tech} under load?`;

      case DiscussionCtaType.BOUNDARY_QUESTION:
        return `Where would your team draw the boundary between async queuing and the ${secondaryTech} source of truth in ${cleanTitle}?`;

      case DiscussionCtaType.PRODUCTION_FAILURE_CHECK:
        return titleHasTech
          ? `How do you handle this ${cleanTitle} failure mode when downstream services stall?`
          : `How do you handle this ${cleanTitle} failure mode in your ${tech} systems when downstream services stall?`;

      case DiscussionCtaType.OPTIMIZATION_PRIORITY:
        return titleHasTech
          ? `At what point in ${cleanTitle} would you move work into a background queue instead of retrying inline?`
          : `At what point in ${cleanTitle} would you introduce a queue instead of synchronous retry loops for ${tech}?`;

      case DiscussionCtaType.DESIGN_CHANGE:
        return titleHasTech
          ? `Would you optimize ${cleanTitle} for lower p95 latency or lower compute cost if request volume doubled?`
          : `Would you optimize ${cleanTitle} for latency or cost here if ${tech} request volume doubled?`;

      case DiscussionCtaType.TEAM_PRACTICE:
        return titleHasTech
          ? `What telemetry would you instrument first before shipping this ${cleanTitle} change to production?`
          : `What telemetry would you instrument before shipping this ${cleanTitle} change for ${tech} to production?`;

      default:
        return titleHasTech
          ? `Would you keep the simpler ${cleanTitle} architecture or isolate it behind explicit service boundaries?`
          : `Would you choose the simpler ${cleanTitle} architecture or the more resilient ${tech} pattern here?`;
    }
  }

  /**
   * Selects the best viral hook formula for a given topic
   */
  public selectBestHook(topic: Topic): { selectedHook: string; hookType: HookType } {
    const formulas = Object.values(HookType);
    const selectedFormula = formulas[Math.floor(Math.random() * formulas.length)] || HookType.ARCHITECTURAL_PARADOX;
    const selectedHook = this.generateHook(selectedFormula, topic, false);
    return { selectedHook, hookType: selectedFormula };
  }
}

export const hookEngine = new HookEngine();
