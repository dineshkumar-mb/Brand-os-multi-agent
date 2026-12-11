export function mayAutoPublish(requested: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  // Vitest may inherit usable tokens. Tests must draft, never publish.
  return requested && !env.VITEST && env.NODE_ENV !== "test";
}
