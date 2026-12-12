-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN', 'TEAM_MEMBER');

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('LINKEDIN', 'MEDIUM', 'DEVTO', 'HASHNODE', 'X_TWITTER');

-- CreateEnum
CREATE TYPE "PostStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ModelProvider" AS ENUM ('OPENAI', 'GEMINI', 'ANTHROPIC', 'OPENROUTER', 'NVIDIA_NIM', 'OLLAMA');

-- CreateEnum
CREATE TYPE "AgentType" AS ENUM ('TREND_DISCOVERY', 'RESEARCH', 'FACT_VERIFICATION', 'WRITING_STYLE', 'CONTENT_STRATEGY', 'LINKEDIN_GENERATOR', 'MEDIUM_WRITER', 'REVIEWER', 'CRITIC', 'SEO', 'IMAGE_GENERATOR', 'HASHTAG_GENERATOR', 'PUBLISHER', 'ANALYTICS', 'LEARNING');

-- CreateEnum
CREATE TYPE "Difficulty" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED');

-- CreateEnum
CREATE TYPE "Competition" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "PublicationLedgerState" AS ENUM ('DRAFT', 'VALIDATING', 'REJECTED', 'APPROVED', 'RESERVED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_COMPLETED', 'FAILED_RETRYABLE', 'FAILED_PERMANENT', 'SKIPPED_DUPLICATE', 'SKIPPED_ALREADY_PUBLISHED', 'UNKNOWN_OUTCOME', 'RECONCILIATION_REQUIRED');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "resetToken" TEXT,
    "resetTokenExpiry" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "headline" TEXT,
    "bio" TEXT,
    "industry" TEXT NOT NULL DEFAULT 'AI & Software Engineering',
    "careerStage" TEXT NOT NULL DEFAULT 'Senior / Lead Engineer',
    "targetAudience" TEXT NOT NULL DEFAULT 'Developers & Engineering Managers',
    "writingTone" TEXT NOT NULL DEFAULT 'Authoritative, engaging, data-driven',
    "postingFrequency" TEXT NOT NULL DEFAULT 'DAILY',
    "goals" TEXT[] DEFAULT ARRAY['Build Thought Leadership', 'Grow Tech Following']::TEXT[],
    "chromaCollection" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_settings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "defaultRoutingStrategy" TEXT NOT NULL DEFAULT 'COST_OPTIMIZED',
    "preferredAiModel" TEXT NOT NULL DEFAULT 'gpt-4o',
    "autoPublish" BOOLEAN NOT NULL DEFAULT false,
    "hitlRequired" BOOLEAN NOT NULL DEFAULT true,
    "hitlApprovalRole" "Role" NOT NULL DEFAULT 'USER',
    "minEvaluationScore" DOUBLE PRECISION NOT NULL DEFAULT 85.0,
    "activeProviders" TEXT[] DEFAULT ARRAY['OPENAI', 'GEMINI', 'ANTHROPIC']::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "encrypted_api_keys" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "ModelProvider" NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyIv" TEXT NOT NULL,
    "isVerified" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "encrypted_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topics" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "trendVelocity" DOUBLE PRECISION NOT NULL,
    "difficulty" "Difficulty" NOT NULL DEFAULT 'INTERMEDIATE',
    "competition" "Competition" NOT NULL DEFAULT 'MEDIUM',
    "audience" TEXT NOT NULL,
    "keywords" TEXT[],
    "references" TEXT[],
    "isResearched" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "topics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_data" (
    "id" TEXT NOT NULL,
    "topicId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "keyInsights" TEXT[],
    "pros" TEXT[],
    "cons" TEXT[],
    "futureOutlook" TEXT NOT NULL,
    "codeSnippets" JSONB NOT NULL DEFAULT '[]',
    "statistics" TEXT[],
    "citations" JSONB NOT NULL DEFAULT '[]',
    "factVerified" BOOLEAN NOT NULL DEFAULT false,
    "confidenceScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_data_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topicId" TEXT,
    "platform" "Platform" NOT NULL DEFAULT 'LINKEDIN',
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'AI Engineering',
    "framework" TEXT,
    "supportingTech" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "audience" TEXT,
    "storyAngle" TEXT,
    "hook" TEXT NOT NULL,
    "story" TEXT NOT NULL,
    "lesson" TEXT NOT NULL,
    "actionableInsight" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "hashtags" TEXT[],
    "fullText" TEXT NOT NULL,
    "carouselSlides" JSONB,
    "imageUrl" TEXT,
    "status" "PostStatus" NOT NULL DEFAULT 'DRAFT',
    "evaluationScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "evaluationBreakdown" JSONB,
    "reviewedBy" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "externalPostId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "articles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topicId" TEXT,
    "platform" "Platform" NOT NULL DEFAULT 'MEDIUM',
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'AI Engineering',
    "framework" TEXT,
    "supportingTech" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "audience" TEXT,
    "storyAngle" TEXT,
    "subtitle" TEXT NOT NULL,
    "metaDescription" TEXT NOT NULL,
    "seoKeywords" TEXT[],
    "readingTimeMinutes" INTEGER NOT NULL,
    "tableOfContents" TEXT[],
    "fullMarkdown" TEXT NOT NULL,
    "status" "PostStatus" NOT NULL DEFAULT 'DRAFT',
    "evaluationScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "evaluationBreakdown" JSONB,
    "scheduledFor" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "externalArticleUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "articles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experience_logs" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "technologiesUsed" TEXT[],
    "challengesFaced" TEXT[],
    "solutionApproach" TEXT NOT NULL,
    "tradeoffs" TEXT[],
    "keyLessons" TEXT[],
    "metricsOrOutcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "experience_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publishing_jobs" (
    "id" TEXT NOT NULL,
    "postId" TEXT,
    "articleId" TEXT,
    "platform" "Platform" NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "executedAt" TIMESTAMP(3),
    "status" "PostStatus" NOT NULL DEFAULT 'SCHEDULED',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 3,
    "errorMessage" TEXT,
    "logs" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publishing_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_metrics" (
    "id" TEXT NOT NULL,
    "postId" TEXT,
    "articleId" TEXT,
    "views" INTEGER NOT NULL DEFAULT 0,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "ctr" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "readTimeSec" INTEGER NOT NULL DEFAULT 0,
    "followersGained" INTEGER NOT NULL DEFAULT 0,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_memories" (
    "id" TEXT NOT NULL,
    "agentType" "AgentType" NOT NULL,
    "memoryKey" TEXT NOT NULL,
    "memoryValue" JSONB NOT NULL,
    "embeddingId" TEXT,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastUpdated" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_memories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_templates" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "agentType" "AgentType" NOT NULL,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "systemPrompt" TEXT NOT NULL,
    "userPromptTemplate" TEXT NOT NULL,
    "variables" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prompt_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_versions" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "systemPrompt" TEXT NOT NULL,
    "userPromptTemplate" TEXT NOT NULL,
    "accuracyRating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "engagementRating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "avgLatencyMs" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "avgCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "isPromoted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prompt_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_gateway_logs" (
    "id" TEXT NOT NULL,
    "provider" "ModelProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL,
    "completionTokens" INTEGER NOT NULL,
    "totalTokens" INTEGER NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "timeToFirstTokenMs" INTEGER,
    "routingDecision" TEXT NOT NULL,
    "wasFailover" BOOLEAN NOT NULL DEFAULT false,
    "errorMessage" TEXT,
    "pipelineId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_gateway_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_benchmarks" (
    "id" TEXT NOT NULL,
    "provider" "ModelProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "totalRequests" INTEGER NOT NULL DEFAULT 0,
    "successfulReqs" INTEGER NOT NULL DEFAULT 0,
    "failedReqs" INTEGER NOT NULL DEFAULT 0,
    "avgLatencyMs" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "avgTokensPerSec" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "avgCostPer1k" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "hallucinationRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "lastBenchmarked" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_benchmarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_graph_concepts" (
    "id" TEXT NOT NULL,
    "topicId" TEXT NOT NULL,
    "conceptName" TEXT NOT NULL,
    "relatedConcepts" TEXT[],
    "avgEngagementScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "postCount" INTEGER NOT NULL DEFAULT 0,
    "lastLearnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_graph_concepts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plugin_configs" (
    "id" TEXT NOT NULL,
    "pluginName" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "plugin_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "payload" JSONB,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pipeline_executions" (
    "id" TEXT NOT NULL,
    "triggerSource" TEXT NOT NULL DEFAULT 'GITHUB_ACTIONS',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "publishMode" TEXT NOT NULL,
    "modelsUsed" TEXT[],
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "linkedinResult" JSONB,
    "mediumResult" JSONB,
    "devtoResult" JSONB,
    "error" TEXT,
    "promptPayload" JSONB,
    "generatedContent" JSONB,

    CONSTRAINT "pipeline_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "llm_provider_records" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "releaseDate" TEXT NOT NULL,
    "contextWindow" INTEGER NOT NULL,
    "inputPricingPer1M" DOUBLE PRECISION NOT NULL,
    "outputPricingPer1M" DOUBLE PRECISION NOT NULL,
    "modalities" TEXT[],
    "reasoning" BOOLEAN NOT NULL DEFAULT false,
    "toolCalling" BOOLEAN NOT NULL DEFAULT false,
    "structuredOutput" BOOLEAN NOT NULL DEFAULT false,
    "vision" BOOLEAN NOT NULL DEFAULT false,
    "audio" BOOLEAN NOT NULL DEFAULT false,
    "codingScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "availability" TEXT NOT NULL DEFAULT 'PUBLIC_API',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "officialSource" TEXT NOT NULL,
    "lastVerified" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "llm_provider_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_opportunity_records" (
    "id" TEXT NOT NULL,
    "canonicalEventId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "careerRelevanceScore" DOUBLE PRECISION NOT NULL,
    "personalExperienceMatch" DOUBLE PRECISION NOT NULL,
    "technicalImportanceScore" DOUBLE PRECISION NOT NULL,
    "sourceAuthorityScore" DOUBLE PRECISION NOT NULL,
    "originalityOpportunityScore" DOUBLE PRECISION NOT NULL,
    "trendVelocityScore" DOUBLE PRECISION NOT NULL,
    "contentGapScore" DOUBLE PRECISION NOT NULL,
    "developerAdoptionScore" DOUBLE PRECISION NOT NULL,
    "overallScore" DOUBLE PRECISION NOT NULL,
    "whyCarePayload" JSONB NOT NULL,
    "experienceEvidencePayload" JSONB NOT NULL,
    "recommendedAngle" TEXT NOT NULL,
    "targetAudiencePayload" JSONB NOT NULL,
    "targetPlatforms" TEXT[],
    "evidencePayload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CANDIDATE',
    "rejectionReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_opportunity_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "intelligence_source_configs" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "authorityLevel" INTEGER NOT NULL,
    "endpoint" TEXT,
    "rss" TEXT,
    "api" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "pollingIntervalMinutes" INTEGER NOT NULL DEFAULT 60,
    "healthStatus" TEXT NOT NULL DEFAULT 'GREEN',
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "lastVerifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intelligence_source_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "canonical_events" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "primarySourceUrl" TEXT,
    "authorityLevel" INTEGER NOT NULL DEFAULT 1,
    "confidenceScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "trendVelocity" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sourcesPayload" JSONB NOT NULL DEFAULT '[]',
    "claimsPayload" JSONB NOT NULL DEFAULT '[]',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "canonical_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_provenance_records" (
    "id" TEXT NOT NULL,
    "postId" TEXT,
    "opportunityId" TEXT,
    "sourceId" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "url" TEXT,
    "authorityLevel" INTEGER NOT NULL,
    "claimVerified" BOOLEAN NOT NULL DEFAULT true,
    "citationText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_provenance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_generation_runs" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "candidatesCollected" INTEGER NOT NULL,
    "selectedTopicTitle" TEXT,
    "selectedCategory" TEXT,
    "topFiveCandidates" JSONB NOT NULL DEFAULT '[]',
    "winnerReason" TEXT,
    "writingFormat" TEXT,
    "hookType" TEXT,
    "visualType" TEXT,
    "visualNoveltyScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "qualityGatePassed" BOOLEAN NOT NULL DEFAULT false,
    "qualityScores" JSONB NOT NULL DEFAULT '{}',
    "decision" TEXT NOT NULL DEFAULT 'NO_POST_TODAY',
    "rejectionReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_generation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topic_similarity_records" (
    "id" TEXT NOT NULL,
    "candidateTitle" TEXT NOT NULL,
    "historicalPostTitle" TEXT NOT NULL,
    "semanticSimilarity" DOUBLE PRECISION NOT NULL,
    "lexicalSimilarity" DOUBLE PRECISION NOT NULL,
    "conceptSimilarity" DOUBLE PRECISION NOT NULL,
    "angleSimilarity" DOUBLE PRECISION NOT NULL,
    "isRejected" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topic_similarity_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visual_history_records" (
    "id" TEXT NOT NULL,
    "postId" TEXT,
    "topicId" TEXT,
    "visualType" TEXT NOT NULL,
    "layout" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "visualHash" TEXT NOT NULL,
    "embedding" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visual_history_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experience_usage_records" (
    "id" TEXT NOT NULL,
    "experienceId" TEXT NOT NULL,
    "postId" TEXT,
    "topicTitle" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "experience_usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "linkedin_post_analytics" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "postUrl" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "hook" TEXT,
    "topic" TEXT NOT NULL,
    "subtopic" TEXT,
    "technology" TEXT,
    "engineeringProblem" TEXT,
    "category" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "storyFormat" TEXT,
    "ctaType" TEXT,
    "visualType" TEXT,
    "visualConcept" TEXT,
    "hashtags" JSONB NOT NULL DEFAULT '[]',
    "wordCount" INTEGER,
    "impressions" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "reposts" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "clicks" INTEGER,
    "profileViews" INTEGER,
    "followersGained" INTEGER,
    "connectionRequests" INTEGER,
    "connectionAcceptance" INTEGER,
    "dms" INTEGER,
    "recruiterInteractions" INTEGER,
    "hiringManagerInteractions" INTEGER,
    "interviewInquiries" INTEGER,
    "portfolioClicks" INTEGER,
    "githubClicks" INTEGER,
    "externalLinkClicks" INTEGER,
    "engagementRate" DOUBLE PRECISION,
    "commentRate" DOUBLE PRECISION,
    "shareRate" DOUBLE PRECISION,
    "saveRate" DOUBLE PRECISION,
    "profileVisitRate" DOUBLE PRECISION,
    "followerConversionRate" DOUBLE PRECISION,
    "careerOpportunityRate" DOUBLE PRECISION,
    "weightedCareerScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "linkedin_post_analytics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "linkedin_analytics_snapshots" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "postsCount" INTEGER NOT NULL,
    "impressions" INTEGER,
    "engagementRate" DOUBLE PRECISION,
    "profileVisitRate" DOUBLE PRECISION,
    "followerConversionRate" DOUBLE PRECISION,
    "careerOpportunityRate" DOUBLE PRECISION,
    "fatigueScores" JSONB NOT NULL,
    "dataQuality" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "linkedin_analytics_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_performance_metrics" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "metricKey" TEXT NOT NULL,
    "metricValue" DOUBLE PRECISION NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_performance_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "career_outcome_metrics" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "outcomeType" TEXT NOT NULL,
    "outcomeWeight" DOUBLE PRECISION NOT NULL,
    "sourceSegment" TEXT,
    "notes" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "career_outcome_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_experiments" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "winningVariant" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_experiments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_variants" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "variantName" TEXT NOT NULL,
    "postCount" INTEGER NOT NULL DEFAULT 0,
    "avgCareerScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "metrics" JSONB NOT NULL,

    CONSTRAINT "experiment_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_insight_records" (
    "id" TEXT NOT NULL,
    "insightId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "impactScore" DOUBLE PRECISION NOT NULL,
    "evidence" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_insight_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_strategy_decision_records" (
    "id" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "sampleSize" INTEGER NOT NULL,
    "timeWindowDays" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_strategy_decision_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topic_performance_histories" (
    "id" TEXT NOT NULL,
    "topicKey" TEXT NOT NULL,
    "technology" TEXT NOT NULL,
    "engineeringProblem" TEXT NOT NULL,
    "postsCount" INTEGER NOT NULL DEFAULT 0,
    "avgImpressions" DOUBLE PRECISION,
    "careerOpportunityRate" DOUBLE PRECISION,
    "weightedCareerScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "semanticRepetitionScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topic_performance_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hook_performance_histories" (
    "id" TEXT NOT NULL,
    "hookCategory" TEXT NOT NULL,
    "postsCount" INTEGER NOT NULL DEFAULT 0,
    "avgProfileVisitRate" DOUBLE PRECISION,
    "avgCommentRate" DOUBLE PRECISION,
    "avgCareerScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "repetitionWarning" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "hook_performance_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visual_performance_histories" (
    "id" TEXT NOT NULL,
    "visualType" TEXT NOT NULL,
    "postsCount" INTEGER NOT NULL DEFAULT 0,
    "avgShareRate" DOUBLE PRECISION,
    "avgSaveRate" DOUBLE PRECISION,
    "avgCareerScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "visualFatigueWarning" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "visual_performance_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publication_ledger" (
    "id" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "organizationId" TEXT,
    "pipelineId" TEXT,
    "executionId" TEXT,
    "scheduleSlot" TEXT NOT NULL,
    "publicationDate" TEXT NOT NULL,
    "scheduledTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "contentId" TEXT,
    "topicId" TEXT,
    "projectId" TEXT,
    "title" TEXT,
    "originalContentHash" TEXT NOT NULL,
    "normalizedContentHash" TEXT NOT NULL,
    "semanticFingerprint" TEXT NOT NULL,
    "canonicalUrl" TEXT,
    "imageHash" TEXT,
    "publicationStatus" "PublicationLedgerState" NOT NULL DEFAULT 'DRAFT',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "externalPostId" TEXT,
    "externalPostUrl" TEXT,
    "providerRequestId" TEXT,
    "reservedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "reconciliationStatus" TEXT NOT NULL DEFAULT 'NONE',
    "notificationStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "subStatuses" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publication_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publication_attempts" (
    "id" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorCategory" TEXT,
    "errorMessage" TEXT,
    "providerStatus" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "publication_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_outbox" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_resetToken_key" ON "users"("resetToken");

-- CreateIndex
CREATE UNIQUE INDEX "profiles_userId_key" ON "profiles"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "user_settings_userId_key" ON "user_settings"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "research_data_topicId_key" ON "research_data"("topicId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_memories_agentType_memoryKey_key" ON "agent_memories"("agentType", "memoryKey");

-- CreateIndex
CREATE UNIQUE INDEX "prompt_templates_name_key" ON "prompt_templates"("name");

-- CreateIndex
CREATE UNIQUE INDEX "model_benchmarks_provider_model_key" ON "model_benchmarks"("provider", "model");

-- CreateIndex
CREATE UNIQUE INDEX "plugin_configs_pluginName_key" ON "plugin_configs"("pluginName");

-- CreateIndex
CREATE UNIQUE INDEX "llm_provider_records_model_key" ON "llm_provider_records"("model");

-- CreateIndex
CREATE UNIQUE INDEX "intelligence_source_configs_sourceId_key" ON "intelligence_source_configs"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "canonical_events_eventId_key" ON "canonical_events"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "content_generation_runs_runId_key" ON "content_generation_runs"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "linkedin_post_analytics_postId_key" ON "linkedin_post_analytics"("postId");

-- CreateIndex
CREATE UNIQUE INDEX "linkedin_analytics_snapshots_snapshotId_key" ON "linkedin_analytics_snapshots"("snapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "content_experiments_experimentId_key" ON "content_experiments"("experimentId");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_insight_records_insightId_key" ON "analytics_insight_records"("insightId");

-- CreateIndex
CREATE UNIQUE INDEX "content_strategy_decision_records_decisionId_key" ON "content_strategy_decision_records"("decisionId");

-- CreateIndex
CREATE UNIQUE INDEX "topic_performance_histories_topicKey_key" ON "topic_performance_histories"("topicKey");

-- CreateIndex
CREATE UNIQUE INDEX "hook_performance_histories_hookCategory_key" ON "hook_performance_histories"("hookCategory");

-- CreateIndex
CREATE UNIQUE INDEX "visual_performance_histories_visualType_key" ON "visual_performance_histories"("visualType");

-- CreateIndex
CREATE UNIQUE INDEX "publication_ledger_publicationId_key" ON "publication_ledger"("publicationId");

-- CreateIndex
CREATE INDEX "publication_ledger_platform_accountId_publicationDate_idx" ON "publication_ledger"("platform", "accountId", "publicationDate");

-- CreateIndex
CREATE INDEX "publication_ledger_publicationStatus_idx" ON "publication_ledger"("publicationStatus");

-- CreateIndex
CREATE UNIQUE INDEX "publication_ledger_platform_accountId_scheduleSlot_key" ON "publication_ledger"("platform", "accountId", "scheduleSlot");

-- CreateIndex
CREATE UNIQUE INDEX "publication_ledger_platform_accountId_normalizedContentHash_key" ON "publication_ledger"("platform", "accountId", "normalizedContentHash");

-- CreateIndex
CREATE UNIQUE INDEX "publication_ledger_platform_accountId_externalPostId_key" ON "publication_ledger"("platform", "accountId", "externalPostId");

-- CreateIndex
CREATE INDEX "publication_attempts_publicationId_idx" ON "publication_attempts"("publicationId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_outbox_eventId_key" ON "notification_outbox"("eventId");

-- CreateIndex
CREATE INDEX "notification_outbox_publicationId_idx" ON "notification_outbox"("publicationId");

-- CreateIndex
CREATE INDEX "notification_outbox_status_idx" ON "notification_outbox"("status");

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encrypted_api_keys" ADD CONSTRAINT "encrypted_api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_data" ADD CONSTRAINT "research_data_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "articles" ADD CONSTRAINT "articles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "articles" ADD CONSTRAINT "articles_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_metrics" ADD CONSTRAINT "analytics_metrics_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_metrics" ADD CONSTRAINT "analytics_metrics_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "prompt_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_graph_concepts" ADD CONSTRAINT "knowledge_graph_concepts_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_variants" ADD CONSTRAINT "experiment_variants_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "content_experiments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publication_attempts" ADD CONSTRAINT "publication_attempts_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publication_ledger"("publicationId") ON DELETE CASCADE ON UPDATE CASCADE;

