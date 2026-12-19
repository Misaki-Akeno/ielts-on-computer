import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GroupView } from "../components/questions/GroupView";
import { findQuestion, practiceAnswerKey, selectPracticeQuestion } from "../lib/practice";
import { answeredSet } from "../lib/progress";
import {
  AnswerKeySchema,
  TestSchema,
  groupQuestionNumbers,
  testQuestionNumbers,
  validateAgainstAnswers,
  validateTestInternals,
} from "../lib/schema";
import { score, type ResponseMap } from "../lib/scoring";

function validateStem(stem: string) {
  const qPath = stem + ".questions.json";
  const aPath = stem + ".answers.json";
  const paper = TestSchema.parse(JSON.parse(readFileSync(qPath, "utf8")));
  const answers = AnswerKeySchema.parse(JSON.parse(readFileSync(aPath, "utf8")));

  const issues = [...validateTestInternals(paper), ...validateAgainstAnswers(paper, answers)];
  assert.deepEqual(issues, [], `Validation issues in ${stem}: ${JSON.stringify(issues)}`);

  const numbers = testQuestionNumbers(paper);
  assert.equal(numbers.length, 40, `Expected 40 questions in ${stem}, got ${numbers.length}`);
  assert.deepEqual(
    numbers,
    Array.from({ length: 40 }, (_, i) => i + 1),
    `Question numbers must be 1..40 in ${stem}`,
  );

  for (const track of paper.audio ?? []) {
    assert.ok(existsSync("public" + track.url), `Missing audio file: public${track.url}`);
  }

  const responses: ResponseMap = {};
  const html = paper.parts
    .flatMap((p) =>
      p.groups.map((g) => {
        const nn = groupQuestionNumbers(g);
        if (g.image) {
          assert.ok(existsSync("public" + g.image.src), `Missing image file: public${g.image.src}`);
        }
        if (g.type === "mcq-multi") {
          const choices = nn.map((n) => [answers.answers[n]].flat()[0]);
          responses[nn[0]] = [...choices].reverse();
          assert.equal(score(paper, answers, { [nn[0]]: [choices[0]] }).raw, 1, `mcq-multi partial credit failed for ${nn}`);
          assert.equal(answeredSet(paper, { [nn[0]]: [choices[0]] }).size, 1);
        } else {
          for (const n of nn) {
            const options = [answers.answers[n]].flat();
            responses[n] = options[0].split(" / ")[0];
            for (const item of options) {
              const first = item.split(" / ")[0];
              assert.equal(
                score(paper, answers, { [n]: first }).raw,
                1,
                `Answer key rejected by scorer for Q${n}: ${JSON.stringify(first)} (limit=${g.type === "gap" ? g.limit : "n/a"})`,
              );
              if (g.type === "gap" && /^[a-z]+$/i.test(first)) {
                assert.equal(
                  score(paper, answers, { [n]: "the " + first }).raw,
                  0,
                  `Gap Q${n} unexpectedly accepted "the ${first}"`,
                );
              }
            }
          }
        }
        return renderToStaticMarkup(createElement(GroupView, { group: g }));
      }),
    )
    .join("");

  assert.doesNotMatch(html, /on your answer sheet/i, `Found "on your answer sheet" in rendered HTML for ${stem}`);

  const ids = (markup: string) =>
    Array.from(markup.matchAll(/id="q-(\d+)"/g), (m) => +m[1]).sort((a, b) => a - b);
  assert.deepEqual(ids(html), numbers, `Rendered anchor IDs mismatch in ${stem}`);
  assert.equal(score(paper, answers, responses).raw, numbers.length, `Full score check failed in ${stem}`);
  assert.equal(answeredSet(paper, responses).size, numbers.length, `Answered count mismatch in ${stem}`);

  for (const n of numbers) {
    const choice = findQuestion(paper, n);
    assert.ok(choice, `findQuestion failed for Q${n}`);
    const single = selectPracticeQuestion(paper, choice.numbers[0]);
    assert.ok(single, `selectPracticeQuestion failed for Q${n}`);
    assert.ok(testQuestionNumbers(single).includes(n));
    assert.equal(choice.group.type === "mcq-multi" || choice.numbers.length === 1, true);
    const group = single.parts[0].groups[0];
    assert.deepEqual(ids(renderToStaticMarkup(createElement(GroupView, { group }))), choice.numbers);
    const report = score(single, practiceAnswerKey(answers, single), responses);
    assert.equal(report.raw, choice.numbers.length);
  }
}

const stems = process.argv.slice(2);
if (stems.length === 0) {
  console.error("Usage: npx tsx scripts/validate-paper.ts <stem> [...]");
  process.exit(1);
}

let failed = 0;
for (const stem of stems) {
  try {
    validateStem(stem);
    console.log(`OK: ${stem}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${stem}\n`, err instanceof Error ? err.message : err);
  }
}
process.exit(failed > 0 ? 1 : 0);
