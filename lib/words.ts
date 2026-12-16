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

export function addHighlight(existing: Annotation[], part: number, area: Area, start: number, end: number) {
  const kept = existing.filter((item) => {
    if (item.part !== part || item.area !== area || item.end <= start || item.start >= end) return true;
    start = Math.min(start, item.start);
    end = Math.max(end, item.end);
    return false;
  });
  return [...kept, { id: `hl-${part}-${area}-${start}`, part, area, start, end }];
}
