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

test("MCP negotiates over stdio from another workspace, exposes 10 read-only tools and handles invalid requests", async (t) => {
  const client = new Client({ name: "ielts-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("mcp/start.mjs")],
    cwd: tmpdir(),
  });
  t.after(async () => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.openWorldHint));
  const toolNames = new Set(tools.map((t) => t.name));
  for (const expected of [
    "list_papers",
    "find_questions",
    "get_question",
    "get_passage",
    "review_answers",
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
    assert.equal(payload.result?.tools?.length, 10);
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
