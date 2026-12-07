/** Strip HTML (including entity-escaped HTML, as Greenhouse returns) to plain text. */
export function htmlToText(input: string): string {
  const unescaped = input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  return unescaped
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export const MAX_DESCRIPTION_CHARS = 2500;

export function truncate(text: string, max = MAX_DESCRIPTION_CHARS): string {
  return text.length <= max ? text : text.slice(0, max) + " …[truncated]";
}

/** Case-insensitive filter on title/description and location. */
export function matchesFilters(
  p: { title: string; description: string; location: string },
  keyword?: string,
  location?: string,
): boolean {
  if (keyword) {
    const words = keyword.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = `${p.title} ${p.description}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
  }
  if (location && !p.location.toLowerCase().includes(location.toLowerCase())) return false;
  return true;
}
