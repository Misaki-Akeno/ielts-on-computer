export type Area = "passage" | "questions";

// Half-open character offsets in the stable text of a single pane.
// Inputs, selected options and other changing controls are outside this text.
export type Annotation = {
  id: string;
  part: number;
  area: Area;
  start: number;
  end: number;
};
export type Note = Annotation & { text: string };

export type TextRun = {
  text: string;
  start: number;
  end: number;
};

const wordSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "word" })
    : null;

function snapStartToWord(text: string, offset: number): number {
  if (wordSegmenter) {
    for (const seg of wordSegmenter.segment(text)) {
      const segStart = seg.index;
      if (segStart > offset) break;
      const segEnd = segStart + seg.segment.length;
      if (seg.isWordLike && segStart <= offset && offset < segEnd) return segStart;
    }
    return offset;
  }
  const fallback = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
  for (const match of text.matchAll(fallback)) {
    const segStart = match.index;
    if (segStart > offset) break;
    const segEnd = segStart + match[0].length;
    if (segStart <= offset && offset < segEnd) return segStart;
  }
  return offset;
}

function snapEndToWord(text: string, offset: number): number {
  if (wordSegmenter) {
    for (const seg of wordSegmenter.segment(text)) {
      const segStart = seg.index;
      if (segStart >= offset) break;
      const segEnd = segStart + seg.segment.length;
      if (seg.isWordLike && segStart < offset && offset <= segEnd) return segEnd;
    }
    return offset;
  }
  const fallback = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
  for (const match of text.matchAll(fallback)) {
    const segStart = match.index;
    if (segStart >= offset) break;
    const segEnd = segStart + match[0].length;
    if (segStart < offset && offset <= segEnd) return segEnd;
  }
  return offset;
}

/**
 * Expands a half-open selection `[start, end)` across immutable text runs so that
 * any partially selected word at either end is included in full, while trimming
 * accidental leading/trailing whitespace. Word boundaries never cross between
 * distinct text runs (e.g. paragraph labels, table cells, or inline inputs).
 * Returns `null` when the selection is empty or whitespace-only.
 */
export function expandRangeToWords(
  runs: readonly TextRun[],
  start: number,
  end: number,
): { start: number; end: number } | null {
  if (end <= start) return null;

  const slices: Array<{ run: TextRun; s: number; e: number }> = [];
  for (const run of runs) {
    if (run.end <= start) continue;
    if (run.start >= end) break;
    const s = Math.max(start, run.start) - run.start;
    const e = Math.min(end, run.end) - run.start;
    if (e > s) slices.push({ run, s, e });
  }

  while (slices.length > 0) {
    const first = slices[0];
    while (first.s < first.e && /\s/.test(first.run.text[first.s])) first.s++;
    if (first.s < first.e) break;
    slices.shift();
  }
  if (slices.length === 0) return null;

  while (slices.length > 0) {
    const last = slices[slices.length - 1];
    while (last.e > last.s && /\s/.test(last.run.text[last.e - 1])) last.e--;
    if (last.e > last.s) break;
    slices.pop();
  }
  if (slices.length === 0) return null;

  const first = slices[0];
  const last = slices[slices.length - 1];
  const expandedStart = first.run.start + snapStartToWord(first.run.text, first.s);
  const expandedEnd = last.run.start + snapEndToWord(last.run.text, last.e);
  return expandedEnd > expandedStart ? { start: expandedStart, end: expandedEnd } : null;
}

export function addHighlight(existing: Annotation[], part: number, area: Area, start: number, end: number) {
  const kept = existing.filter((item) => {
    if (item.part !== part || item.area !== area || item.end <= start || item.start >= end) return true;
    start = Math.min(start, item.start);
    end = Math.max(end, item.end);
    return false;
  });
  return [...kept, { id: `hl-${part}-${area}-${start}`, part, area, start, end }];
}
