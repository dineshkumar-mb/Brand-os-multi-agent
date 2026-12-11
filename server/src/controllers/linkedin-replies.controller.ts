import { Request, Response } from "express";
import { aiGateway } from "@brand-os/ai-gateway";
import { RoutingStrategy } from "@brand-os/shared";
import { draftLinkedInReplies, replyBatchSchema } from "../services/linkedin-replies.service";

export async function createLinkedInReplyDrafts(req: Request, res: Response) {
  res.set("Cache-Control", "no-store");
  if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET?.trim()) {
    return res.status(503).json({ error: "Reply drafting requires configured server authentication." });
  }

  const parsed = replyBatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Enter a LinkedIn post link, post text or verified context, and 1–10 comments within the field limits.",
    });
  }

  try {
    const result = await draftLinkedInReplies(parsed.data, (prompt) =>
      aiGateway.execute({
        prompt,
        taskType: "linkedin_reply_drafting",
        routingStrategy: RoutingStrategy.COST_OPTIMIZED,
        temperature: 0.3,
        maxTokens: 3000,
      })
    );
    return res.json(result);
  } catch {
    return res.status(503).json({
      error: "No usable reply drafts were generated. Check your AI provider or try again. Nothing was posted.",
    });
  }
}
