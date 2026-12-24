import { findQuestion, selectPracticeQuestion, tracksForPart } from "../lib/practice";
import { groupQuestionNumbers, type Group, type Passage, type Test, type TranscriptEntry } from "../lib/schema";
import { score, withinLimit, type ResponseMap } from "../lib/scoring";
import { loadPaper, RequestError } from "./library";

function prompt(group: Group, n: number) {
  if (group.type === "mcq-multi") return group.prompt;
  const text = group.questions.find((q) => q.n === n)?.prompt;
  if (text || !group.body) return text ?? "";
  const b = group.body;
  const lines =
    b.kind === "table"
      ? [b.headers, ...b.rows].map((row) => row.join(" | "))
      : b.kind === "notes"
        ? b.items.map((item) => item.text)
        : b.kind === "list"
          ? b.items
          : b.lines;
  return lines.find((line) => line.includes("{{" + n + "}}") || line.includes("[" + n + "]")) ?? "";
}

export function questionIndex(test: Test, part?: number, type?: string, query?: string) {
  const results = [];
  for (const p of test.parts) {
    if (part && p.part !== part) continue;
    for (const g of p.groups) {
      if (type && g.type !== type) continue;
      for (const n of groupQuestionNumbers(g)) {
        if (g.type === "mcq-multi" && n !== g.range[0]) continue;
        const text = prompt(g, n);
        if (query && !text.toLowerCase().includes(query.toLowerCase())) continue;
        results.push({
          part: p.part,
          type: g.type,
          numbers: g.type === "mcq-multi" ? groupQuestionNumbers(g) : [n],
          prompt: text,
        });
      }
    }
  }
  return results;
}

export function paragraphs(passage: Passage) {
  return passage.paragraphs.map((p, i) => ({ paragraph: i + 1, ...p }));
}

export function transcriptAsPassage(part: number, transcript: TranscriptEntry[]): Passage {
  return {
    title: `Part ${part} Audioscript`,
    paragraphs: transcript.map((entry) => ({
      ...(entry.speaker ? { label: entry.speaker } : {}),
      text: entry.text,
    })),
  };
}

function terms(text: string) {
  const tokens =
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\d]+/gu) ?? [];
  return new Set(
    tokens.filter(
      (t) =>
        t.length > 2 &&
        !/^(the|that|from|into|was|are|were|which|and|for|with|this|has|had|have|when|what|why|how|paragraph|not|its|their|they|about|than|would|could|can|one)$/.test(
          t,
        ),
    ),
  );
}

// Retrieval uses only the prompt and passage. Even the ranking cannot leak the key.
function candidates(passage: Passage, text: string) {
  const rows = paragraphs(passage).map((p) => ({
    p,
    tokens: terms([p.heading, p.text].filter(Boolean).join(" ")),
    weight: 0,
  }));
  for (const t of terms(text)) {
    const hits = rows.filter((r) => r.tokens.has(t));
    for (const r of hits) r.weight += Math.log((rows.length + 1) / hits.length);
  }
  return rows
    .filter((r) => r.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 2)
    .map((r) => r.p);
}

export async function question(paperId: string, n: number, reveal: boolean, includeImage: boolean) {
  const paper = await loadPaper(paperId);
  const found = findQuestion(paper.test, n);
  if (!found) throw new RequestError("Question number not found in this paper.");
  const { part, numbers } = found;
  const group = selectPracticeQuestion(paper.test, n)!.parts[0].groups[0];
  const key = reveal ? await paper.key() : undefined;
  const passage = part.passage;
  const transcriptPassage = part.transcript ? transcriptAsPassage(part.part, part.transcript) : undefined;
  const track = tracksForPart(paper.test, part.part)?.[0];
  const diagram = group.image && includeImage ? await paper.asset(group.image.src, "image") : undefined;
  const data = {
    paperId,
    part: part.part,
    numbers,
    group,
    ...(group.type === "mcq-multi" && { orderMatters: false }),
    ...(key && { accepted: numbers.map((i) => key.answers[i]) }),
    ...(passage && {
      title: passage.title,
      paragraphCount: passage.paragraphs.length,
      keywordMatches: candidates(passage, prompt(group, n)),
      evidenceNote:
        "These are lexical matches only. Check get_passage for paraphrases and before concluding NOT GIVEN.",
    }),
    ...(paper.test.type === "listening" && {
      audio: track ? ((await paper.asset(track.url, "audio"))?.path ?? null) : null,
      transcriptAvailable: Boolean(transcriptPassage),
      ...(transcriptPassage && {
        paragraphCount: transcriptPassage.paragraphs.length,
        keywordMatches: candidates(transcriptPassage, prompt(group, n)),
      }),
      evidenceNote: transcriptPassage
        ? "These are lexical matches from the listening transcript. Check get_passage for full context and paraphrases."
        : "Use the recording for verification. The answer key alone cannot establish what was said.",
    }),
    diagramPath: diagram?.path,
  };
  return { data, image: diagram?.image };
}

export async function review(paperId: string, answers: { n: number; answer: string }[]) {
  const paper = await loadPaper(paperId);
  const { test } = paper;
  const responses: ResponseMap = {};
  const selected = new Set<number>();
  const seen = new Set<number>();
  for (const { n, answer } of answers) {
    const found = findQuestion(test, n);
    if (!found || seen.has(n)) throw new RequestError("Unknown or repeated question number: " + n);
    seen.add(n);
    const { group, numbers } = found;
    numbers.forEach((i) => selected.add(i));
    if (group.type === "mcq-multi") {
      const first = numbers[0];
      const previous = responses[first];
      const choices = [
        ...(Array.isArray(previous) ? previous : []),
        ...answer
          .toUpperCase()
          .split(/[,，\s]+/)
          .filter(Boolean),
      ];
      if (
        new Set(choices).size !== choices.length ||
        choices.length > group.pick ||
        choices.some((c) => !/^[A-Z]$/.test(c) || c.charCodeAt(0) - 65 >= group.options.length)
      )
        throw new RequestError("Use distinct option letters for the choices starting at " + first);
      responses[first] = choices;
    } else responses[n] = answer;
  }
  const report = score(test, await paper.key(), responses);
  const rows = report.questions.filter((q) => selected.has(q.n));
  const byType = [...new Set(rows.map((r) => r.groupType))].map((type) => {
    const group = rows.filter((r) => r.groupType === type);
    return { type, correct: group.filter((r) => r.correct).length, total: group.length };
  });
  const mistakes = rows
    .filter((r) => !r.correct)
    .map((r) => {
      const group = findQuestion(test, r.n)!.group;
      const reason = r.blank
        ? "blank"
        : group.type === "gap" && !withinLimit(r.given, group.limit)
          ? "word_limit"
          : "key_mismatch";
      return { ...r, reason, prompt: prompt(group, r.n) };
    });
  return {
    paperId,
    correct: rows.length - mistakes.length,
    total: rows.length,
    estimatedBand: rows.length === 40 && report.total === 40 ? report.band : undefined,
    byType,
    mistakes,
    normalizedMatches: rows.filter((r) => r.lenient).map((r) => r.n),
  };
}
