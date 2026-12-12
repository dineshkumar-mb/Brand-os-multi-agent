import { Request, Response } from "express";
import { Platform, PostStatus } from "@brand-os/shared";

export class ContentController {
  public getPosts(_req: Request, res: Response) {
    res.json({
      posts: [
        {
          id: "post_101",
          platform: Platform.LINKEDIN,
          title: "React 19 Actions & Compiler Optimization",
          hook: "Stop writing repetitive state hooks in React. React 19 changes everything.",
          fullText: "Use React 19 Compiler and Actions cleanly for form mutations.\n\n1. Use useActionState for structured pending states\n2. Use useOptimistic for UI updates\n3. Decouple background jobs cleanly with Redis queues",
          status: PostStatus.PENDING_REVIEW,
          evaluationScore: 93.2,
          createdAt: new Date().toISOString(),
        },
      ],
    });
  }

  public getArticles(_req: Request, res: Response) {
    res.json({
      articles: [
        {
          id: "art_201",
          platform: Platform.MEDIUM,
          title: "React 19 Actions & Compiler Optimization: The Definitive Enterprise Guide",
          subtitle: "Architecture notes, code examples, trade-offs, and practical evaluation.",
          readingTimeMinutes: 8,
          status: PostStatus.APPROVED,
          evaluationScore: 95.8,
          createdAt: new Date().toISOString(),
        },
      ],
    });
  }
}

export const contentController = new ContentController();
