/** Catalog-weighted position, not an official synchronized progress value. */
export function estimatedBookPercent(chapters: readonly { uid: string; wordCount?: number }[], chapterUid: string, fraction: number): number | undefined {
  if (!chapters.length || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return undefined;
  let total = 0, preceding = 0, current: number | undefined;
  const seen = new Set<string>();
  for (const chapter of chapters) {
    const count = chapter.wordCount;
    if (!chapter.uid || seen.has(chapter.uid) || !Number.isSafeInteger(count) || count! <= 0) return undefined;
    seen.add(chapter.uid);
    if (chapter.uid === chapterUid) current = count;
    else if (current === undefined) preceding += count!;
    total += count!;
    if (!Number.isSafeInteger(total)) return undefined;
  }
  if (current === undefined) return undefined;
  return Math.min(100, Math.max(0, Math.floor((preceding + current * fraction) / total * 100 + 1e-10)));
}
