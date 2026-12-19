import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { reviewPayload } from "../lib/review";
import { groupQuestionNumbers, testQuestionNumbers } from "../lib/schema";
import { loadPaper, papers } from "../mcp/library";
import { questionIndex, review } from "../mcp/analysis";

test("MCP negotiates over stdio from another workspace, hides keys and handles invalid requests", async (t) => {
  const client = new Client({ name: "ielts-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("mcp/start.mjs")],
    cwd: tmpdir(),
  });
  t.after(async () => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 5);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.openWorldHint));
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
      assert.equal(info.transcriptAvailable, false);
      if (entry.paperId.startsWith("cambridge-20/")) {
        assert.match(info.audio, /\.mp3$/);
        assert.equal(content[1].type, "image");
      }
    }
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
