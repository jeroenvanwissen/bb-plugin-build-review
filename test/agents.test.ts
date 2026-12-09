import { test } from "node:test";
import assert from "node:assert/strict";
import { COPILOT, resolveRole, vendorOf, type Catalog, type CatalogModel } from "../agents.ts";

const high = [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }];
const MODELS: Record<string, CatalogModel[]> = {
  "claude-code": [{ id: "claude-opus-5-5", isDefault: true, supportedReasoningEfforts: high }],
  codex: [{ id: "gpt-6.2-sol", isDefault: true, supportedReasoningEfforts: high }],
  [COPILOT]: [
    { id: "claude-sonnet-5-5", isDefault: true, supportedReasoningEfforts: [] },
    { id: "gpt-6.2", supportedReasoningEfforts: [] },
  ],
};

function catalog(available: string[]): Catalog {
  return {
    async available(p) {
      return available.includes(p);
    },
    async models(p) {
      return MODELS[p] ?? null;
    },
  };
}

const ALL = ["claude-code", "codex", COPILOT];

test("defaults: Claude builds, Codex reviews", async () => {
  const c = catalog(ALL);
  const builder = await resolveRole("builder", c);
  assert.equal(builder.provider, "claude-code");
  const reviewer = await resolveRole("reviewer", c, builder);
  assert.equal(reviewer.provider, "codex");
  assert.deepEqual(reviewer.skipped, []);
});

test("builder falls back to Codex, then Copilot", async () => {
  assert.equal((await resolveRole("builder", catalog(["codex", COPILOT]))).provider, "codex");
  const copilot = await resolveRole("builder", catalog([COPILOT]));
  assert.equal(copilot.provider, COPILOT);
  assert.match(copilot.skipped.join(), /Claude.*not available.*Codex.*not available/);
});

test("reviewer falls back to Copilot with a model from another vendor than the builder", async () => {
  const c = catalog(["claude-code", COPILOT]);
  const builder = await resolveRole("builder", c);
  const reviewer = await resolveRole("reviewer", c, builder);
  assert.equal(reviewer.provider, COPILOT);
  assert.equal(reviewer.model, "gpt-6.2");
});

test("reviewer falls back to Claude when Codex and Copilot are missing, unless Claude builds", async () => {
  const onlyClaude = catalog(["claude-code"]);
  assert.equal((await resolveRole("reviewer", onlyClaude)).provider, "claude-code");
  const builder = await resolveRole("builder", catalog(["codex", "claude-code"]), { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high" });
  assert.equal(builder.provider, "claude-code");
});

test("with Claude down, Codex builds and Copilot reviews with a Claude model", async () => {
  const c = catalog(["codex", COPILOT]);
  const builder = await resolveRole("builder", c);
  assert.equal(builder.provider, "codex");
  const reviewer = await resolveRole("reviewer", c, builder);
  assert.equal(reviewer.provider, COPILOT);
  assert.equal(vendorOf(reviewer.model), "anthropic");
});

test("accepts the same provider only when nothing else is available", async () => {
  const c = catalog(["codex"]);
  const builder = await resolveRole("builder", c);
  const reviewer = await resolveRole("reviewer", c, builder);
  assert.equal(reviewer.provider, "codex");
});

test("reasoning falls back to what the model supports", async () => {
  const c = catalog([COPILOT]);
  const r = await resolveRole("builder", c);
  assert.equal(r.reasoningLevel, "high");
  const custom: Catalog = {
    available: async () => true,
    models: async () => [{ id: "claude-opus-5-5", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }] }],
  };
  assert.equal((await resolveRole("builder", custom)).reasoningLevel, "medium");
});

test("no agent at all is an error naming each skip", async () => {
  await assert.rejects(resolveRole("builder", catalog([])), /no builder agent is available: Claude.*Codex.*Copilot/);
});
