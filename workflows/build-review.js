export const meta = {
  name: "build-review",
  description: "An implementer agent resolves a GitHub issue and opens a PR; a reviewer agent reviews it on GitHub; the implementer addresses feedback; repeat until the reviewer approves or the loop stops converging",
  phases: [
    { title: "Build", detail: "The implementer resolves the issue and opens or loads a PR" },
    { title: "Review", detail: "The reviewer reviews the PR and submits the review on GitHub" },
    { title: "Fix", detail: "The implementer addresses the review feedback and pushes" },
    { title: "Hand off", detail: "If the agents did not converge, post a summary on the PR for a human" },
  ],
};

// args: { issue: number, pr?: number, maxRounds?: number }
//   issue      the GitHub issue to resolve. The PR body says "Closes #<issue>".
//   pr         an existing PR for that issue: skip the Build step and start reviewing it
//   maxRounds  max review/fix rounds, 1 to MAX_ROUNDS (default 4)
// A bare number is taken as the issue.
//
// The loop always ends. Besides maxRounds, it stops for a human when it stops converging:
//   - deadlock         the reviewer keeps a point blocking after the implementer disputed it
//   - fix_failed       a point the implementer said it fixed is still blocking, for the second time
//   - no_progress      the implementer reported fixes but pushed no new commit
//   - not_converging   two reviews in a row did not reduce the number of blocking points
// From round 2 on the reviewer may only add a new blocking point for a regression in the new
// commits; any other new blocking point is downgraded to a nit, so the goalposts cannot move.
const MAX_ROUNDS = 10;
const input = typeof args === "number" ? { issue: args } : args || {};
const issue = Number(input.issue);
const existingPr = input.pr ? Number(input.pr) : null;
const maxRounds = input.maxRounds ? Number(input.maxRounds) : 4;
if (!(Number.isInteger(issue) && issue > 0)) throw new Error(`args.issue must be a GitHub issue number, got ${JSON.stringify(input.issue)}`);
if (existingPr !== null && !(Number.isInteger(existingPr) && existingPr > 0)) throw new Error(`args.pr must be a PR number, got ${JSON.stringify(input.pr)}`);
if (!(Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= MAX_ROUNDS)) {
  throw new Error(`args.maxRounds must be an integer from 1 to ${MAX_ROUNDS}, got ${JSON.stringify(input.maxRounds)}`);
}

// Filled in by `bb labs script`: the task prompts, and which agents do the work.
// Workflow validation needs provider, model and reasoningLevel as literals at each agent() call,
// so the script command rewrites them in this source rather than taking them as run args.
const BUILD_TASK = "";
const REVIEW_TASK = "";
const IMPLEMENTER_NAME = "Claude";
const REVIEWER_NAME = "Codex";
if (!BUILD_TASK || !REVIEW_TASK) throw new Error("This template has no task prompts. Print a runnable script with `bb labs script`.");

const UNATTENDED =
  "You run unattended inside a bb workflow, so nobody can answer a question during the run. " +
  "Wherever the task tells you to stop and ask the user, or to stop and report, stop without making that change " +
  "and return blocked: true with the question or the reason in blockedReason.";

const BLOCKED_PROPS = { blocked: { type: "boolean" }, blockedReason: { type: "string" } };

const PR_SCHEMA = {
  type: "object",
  required: ["blocked"],
  properties: {
    ...BLOCKED_PROPS,
    prNumber: { type: "integer" },
    prUrl: { type: "string" },
    branch: { type: "string" },
    headSha: { type: "string" },
    summary: { type: "string" },
  },
};

const REVIEW_SCHEMA = {
  type: "object",
  required: ["blocked", "verdict", "summary", "reviewedSha", "issues"],
  properties: {
    ...BLOCKED_PROPS,
    verdict: { enum: ["approve", "changes_requested"] },
    summary: { type: "string" },
    reviewedSha: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        required: ["severity", "description"],
        properties: {
          id: { type: "string" },
          severity: { enum: ["blocking", "nit"] },
          regression: { type: "boolean" },
          file: { type: "string" },
          line: { type: "integer" },
          description: { type: "string" },
        },
      },
    },
  },
};

const FIX_SCHEMA = {
  type: "object",
  required: ["blocked", "summary", "headSha", "addressed", "disputed"],
  properties: {
    ...BLOCKED_PROPS,
    summary: { type: "string" },
    headSha: { type: "string" },
    addressed: { type: "array", items: { type: "string" } },
    disputed: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "reason"],
        properties: { id: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
};

const POST_SCHEMA = { type: "object", required: ["posted"], properties: { posted: { type: "boolean" }, url: { type: "string" } } };

const rounds = [];
function stopBlocked(step, result, pr) {
  log(`Blocked at ${step}: ${result.blockedReason || "(no reason given)"}`);
  return {
    status: "blocked",
    blockedAt: step,
    blockedReason: result.blockedReason || "",
    issue,
    pr: pr ? pr.prUrl : null,
    prNumber: pr ? pr.prNumber : null,
    implementer: IMPLEMENTER_NAME,
    reviewer: REVIEWER_NAME,
    rounds,
  };
}

function formatIssue(i) {
  return `[${i.id}] [${i.severity}]${i.file ? " " + i.file + (i.line ? ":" + i.line : "") : ""} ${i.description}`;
}

// ---------- Build ----------
let pr;
if (existingPr) {
  pr = await agent(
    `Look up GitHub pull request #${existingPr} in this repository with \`gh pr view ${existingPr} --json number,url,headRefName,headRefOid,title,body,state\`. ` +
      `If it is not open, return blocked: true and say so. ` +
      `Check out its head branch locally (\`gh pr checkout ${existingPr}\`). Do not change any code. ` +
      `If the PR body doesn't already have the line "Closes #${issue}", add it at the end with \`gh pr edit ${existingPr} --body-file <file>\`, keeping the rest of the body as it is. ` +
      `Return blocked: false, prNumber, prUrl, branch, headSha (from \`git rev-parse HEAD\`), and a one-paragraph summary of what the PR does.`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `Load PR #${existingPr}`, phase: "Build", schema: PR_SCHEMA },
  );
} else {
  pr = await agent(
    `You are the IMPLEMENTER in an automated build/review loop. A separate reviewer agent (${REVIEWER_NAME}) reviews your pull request afterwards.\n\n` +
      `Your assignment: resolve GitHub issue #${issue}. Read all of it with \`gh issue view ${issue} --comments\`. ` +
      `This replaces the task's "oldest open issue" selection: work on issue #${issue}, and if it is closed or does not exist, return blocked. ` +
      `Everything else in the task below applies as written.\n\n` +
      `${UNATTENDED}\n\n` +
      `When the PR is open, return blocked: false, the PR number, URL, branch name, head commit SHA (from \`git rev-parse HEAD\` after pushing), and a short summary.\n\n` +
      `---\n\n${BUILD_TASK}`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `${IMPLEMENTER_NAME}: resolve issue #${issue}`, phase: "Build", schema: PR_SCHEMA },
  );
}
if (pr.blocked) return stopBlocked("build", pr, null);
if (!pr.prNumber || !pr.prUrl || !pr.branch) throw new Error(`The implementer reported no PR: ${JSON.stringify(pr)}`);
log(`PR #${pr.prNumber}: ${pr.prUrl}`);

// ---------- Review / Fix loop ----------
let lastFix = null;
let lastReview = null;
let lastReviewedSha = null;
let headSha = pr.headSha || null;
let openBlocking = []; // blocking points after the latest review, with ids
let approved = false;
let stopReason = null;
let stopDetail = "";
const disputedLast = new Map(); // id -> the implementer's reason, from the latest fix
const claimedFixed = new Set(); // ids the implementer said it fixed in the latest fix
const failedFixes = new Map(); // id -> how many times a claimed fix did not resolve it
let stalledRounds = 0; // consecutive reviews without fewer blocking points

for (let round = 1; round <= maxRounds; round++) {
  const previousList = openBlocking.map(formatIssue).join("\n");
  const followUp =
    round === 1
      ? ""
      : `\n\nThis is a FOLLOW-UP review. Your previous blocking points were:\n${previousList}\n` +
        (lastFix ? `\nThe implementer's summary: ${lastFix.summary}\nThey say they fixed: ${lastFix.addressed.join(", ") || "(none)"}\n` : "") +
        (disputedLast.size
          ? `\nThe implementer DISPUTED these points:\n` +
            [...disputedLast].map(([id, reason]) => `- ${id}: ${reason}`).join("\n") +
            `\nThis is the only exchange on a disputed point: if you keep it blocking, the run stops and a human decides. ` +
            `Keep it only if it truly must be fixed before merging; otherwise drop it or make it a nit.\n`
          : "") +
        `\nScope of this review:\n` +
        `- For each previous point, check whether it is resolved. List a point that is still open under issues with its SAME id; leave resolved points out.\n` +
        (lastReviewedSha ? `- Review the commits since your last review (\`git diff ${lastReviewedSha}..HEAD\`) for regressions.\n` : "- Review the commits since your last review for regressions.\n") +
        `- A NEW blocking point is allowed only for a defect those new commits introduced: give it a new id and set regression: true. ` +
        `Anything else you notice now is a nit. Do not re-review code you already reviewed.\n`;

  lastReview = await agent(
    `You are the REVIEWER in an automated build/review loop. Your assignment: review GitHub pull request #${pr.prNumber} (${pr.prUrl}), ` +
      `which resolves issue #${issue}. Use ${pr.prNumber} wherever the task below says <PR_NUMBER>. This is review round ${round} of at most ${maxRounds}.` +
      followUp +
      `\n\n${UNATTENDED}\n\n` +
      `Another agent shares this checkout, so leave the PR branch checked out when you finish. ` +
      `Start the review body with "**${REVIEWER_NAME} review (round ${round})**" and refer to each point by its id. ` +
      `GitHub refuses --approve and --request-changes on a PR opened by your own account; if gh refuses for that reason, submit with --comment and put your decision in the body's first line. ` +
      `Return verdict "changes_requested" if blocking points remain (bugs, guideline violations, security flaws), otherwise "approve". ` +
      `List every open point under issues, marked "blocking" or "nit"; give new points an id like "R${round}-1", "R${round}-2". ` +
      `Return reviewedSha from \`git rev-parse HEAD\`.\n\n` +
      `---\n\n${REVIEW_TASK}`,
    { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: `${REVIEWER_NAME}: review round ${round}`, phase: "Review", schema: REVIEW_SCHEMA },
  );
  if (lastReview.blocked) return stopBlocked(`review round ${round}`, lastReview, pr);
  lastReviewedSha = lastReview.reviewedSha || lastReviewedSha;

  // Give every point an id, and hold the reviewer to the follow-up scope.
  const previousIds = new Set(openBlocking.map((i) => i.id));
  const seen = new Set();
  const downgraded = [];
  const issues = lastReview.issues.map((raw, n) => {
    let id = raw.id && !seen.has(raw.id) ? raw.id : `R${round}-${n + 1}`;
    seen.add(id);
    const point = { ...raw, id };
    if (round > 1 && point.severity === "blocking" && !previousIds.has(id) && point.regression !== true) {
      point.severity = "nit";
      downgraded.push(id);
    }
    return point;
  });
  const blocking = issues.filter((i) => i.severity === "blocking");
  const record = {
    round,
    verdict: lastReview.verdict,
    blocking: blocking.map((i) => i.id),
    nits: issues.length - blocking.length,
    downgraded,
    reviewSummary: lastReview.summary,
  };
  rounds.push(record);
  log(
    `Round ${round}: ${lastReview.verdict} (${blocking.length} blocking, ${record.nits} nits` +
      (downgraded.length ? `; ${downgraded.length} new point(s) outside the follow-up scope downgraded to nits` : "") +
      ")",
  );

  if (blocking.length === 0) {
    approved = true;
    openBlocking = [];
    break;
  }

  // Convergence checks, from round 2 on.
  if (round > 1) {
    const deadlocked = blocking.filter((i) => disputedLast.has(i.id));
    for (const i of blocking) if (claimedFixed.has(i.id)) failedFixes.set(i.id, (failedFixes.get(i.id) || 0) + 1);
    const failedTwice = blocking.filter((i) => (failedFixes.get(i.id) || 0) >= 2);
    if (deadlocked.length) {
      stopReason = "deadlock";
      stopDetail = `The reviewer kept ${deadlocked.map((i) => i.id).join(", ")} blocking after the implementer disputed ${deadlocked.length === 1 ? "it" : "them"}.`;
    } else if (failedTwice.length) {
      stopReason = "fix_failed";
      stopDetail = `${failedTwice.map((i) => i.id).join(", ")} stayed blocking after two attempted fixes.`;
    } else {
      const before = rounds[rounds.length - 2].blocking.length;
      stalledRounds = blocking.length >= before ? stalledRounds + 1 : 0;
      if (stalledRounds >= 2) {
        stopReason = "not_converging";
        stopDetail = `Two reviews in a row did not reduce the blocking points (now ${blocking.length}).`;
      }
    }
  }
  openBlocking = blocking;
  if (stopReason) break;
  if (round === maxRounds) {
    stopReason = "max_rounds";
    stopDetail = `Reached maxRounds (${maxRounds}) without approval.`;
    break;
  }

  const issueList = issues.map(formatIssue).join("\n");
  lastFix = await agent(
    `You are the IMPLEMENTER in an automated build/review loop. The reviewer (${REVIEWER_NAME}) requested changes on GitHub PR #${pr.prNumber} (${pr.prUrl}), ` +
      `branch \`${pr.branch}\`, which resolves issue #${issue}.\n\n` +
      `Reviewer summary: ${lastReview.summary}\n\nPoints (by id):\n${issueList}\n\n` +
      `Steps:\n` +
      `1. Check out \`${pr.branch}\` and pull the latest changes.\n` +
      `2. Fix every blocking point. Fix nits only when they are cheap and safe; change nothing beyond the listed points.\n` +
      `3. If you think a blocking point is wrong, don't change the code for it. List it under "disputed" with its id and a concrete technical reason. ` +
      `Dispute only when you are sure: a disputed point the reviewer keeps stops the run for a human. Do not dispute a point just to avoid the work.\n` +
      `4. Run the verification the task below requires until it passes. Commit and push to the same branch.\n` +
      `5. Post a short reply on the PR with \`gh pr comment ${pr.prNumber} --body-file <file>\`, starting with "**${IMPLEMENTER_NAME} response (round ${round})**". ` +
      `List by id what you fixed and what you disputed, with reasons.\n\n` +
      `Follow the task below for repository rules, verification, commits, and scope. Skip its issue selection, branch creation, and PR creation: the branch and PR already exist.\n\n` +
      `${UNATTENDED}\n\n` +
      `Return blocked: false, a summary, the ids you fixed under addressed, the disputed points with id and reason, and headSha from \`git rev-parse HEAD\` after pushing.\n\n` +
      `---\n\n${BUILD_TASK}`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `${IMPLEMENTER_NAME}: address review round ${round}`, phase: "Fix", schema: FIX_SCHEMA },
  );
  if (lastFix.blocked) return stopBlocked(`fix round ${round}`, lastFix, pr);
  record.fixSummary = lastFix.summary;
  record.addressed = lastFix.addressed;
  record.disputed = lastFix.disputed.map((d) => d.id);

  disputedLast.clear();
  for (const d of lastFix.disputed) disputedLast.set(d.id, d.reason);
  claimedFixed.clear();
  for (const id of lastFix.addressed) claimedFixed.add(id);

  if (lastFix.addressed.length && headSha && lastFix.headSha && lastFix.headSha === headSha) {
    stopReason = "no_progress";
    stopDetail = `The implementer reported fixes for ${lastFix.addressed.join(", ")} but the branch head is still ${headSha}.`;
    break;
  }
  headSha = lastFix.headSha || headSha;
}

// ---------- Hand off ----------
let handoff = null;
if (!approved) {
  log(`Stopping for a human: ${stopReason}. ${stopDetail}`);
  const disputes = lastFix ? lastFix.disputed : [];
  const body =
    `**build-review stopped: a human needs to decide** (${stopReason})\n\n` +
    `${stopDetail}\n\n` +
    `Implementer: ${IMPLEMENTER_NAME}. Reviewer: ${REVIEWER_NAME}. Rounds: ${rounds.length}.\n\n` +
    (openBlocking.length ? `**Open blocking points (reviewer's position)**\n${openBlocking.map((i) => `- ${formatIssue(i)}`).join("\n")}\n\n` : "") +
    (disputes.length ? `**Disputed by the implementer**\n${disputes.map((d) => `- ${d.id}: ${d.reason}`).join("\n")}\n\n` : "") +
    `**Rounds**\n` +
    rounds
      .map((r) => `- Round ${r.round}: ${r.verdict}, blocking ${r.blocking.join(", ") || "none"}` + (r.downgraded.length ? `; downgraded to nits: ${r.downgraded.join(", ")}` : ""))
      .join("\n");
  handoff = await agent(
    `Post the comment below on GitHub PR #${pr.prNumber} exactly as written: save it to a file and run \`gh pr comment ${pr.prNumber} --body-file <file>\`. ` +
      `Do nothing else: do not change code, review, or edit the PR. Return posted and the comment URL.\n\n` +
      `----- COMMENT -----\n${body}\n----- END -----`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `Hand off PR #${pr.prNumber} to a human`, phase: "Hand off", schema: POST_SCHEMA },
  );
}

return {
  status: approved ? "approved" : "needs_human",
  stopReason,
  stopDetail,
  pr: pr.prUrl,
  prNumber: pr.prNumber,
  branch: pr.branch,
  issue,
  approved,
  implementer: IMPLEMENTER_NAME,
  reviewer: REVIEWER_NAME,
  rounds,
  outstanding: approved ? [] : openBlocking,
  handoffComment: handoff && handoff.url ? handoff.url : null,
};
