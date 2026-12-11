import type { agentOrchestrator } from "../../packages/agents/src/index";
import { Platform } from "../../packages/shared/src/index";

type Post = NonNullable<NonNullable<Parameters<typeof agentOrchestrator.executePipeline>[0]>["historicalPosts"]>[number];

export function makeTestHistory() {
  const records: Post[] = [];
  return {
    records,
    add(record: Partial<Post> & Pick<Post, "id" | "title" | "fullText">) {
      records.unshift({
        platform: Platform.LINKEDIN,
        category: "AI Engineering",
        supportingTech: ["TypeScript"],
        keywords: [record.title],
        hook: record.title,
        publishedAt: new Date().toISOString(),
        ...record,
      });
    },
  };
}
