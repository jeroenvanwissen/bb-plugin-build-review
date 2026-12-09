export const meta = {
  name: "build-review",
  description: "An implementer agent resolves a GitHub issue and opens a PR; a reviewer agent reviews it on GitHub; the implementer addresses feedback; repeat until the reviewer approves",
  phases: [
    { title: "Build", detail: "The implementer resolves the issue and opens or loads a PR" },
    { title: "Review", detail: "The reviewer reviews the PR and submits the review on GitHub" },
    { title: "Fix", detail: "The implementer addresses the review feedback and pushes" },
  ],
};

// args: { issue: number, pr?: number, maxRounds?: number }
//   issue      the GitHub issue to resolve. The PR body says "Closes #<issue>".
//   pr         an existing PR for that issue: skip the Build step and start reviewing it
//   maxRounds  max review/fix rounds (default 4)
// A bare number is taken as the issue.
const input = typeof args === "number" ? { issue: args } : args || {};
const issue = Number(input.issue);
const existingPr = input.pr ? Number(input.pr) : null;
const maxRounds = input.maxRounds ? Number(input.maxRounds) : 4;
if (!(Number.isInteger(issue) && issue > 0)) throw new Error(`args.issue must be a GitHub issue number, got ${JSON.stringify(input.issue)}`);
if (existingPr !== null && !(Number.isInteger(existingPr) && existingPr > 0)) throw new Error(`args.pr must be a PR number, got ${JSON.stringify(input.pr)}`);
if (!(Number.isInteger(maxRounds) && maxRounds > 0)) throw new Error(`args.maxRounds must be a positive integer, got ${JSON.stringify(input.maxRounds)}`);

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
  required: ["blocked", "verdict", "summary", "issues"],
  properties: {
    ...BLOCKED_PROPS,
    verdict: { enum: ["approve", "changes_requested"] },
    summary: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        required: ["severity", "description"],
        properties: {
          severity: { enum: ["blocking", "nit"] },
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
  required: ["blocked", "summary", "addressed", "disputed"],
  properties: {
    ...BLOCKED_PROPS,
    summary: { type: "string" },
    headSha: { type: "string" },
    addressed: { type: "array", items: { type: "string" } },
    disputed: {
      type: "array",
      items: {
        type: "object",
        required: ["issue", "reason"],
        properties: { issue: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
};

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

// ---------- Build ----------
let pr;
if (existingPr) {
  pr = await agent(
    `Look up GitHub pull request #${existingPr} in this repository with \`gh pr view ${existingPr} --json number,url,headRefName,headRefOid,title,body,state\`. ` +
      `If it is not open, return blocked: true and say so. ` +
      `Check out its head branch locally (\`gh pr checkout ${existingPr}\`). Do not change any code. ` +
      `If the PR body doesn't already have the line "Closes #${issue}", add it at the end with \`gh pr edit ${existingPr} --body-file <file>\`, keeping the rest of the body as it is. ` +
      `Return blocked: false, prNumber, prUrl, branch, headSha, and a one-paragraph summary of what the PR does.`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `Load PR #${existingPr}`, phase: "Build", schema: PR_SCHEMA },
  );
} else {
  pr = await agent(
    `You are the IMPLEMENTER in an automated build/review loop. A separate reviewer agent (${REVIEWER_NAME}) reviews your pull request afterwards.\n\n` +
      `Your assignment: resolve GitHub issue #${issue}. Read all of it with \`gh issue view ${issue} --comments\`. ` +
      `This replaces the task's "oldest open issue" selection: work on issue #${issue}, and if it is closed or does not exist, return blocked. ` +
      `Everything else in the task below applies as written.\n\n` +
      `${UNATTENDED}\n\n` +
      `When the PR is open, return blocked: false, the PR number, URL, branch name, head commit SHA, and a short summary.\n\n` +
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
let approved = false;

for (let round = 1; round <= maxRounds; round++) {
  const disputeNote =
    lastFix && lastFix.disputed.length
      ? `\n\nThe implementer DISAGREED with some of your previous points. Their reasons:\n` +
        lastFix.disputed.map((d) => `- ${d.issue}\n  Reason: ${d.reason}`).join("\n") +
        `\nConsider these fairly. If a reason is convincing, drop the point. If it is not, keep it as blocking and explain why.`
      : "";
  const fixNote = lastFix
    ? `\n\nSince your last review, the implementer pushed fixes. Their summary: ${lastFix.summary}\nAddressed: ${lastFix.addressed.join("; ") || "(none listed)"}`
    : "";

  lastReview = await agent(
    `You are the REVIEWER in an automated build/review loop. Your assignment: review GitHub pull request #${pr.prNumber} (${pr.prUrl}), ` +
      `which resolves issue #${issue}. Use ${pr.prNumber} wherever the task below says <PR_NUMBER>. This is review round ${round} of ${maxRounds}.` +
      fixNote +
      disputeNote +
      `\n\n${UNATTENDED}\n\n` +
      `Another agent shares this checkout, so leave the PR branch checked out when you finish. ` +
      `Start the review body with "**${REVIEWER_NAME} review (round ${round})**". ` +
      `GitHub refuses --approve and --request-changes on a PR opened by your own account; if gh refuses for that reason, submit with --comment and put your decision in the body's first line. ` +
      `Return verdict "changes_requested" if you found blocking issues (bugs, guideline violations, security flaws), otherwise "approve". ` +
      `List every point under issues, marked "blocking" or "nit".\n\n` +
      `---\n\n${REVIEW_TASK}`,
    { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: `${REVIEWER_NAME}: review round ${round}`, phase: "Review", schema: REVIEW_SCHEMA },
  );
  if (lastReview.blocked) return stopBlocked(`review round ${round}`, lastReview, pr);

  const blocking = lastReview.issues.filter((i) => i.severity === "blocking");
  log(`Round ${round}: ${lastReview.verdict} (${blocking.length} blocking, ${lastReview.issues.length - blocking.length} nits)`);
  rounds.push({ round, verdict: lastReview.verdict, blocking: blocking.length, reviewSummary: lastReview.summary });

  if (lastReview.verdict === "approve" && blocking.length === 0) {
    approved = true;
    break;
  }
  if (round === maxRounds) {
    log(`Reached maxRounds (${maxRounds}) without approval; stopping for human review.`);
    break;
  }

  const issueList = lastReview.issues
    .map((i, n) => `${n + 1}. [${i.severity}]${i.file ? " " + i.file + (i.line ? ":" + i.line : "") : ""} ${i.description}`)
    .join("\n");

  lastFix = await agent(
    `You are the IMPLEMENTER in an automated build/review loop. The reviewer (${REVIEWER_NAME}) requested changes on GitHub PR #${pr.prNumber} (${pr.prUrl}), ` +
      `branch \`${pr.branch}\`, which resolves issue #${issue}.\n\n` +
      `Reviewer summary: ${lastReview.summary}\n\nIssues:\n${issueList}\n\n` +
      `Steps:\n` +
      `1. Check out \`${pr.branch}\` and pull the latest changes.\n` +
      `2. Fix every blocking issue. Fix the nits too when they are cheap and sensible.\n` +
      `3. If you think a point is wrong, don't change the code for it. List it under "disputed" with a concrete technical reason. Do not dispute a point just to avoid the work.\n` +
      `4. Run the verification the task below requires until it passes. Commit and push to the same branch.\n` +
      `5. Post a short reply on the PR with \`gh pr comment ${pr.prNumber} --body-file <file>\`, starting with "**${IMPLEMENTER_NAME} response (round ${round})**". List what you fixed and what you disputed, with reasons.\n\n` +
      `Follow the task below for repository rules, verification, commits, and scope. Skip its issue selection, branch creation, and PR creation: the branch and PR already exist.\n\n` +
      `${UNATTENDED}\n\n` +
      `Return blocked: false, a summary, the addressed issues, the disputed issues with reasons, and the new head SHA.\n\n` +
      `---\n\n${BUILD_TASK}`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `${IMPLEMENTER_NAME}: address review round ${round}`, phase: "Fix", schema: FIX_SCHEMA },
  );
  if (lastFix.blocked) return stopBlocked(`fix round ${round}`, lastFix, pr);
  rounds[rounds.length - 1].fixSummary = lastFix.summary;
}

return {
  status: approved ? "approved" : "needs_human",
  pr: pr.prUrl,
  prNumber: pr.prNumber,
  branch: pr.branch,
  issue,
  approved,
  implementer: IMPLEMENTER_NAME,
  reviewer: REVIEWER_NAME,
  rounds,
  outstanding: approved ? [] : lastReview ? lastReview.issues.filter((i) => i.severity === "blocking") : [],
};
