import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { POST as mcpPost } from "../app/api/mcp/route";
import { reviewPayload } from "../lib/review";
import { groupQuestionNumbers, testQuestionNumbers } from "../lib/schema";
import { loadPaper, papers } from "../mcp/library";
import { questionIndex, review } from "../mcp/analysis";
import { analyzeActiveSessionPayload } from "../mcp/study";

test("MCP negotiates over stdio from another workspace, exposes 11 read-only tools and handles invalid requests", async (t) => {
  const client = new Client({ name: "ielts-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("mcp/start.mjs")],
    cwd: tmpdir(),
  });
  t.after(async () => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 11);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.openWorldHint));
  const toolNames = new Set(tools.map((t) => t.name));
  for (const expected of [
    "list_papers",
    "find_questions",
    "get_question",
    "get_passage",
    "review_answers",
    "get_active_session",
    "list_attempts",
    "get_attempt",
    "get_mistakes",
    "get_statistics",
    "get_practice_set",
  ]) {
    assert.ok(toolNames.has(expected), `missing tool ${expected}`);
  }
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args });
    assert.ok(!response.isError, JSON.stringify(response.content).slice(0, 200));
    const content = response.content as { type: string; text: string }[];
    return JSON.parse(content[0].text);
  }
  const { papers } = await call("list_papers", { type: "reading" });
  const paperId = papers[0].paperId;
  const { questions } = await call("find_questions", { paperId, part: 1 });
  const n = questions[0].numbers[0];
  const hidden = await call("get_question", { paperId, n });
  assert.ok(!("accepted" in hidden));
  assert.equal(hidden.part, 1);
  const solution = await call("get_question", { paperId, n, revealAnswer: true });
  assert.ok(solution.accepted.length);
  assert.deepEqual({ ...solution, accepted: undefined }, { ...hidden, accepted: undefined });
  const reading = await call("get_passage", { paperId, part: 1, numbers: [1] });
  assert.equal(reading.paragraphs.length, 1);
  assert.equal(reading.paragraphs[0].paragraph, 1);
  const report = await call("review_answers", { paperId, answers: [{ n, answer: "" }] });
  assert.equal(report.mistakes[0].reason, "blank");
  assert.ok(!("estimatedBand" in report));
  for (const args of [
    { paperId: "../package", n },
    { paperId, n: 0 },
    { paperId, n: 201 },
  ]) {
    assert.ok((await client.callTool({ name: "get_question", arguments: args })).isError);
  }
  const listening = (await call("list_papers", { type: "listening" })).papers;
  for (const entry of listening) {
    const { test } = await loadPaper(entry.paperId);
    for (const part of test.parts) {
      const group = part.groups.find((g) => g.image);
      if (!group) continue;
      const out = await client.callTool({
        name: "get_question",
        arguments: { paperId: entry.paperId, n: groupQuestionNumbers(group)[0], includeImage: true },
      });
      const content = out.content as { type: string; text: string }[];
      const info = JSON.parse(content[0].text);
      const hasTranscript = Boolean(part.transcript?.length);
      assert.equal(info.transcriptAvailable, hasTranscript);
      if (hasTranscript) {
        const script = await call("get_passage", { paperId: entry.paperId, part: part.part });
        assert.equal(script.paragraphs.length, part.transcript!.length);
      }
      if (entry.paperId.startsWith("cambridge-20/")) {
        assert.match(info.audio, /\.mp3$/);
        assert.equal(content[1].type, "image");
      }
    }
  }

  // Without DATABASE_URL in offline test mode, DB-backed tools return a clean error while get_practice_set still works.
  const noDb = await client.callTool({ name: "list_attempts", arguments: {} });
  assert.ok(noDb.isError);
  const practiceSet = await call("get_practice_set", { type: "reading", count: 3 });
  assert.ok(practiceSet.count > 0 && practiceSet.count <= 3);
  assert.ok(practiceSet.targetCategory);
});

test("remote Streamable HTTP /api/mcp enforces Bearer auth and serves tools/list", async () => {
  const prevToken = process.env.MCP_AUTH_TOKEN;
  try {
    delete process.env.MCP_AUTH_TOKEN;
    const disabled = await mcpPost(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    assert.equal(disabled.status, 503);

    process.env.MCP_AUTH_TOKEN = "test-secret-token-123";
    const unauth = await mcpPost(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    assert.equal(unauth.status, 401);

    const wrongToken = await mcpPost(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    assert.equal(wrongToken.status, 401);

    const ok = await mcpPost(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer test-secret-token-123",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      }),
    );
    assert.equal(ok.status, 200);
    const payload = (await ok.json()) as { result?: { tools?: { name: string }[] } };
    assert.equal(payload.result?.tools?.length, 11);
  } finally {
    if (prevToken === undefined) delete process.env.MCP_AUTH_TOKEN;
    else process.env.MCP_AUTH_TOKEN = prevToken;
  }
});

test("review export covers the installed papers, grouped choices and single-answer scoring", async () => {
  for (const { paperId } of await papers()) {
    const paper = await loadPaper(paperId);
    const { test } = paper;
    const key = await paper.key();
    const numbers = testQuestionNumbers(test);
    const index = questionIndex(test);
    assert.deepEqual(
      index.flatMap((q) => q.numbers).sort((a, b) => a - b),
      numbers,
    );
    const responses: Record<number, string | string[]> = {};
    for (const item of index) {
      const values = item.numbers.map((n) => [key.answers[n]].flat()[0].split(" / ")[0]);
      responses[item.numbers[0]] = item.type === "mcq-multi" ? values.reverse() : values[0];
    }
    const payload = reviewPayload(paperId, test, responses);
    assert.deepEqual(Object.keys(payload), ["paperId", "answers"]);
    const graded = await review(payload.paperId, payload.answers);
    assert.equal(graded.correct, numbers.length, paperId);
    assert.deepEqual(graded.mistakes, []);
    const multi = index.find((q) => q.type === "mcq-multi");
    if (multi) {
      const n = multi.numbers[0];
      const [first] = responses[n] as string[];
      const partial = await review(paperId, [{ n, answer: first }]);
      assert.equal(partial.correct, 1);
      assert.equal(partial.total, multi.numbers.length);
      await assert.rejects(review(paperId, [{ n, answer: first + "," + first }]));
    }
    const gap = index.find((q) => q.type === "gap");
    if (gap) {
      const n = gap.numbers[0];
      const single = await review(paperId, [{ n, answer: "" }]);
      assert.equal(single.total, 1);
      assert.equal(single.mistakes[0].reason, "blank");
      await assert.rejects(
        review(paperId, [
          { n, answer: "x" },
          { n, answer: "y" },
        ]),
      );
    }
  }
});

test("analyzeActiveSessionPayload grades only completed or answered parts without spoiling remaining parts", async () => {
  const empty = await analyzeActiveSessionPayload(null);
  assert.equal(empty.hasActiveSession, false);

  const mockPaper = {
    formatVersion: 1 as const,
    type: "listening" as const,
    title: "Cambridge Mock Listening",
    durationSeconds: 1800,
    audio: [1, 2, 3, 4].map((p) => ({ part: p, url: `/a/p${p}.mp3` })),
    parts: [1, 2, 3, 4].map((p) => ({
      part: p,
      heading: `Part ${p}`,
      groups: [
        {
          type: "gap" as const,
          questions: [
            { n: (p - 1) * 2 + 1, prompt: `Q${(p - 1) * 2 + 1}` },
            { n: (p - 1) * 2 + 2, prompt: `Q${(p - 1) * 2 + 2}` },
          ],
        },
      ],
    })),
  };
  const mockKey = {
    formatVersion: 1 as const,
    answers: {
      "1": "alpha",
      "2": "beta",
      "3": "gamma",
      "4": "delta",
      "5": "epsilon",
      "6": "zeta",
      "7": "eta",
      "8": "theta",
    },
  };
  const loader = async () => ({ test: mockPaper, key: async () => mockKey });

  // Day 1: single-part session completed Parts 1 & 3, started a draft answer on Part 2.
  const singlePartPayload = {
    attemptId: "att-day1",
    paperId: "mock/test-1-listening",
    startedAt: 1000,
    updatedAt: 2000,
    partSession: { completedParts: [1, 3], stage: "hub" as const, lastCompletedPart: 3 },
    responses: {
      1: "alpha",
      2: "wrong-beta",
      3: "draft-in-part-2",
      5: "epsilon",
      6: "zeta",
    },
    partTimeMs: { 1: 300_000, 3: 420_000 },
    flagged: [2, 3],
    highlights: [
      { part: 1, area: "questions", start: 0, end: 5 },
      { part: 2, area: "questions", start: 0, end: 5 },
    ],
    notes: [
      { id: "n1", part: 1, area: "questions", start: 0, end: 5, text: "Check spelling" },
      { id: "n2", part: 2, area: "questions", start: 0, end: 5, text: "Draft note" },
    ],
  };

  const day1 = await analyzeActiveSessionPayload(singlePartPayload, {}, loader);
  assert.equal(day1.hasActiveSession, true);
  assert.equal(day1.mode, "single_part");
  assert.deepEqual(day1.completedParts, [1, 3]);
  assert.deepEqual(day1.reviewedParts, [1, 3]);
  assert.deepEqual(day1.remainingParts, [2, 4]);
  assert.equal(day1.total, 4);
  assert.equal(day1.raw, 3);
  assert.equal(day1.wrongCount, 1);
  assert.deepEqual(
    day1.questions.map((q) => q.n),
    [1, 2, 5, 6],
  );
  // Notes, flags, and highlights from uncompleted Part 2 must not leak.
  assert.deepEqual(day1.flagged, [2]);
  assert.equal(day1.notes?.length, 1);
  assert.equal(day1.notes?.[0].part, 1);
  assert.equal(day1.highlightCount, 1);

  const day1WrongOnly = await analyzeActiveSessionPayload(
    singlePartPayload,
    { onlyWrong: true },
    loader,
  );
  assert.equal(day1WrongOnly.hasActiveSession, true);
  assert.deepEqual(
    day1WrongOnly.questions.map((q) => q.n),
    [2],
  );

  // Regular full-exam mode without partSession defaults to parts that have answers.
  const regularPayload = {
    attemptId: "att-regular",
    paperId: "mock/test-1-listening",
    startedAt: 1000,
    updatedAt: 2000,
    responses: { 1: "alpha", 5: "wrong" },
  };
  const regular = await analyzeActiveSessionPayload(regularPayload, {}, loader);
  assert.equal(regular.hasActiveSession, true);
  assert.equal(regular.mode, "exam");
  assert.deepEqual(regular.reviewedParts, [1, 3]);
  assert.deepEqual(regular.remainingParts, [2, 4]);
  assert.equal(regular.total, 4);
  assert.equal(regular.raw, 1);
});
