import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderWorkflow } from "../render.ts";
import { AUDIT_PROMPT, BUILD_PROMPT, BUILD_REVIEW_TEMPLATE, REVIEW_PROMPT } from "../generated.ts";
import { auditPrompt, buildPrompt, buildReviewCommand, buildReviewPrompt, reviewPrompt } from "../prompts.ts";

const prompts = { build: BUILD_PROMPT, review: REVIEW_PROMPT };
const file = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("embedded prompts match prompts/ byte for byte", () => {
  assert.equal(AUDIT_PROMPT, file("prompts/audit.md"));
  assert.equal(BUILD_PROMPT, file("prompts/build.md"));
  assert.equal(REVIEW_PROMPT, file("prompts/review.md"));
});

test("default render fills in the prompts and keeps the default agents", () => {
  const out = renderWorkflow(BUILD_REVIEW_TEMPLATE, prompts);
  assert.ok(out.includes(`const BUILD_TASK = ${JSON.stringify(BUILD_PROMPT)};`));
  assert.ok(out.includes(`const REVIEW_TASK = ${JSON.stringify(REVIEW_PROMPT)};`));
  assert.match(out, /^export const meta = \{/);
  assert.equal(out.split('provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high"').length - 1, 4);
  assert.equal(out.split('provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high"').length - 1, 1);
});

test("swaps each role's agent and name, and no other call", () => {
  const out = renderWorkflow(BUILD_REVIEW_TEMPLATE, prompts, {
    implementer: { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "xhigh" },
    reviewer: { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "max" },
  });
  assert.equal(out.split('provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "xhigh"').length - 1, 4);
  assert.equal(out.split('provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "max"').length - 1, 1);
  assert.match(out, /const IMPLEMENTER_NAME = "codex";/);
  assert.match(out, /const REVIEWER_NAME = "claude-code";/);
});

test("quotes values safely", () => {
  const out = renderWorkflow(BUILD_REVIEW_TEMPLATE, prompts, { reviewerName: 'Re"viewer' });
  assert.match(out, /const REVIEWER_NAME = "Re\\"viewer";/);
});

test("refuses a template it cannot fully rewrite", () => {
  assert.throws(() => renderWorkflow("export const meta = {};", prompts), /out of sync/);
});

test("thread prompts carry the number and the verbatim task", () => {
  assert.ok(auditPrompt().endsWith(AUDIT_PROMPT));
  const build = buildPrompt(42);
  assert.ok(build.endsWith(BUILD_PROMPT));
  assert.match(build, /resolve GitHub issue #42/);
  const review = reviewPrompt(17);
  assert.ok(review.endsWith(REVIEW_PROMPT));
  assert.match(review, /Use 17 wherever the task below says <PR_NUMBER>/);
});

test("build-review command passes args and quotes script options", () => {
  assert.equal(
    buildReviewCommand({ issue: 42, scriptOptions: [] }),
    `bb workflows run --script "$(bb labs script)" --args '{"issue":42}'`,
  );
  assert.equal(
    buildReviewCommand({
      issue: 42,
      pr: 7,
      maxRounds: 2,
      scriptOptions: [["reviewer-provider", "claude-code"], ["reviewer-name", "Opus Reviewer"]],
    }),
    `bb workflows run --script "$(bb labs script --reviewer-provider claude-code --reviewer-name 'Opus Reviewer')" --args '{"issue":42,"pr":7,"maxRounds":2}'`,
  );
  assert.throws(() => buildReviewCommand({ issue: 1, scriptOptions: [["reviewer-name", "it's"]] }), /single quote/);
  assert.match(buildReviewPrompt({ issue: 42, scriptOptions: [] }), /bb workflows status <run-id>/);
});
