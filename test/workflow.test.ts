// Runs the rendered build-review workflow with scripted agents, to check that
// the loop ends and why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderWorkflow } from "../render.ts";
import { BUILD_PROMPT, BUILD_REVIEW_TEMPLATE, REVIEW_PROMPT } from "../generated.ts";

const SOURCE = renderWorkflow(BUILD_REVIEW_TEMPLATE, { build: BUILD_PROMPT, review: REVIEW_PROMPT }).replace("export const meta", "const meta");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

type Point = { id?: string; severity: "blocking" | "nit"; regression?: boolean; description?: string };
type Review = Point[];
type Fix = { addressed: string[]; disputed?: Array<{ id: string; reason: string }>; headSha?: string };

interface Run {
  result: any;
  prompts: Record<string, string>;
  calls: string[];
}

async function run(reviews: Review[], fixes: Fix[] = [], args: unknown = { issue: 7 }): Promise<Run> {
  const prompts: Record<string, string> = {};
  const calls: string[] = [];
  let fixN = 0;
  let sha = 0;
  const agent = async (prompt: string, opts: { label: string }) => {
    calls.push(opts.label);
    prompts[opts.label] = prompt;
    if (/resolve issue/.test(opts.label)) return { blocked: false, prNumber: 3, prUrl: "https://x/pr/3", branch: "fix/issue-7-x", headSha: "sha0", summary: "s" };
    const review = /: review round (\d+)/.exec(opts.label);
    if (review) {
      const points = reviews[Number(review[1]) - 1];
      if (!points) throw new Error(`no scripted review for ${opts.label}`);
      const issues = points.map((p) => ({ description: "d", ...p }));
      const blocking = issues.some((i) => i.severity === "blocking");
      return { blocked: false, verdict: blocking ? "changes_requested" : "approve", summary: "r", reviewedSha: `sha${sha}`, issues };
    }
    if (/address review/.test(opts.label)) {
      const fix = fixes[fixN++] ?? { addressed: [] };
      sha += 1;
      return { blocked: false, summary: "f", headSha: fix.headSha ?? `sha${sha}`, addressed: fix.addressed, disputed: fix.disputed ?? [] };
    }
    if (/Hand off/.test(opts.label)) return { posted: true, url: "https://x/pr/3#c" };
    throw new Error(`unexpected agent ${opts.label}`);
  };
  const fn = new AsyncFunction("args", "agent", "log", "phase", SOURCE);
  const result = await fn(args, agent, () => {}, () => {});
  return { result, prompts, calls };
}

const B = (id: string, extra: Partial<Point> = {}): Point => ({ id, severity: "blocking", ...extra });

test("approves when the second review finds the blocking point fixed", async () => {
  const { result, calls } = await run([[B("R1-1")], []], [{ addressed: ["R1-1"] }]);
  assert.equal(result.status, "approved");
  assert.equal(result.rounds.length, 2);
  assert.ok(!calls.some((c) => /Hand off/.test(c)));
});

test("a new non-regression blocking point after round 1 becomes a nit, so the PR is approved", async () => {
  const { result, prompts } = await run([[B("R1-1")], [B("R2-1")]], [{ addressed: ["R1-1"] }]);
  assert.equal(result.status, "approved");
  assert.deepEqual(result.rounds[1].downgraded, ["R2-1"]);
  assert.match(prompts["Codex: review round 2"]!, /git diff sha0\.\.HEAD/);
});

test("a regression in the new commits still blocks", async () => {
  const { result } = await run([[B("R1-1")], [B("R2-1", { regression: true })], []], [{ addressed: ["R1-1"] }, { addressed: ["R2-1"] }]);
  assert.equal(result.status, "approved");
  assert.deepEqual(result.rounds[1].blocking, ["R2-1"]);
});

test("deadlock: the reviewer keeps a disputed point", async () => {
  const { result, calls, prompts } = await run([[B("R1-1")], [B("R1-1")]], [{ addressed: [], disputed: [{ id: "R1-1", reason: "intended" }] }]);
  assert.equal(result.status, "needs_human");
  assert.equal(result.stopReason, "deadlock");
  assert.equal(calls.at(-1), "Hand off PR #3 to a human");
  assert.match(prompts["Hand off PR #3 to a human"]!, /R1-1: intended/);
  assert.equal(result.handoffComment, "https://x/pr/3#c");
});

test("fix_failed: the same point survives two claimed fixes", async () => {
  const { result } = await run(
    [[B("R1-1"), B("R1-2")], [B("R1-1")], [B("R1-1")]],
    [{ addressed: ["R1-1", "R1-2"] }, { addressed: ["R1-1"] }],
  );
  assert.equal(result.stopReason, "fix_failed");
  assert.equal(result.rounds.length, 3);
});

test("no_progress: fixes reported but the head did not move", async () => {
  const { result, calls } = await run([[B("R1-1")]], [{ addressed: ["R1-1"], headSha: "sha0" }]);
  assert.equal(result.stopReason, "no_progress");
  assert.equal(calls.filter((c) => /: review round/.test(c)).length, 1);
});

test("not_converging: two reviews in a row without fewer blocking points", async () => {
  const { result } = await run(
    [[B("R1-1")], [B("R2-1", { regression: true })], [B("R3-1", { regression: true })]],
    [{ addressed: ["R1-1"] }, { addressed: ["R2-1"] }],
  );
  assert.equal(result.stopReason, "not_converging");
  assert.equal(result.rounds.length, 3);
});

test("max_rounds ends the loop and hands off", async () => {
  const { result, calls } = await run([[B("R1-1"), B("R1-2")], [B("R1-2")]], [{ addressed: ["R1-1"] }], { issue: 7, maxRounds: 2 });
  assert.equal(result.stopReason, "max_rounds");
  assert.equal(calls.at(-1), "Hand off PR #3 to a human");
});

test("maxRounds is capped at 10 inside the workflow", async () => {
  await assert.rejects(run([], [], { issue: 7, maxRounds: 1000 }), /from 1 to 10/);
});
