/** The longest question the page sends, and where its counter starts to warn. */
export const TOKEN_LIMIT = 2000;
export const TOKENS_NEAR = 1500;
export const TOKENS_LAST = 1950;

/** Roughly what a text costs. The server counts for itself. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  const words = text.trim().split(/\s+/).length;
  return (
    Math.ceil(text.length / 4) +
    Math.ceil(words * 0.3) +
    Math.ceil(count(/[^\w\s]/g) * 0.5) +
    count(/```[\s\S]*?```/g) * 50 +
    count(/https?:\/\/[^\s]+/g) * 10
  );
}
