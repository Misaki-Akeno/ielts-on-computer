"use client";

import { useEffect, useRef, useState } from "react";
import { NO_HIGHLIGHTS, NO_NOTES, useTestStore } from "@/lib/store";
import type { Annotation, Area } from "@/lib/words";

// Count only immutable exam text. Interactive controls and status labels
// can change length as the candidate answers questions.
function textRuns(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs = [];
  let start = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node.parentElement?.closest(
        "button:not(.bank-choice), select, textarea, [data-transient], [aria-hidden]",
      )
    )
      continue;
    const end = start + (node.textContent?.length ?? 0);
    runs.push({ node, start, end });
    start = end;
  }
  return runs;
}

function rangesFor(runs: ReturnType<typeof textRuns>, mark: Annotation) {
  return runs
    .filter((r) => r.end > mark.start && r.start < mark.end)
    .map((r) => {
      const range = new Range();
      range.setStart(r.node, Math.max(mark.start - r.start, 0));
      range.setEnd(r.node, Math.min(mark.end, r.end) - r.start);
      return range;
    });
}

type Menu = { x: number; y: number; start: number; end: number; selected: boolean };

export function AnnotationPane({
  area,
  part,
  onNote,
  children,
}: {
  area: Area;
  part: number;
  onNote: (id: string) => void;
  children: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const highlights = useTestStore((s) => s.session?.highlights ?? NO_HIGHLIGHTS);
  const notes = useTestStore((s) => s.session?.notes ?? NO_NOTES);
  const local = (a: Annotation) => a.area === area && a.part === part;
  const marks = [...highlights, ...notes].filter(local);
  const store = useTestStore.getState;

  useEffect(() => {
    if (!root.current || !CSS.highlights) return;
    const runs = textRuns(root.current);
    const paint = (list: Annotation[]) =>
      new Highlight(
        ...list.filter((a) => a.area === area && a.part === part).flatMap((a) => rangesFor(runs, a)),
      );
    CSS.highlights.set(area, paint(highlights));
    CSS.highlights.set(area + "-note", paint(notes));
    return () => {
      CSS.highlights.delete(area);
      CSS.highlights.delete(area + "-note");
    };
  }, [area, part, highlights, notes]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    const outside = (e: Event) => {
      if (!(e.target as Element)?.closest?.(".mark-menu")) dismiss();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", outside, true);
    };
  }, [menu]);

  function context(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as Element).closest("input,textarea,select,button:not(.bank-choice)")) return;
    const runs = textRuns(e.currentTarget);
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const selected = range && !range.collapsed && e.currentTarget.contains(range.commonAncestorContainer);
    const included = selected ? runs.filter((r) => range.intersectsNode(r.node)) : [];
    const first = included[0],
      last = included.at(-1);
    const hit = marks.find((a) =>
      rangesFor(runs, a).some((r) =>
        Array.from(r.getClientRects()).some(
          (b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom,
        ),
      ),
    );
    if (!first && !hit && !marks.length) return;
    const start =
      first && range
        ? first.start + (first.node === range.startContainer ? range.startOffset : 0)
        : (hit?.start ?? 0);
    const end =
      last && range
        ? last.node === range.endContainer
          ? last.start + range.endOffset
          : last.end
        : (hit?.end ?? 0);
    e.preventDefault();
    setMenu({
      x: Math.min(e.clientX, window.innerWidth - 165),
      y: Math.max(4, Math.min(e.clientY, window.innerHeight - 210)),
      start,
      end,
      selected: !!first && end > start,
    });
  }

  function finish(action: () => void) {
    action();
    window.getSelection()?.removeAllRanges();
    setMenu(null);
  }
  const overlaps = (a: Annotation) => !!menu && local(a) && a.start < menu.end && a.end > menu.start;
  const hitNote = notes.find(overlaps);

  return (
    <>
      <div ref={root} onContextMenu={context} className={"exam-scroll " + area}>
        {children}
      </div>
      {menu && (
        <div
          className="mark-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {menu.selected && (
            <>
              <button onClick={() => finish(() => store().addHighlightRange(area, menu.start, menu.end))}>
                Highlight
              </button>
              <button onClick={() => finish(() => onNote(store().addNoteRange(area, menu.start, menu.end)))}>
                Notes
              </button>
            </>
          )}
          {hitNote && <button onClick={() => finish(() => onNote(hitNote.id))}>Open note</button>}
          {marks.some(overlaps) && (
            <button onClick={() => finish(() => store().clearAnnotations(area, menu.start, menu.end))}>
              Clear
            </button>
          )}
          {!!marks.length && (
            <button onClick={() => finish(() => store().clearAnnotations(area))}>Clear all</button>
          )}
        </div>
      )}
    </>
  );
}
