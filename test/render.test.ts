import { test } from "node:test";
import assert from "node:assert/strict";
import { renderWorkflow } from "../render.ts";
import { BUILD_REVIEW_TEMPLATE } from "../workflow-source.generated.ts";

test("defaults leave the template unchanged", () => {
  assert.equal(renderWorkflow(BUILD_REVIEW_TEMPLATE), BUILD_REVIEW_TEMPLATE);
});

test("swaps each role's agent and name, and no other call", () => {
  const out = renderWorkflow(BUILD_REVIEW_TEMPLATE, {
    implementer: { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "xhigh" },
    reviewer: { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "max" },
  });
  assert.equal(out.split('provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "xhigh"').length - 1, 3);
  assert.equal(out.split('provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "max"').length - 1, 1);
  assert.match(out, /const IMPLEMENTER_NAME = "codex";/);
  assert.match(out, /const REVIEWER_NAME = "claude-code";/);
});

test("quotes values safely", () => {
  const out = renderWorkflow(BUILD_REVIEW_TEMPLATE, { reviewerName: 'Re"viewer' });
  assert.match(out, /const REVIEWER_NAME = "Re\\"viewer";/);
});

test("refuses a template it cannot fully rewrite", () => {
  assert.throws(() => renderWorkflow("export const meta = {};"), /out of sync/);
});
