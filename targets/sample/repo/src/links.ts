const MAX_WORDS = 40;

/** Planted bug: gives up after 40 words. */
export function findLink(text: string): string | undefined {
  return text.split(/\s+/).slice(0, MAX_WORDS).find((word) => word.startsWith("https://"));
}

/** Correct version. The tool must stay silent about it. */
export function findLinkSafely(text: string): string | undefined {
  return text.split(/\s+/).find((word) => word.startsWith("https://"));
}
