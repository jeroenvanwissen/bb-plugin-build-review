export const meta = {
  name: "build-review",
  description: "An implementer agent builds a task and opens a PR; a reviewer agent reviews it on GitHub; the implementer addresses feedback; repeat until the reviewer approves",
  phases: [
    { title: "Build", detail: "The implementer builds the task and opens or loads a PR" },
    { title: "Review", detail: "The reviewer reviews the PR and posts the review on GitHub" },
    { title: "Fix", detail: "The implementer addresses the review feedback and pushes" },
  ],
};

// args: { task?: string, issue?: number, pr?: number, maxRounds?: number, base?: string }
//   task       what to build
//   issue      a GitHub issue number to build. The agents read the issue itself, and the PR
//              body says "Closes #<issue>" so merging the PR closes the issue. With task too,
//              task adds to the issue.
//   pr         an existing PR number to start reviewing, skipping the Build step
//   maxRounds  max review/fix rounds (default 4)
//   base       base branch for a new PR (default: the repo's default branch)
// A bare string is taken as the task, a bare number as the issue. One of task, issue or pr is needed.
const input = typeof args === "string" ? { task: args } : typeof args === "number" ? { issue: args } : args || {};
const task = input.task || "";
const issue = input.issue ? Number(input.issue) : null;
const maxRounds = input.maxRounds || 4;
const base = input.base || "";

// Which agents do the work. Workflow validation needs these as literals at each agent() call,
// so `bb build-review script --implementer … --reviewer …` rewrites them in this source.
const IMPLEMENTER_NAME = "Claude";
const REVIEWER_NAME = "Codex";
if (issue !== null && !(Number.isInteger(issue) && issue > 0)) throw new Error(`args.issue must be an issue number, got ${JSON.stringify(input.issue)}`);
if (!task && !issue && !input.pr) throw new Error("Pass args.task (what to build), args.issue (a GitHub issue number) or args.pr (an existing PR number)");

// What every agent is told the work is: the issue (which they read themselves) and/or the task.
const issueRef = issue
  ? `GitHub issue #${issue}. Read all of it, comments included, with \`gh issue view ${issue} --comments\`: it is the specification.`
  : "";
const taskText = [issueRef, task].filter(Boolean).join("\n\n");
const closesLine = issue ? `Closes #${issue}` : "";


const PR_SCHEMA = {
  type: "object",
  required: ["prNumber", "prUrl", "branch", "summary"],
  properties: {
    prNumber: { type: "integer" },
    prUrl: { type: "string" },
    branch: { type: "string" },
    headSha: { type: "string" },
    summary: { type: "string" },
  },
};

const REVIEW_SCHEMA = {
  type: "object",
  required: ["verdict", "summary", "issues"],
  properties: {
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
  required: ["summary", "addressed", "disputed"],
  properties: {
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

// ---------- Build ----------
let pr;
if (input.pr) {
  phase("Build");
  pr = await agent(
    `Look up GitHub pull request #${input.pr} in this repository with \`gh pr view ${input.pr} --json number,url,headRefName,headRefOid,title,body\`. ` +
      `Check out its head branch locally (\`gh pr checkout ${input.pr}\`). Do not change any code. ` +
      (closesLine
        ? `If the PR body doesn't already have the line "${closesLine}", add it at the end with \`gh pr edit ${input.pr} --body-file <file>\`, keeping the rest of the body as it is. `
        : "") +
      `Return prNumber, prUrl, branch, headSha, and a one-paragraph summary of what the PR does.`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `Load PR #${input.pr}`, phase: "Build", schema: PR_SCHEMA },
  );
} else {
  pr = await agent(
    `You are the IMPLEMENTER in an automated build/review loop. A separate reviewer agent (${REVIEWER_NAME}) will review your pull request afterwards.\n\n` +
      `TASK:\n${taskText}\n\n` +
      `Steps:\n` +
      `1. Make sure the working tree is clean and up to date, then create a new descriptively named branch from ${base ? "`" + base + "`" : "the repository's default branch"}.\n` +
      `2. Implement the task completely. Follow the repo's conventions (CLAUDE.md / AGENTS.md / README). Add or update tests where it makes sense, and run the relevant tests, linters, and type checks until they pass.\n` +
      `3. Commit with clear messages and push the branch.\n` +
      `4. Open a pull request with \`gh pr create\`${base ? " --base " + base : ""}. Give it a clear title, and in the body describe what changed, why, and how it was tested.` +
      (closesLine ? ` End the body with the line "${closesLine}" on its own, so merging the PR closes the issue.` : "") +
      `\n` +
      `Return the PR number, URL, branch name, head commit SHA, and a short summary.`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `${IMPLEMENTER_NAME}: implement + open PR`, phase: "Build", schema: PR_SCHEMA },
  );
}
log(`PR #${pr.prNumber}: ${pr.prUrl}`);

// ---------- Review / Fix loop ----------
let lastFix = null;
let lastReview = null;
let approved = false;
const rounds = [];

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
    `You are the REVIEWER in an automated build/review loop. Review GitHub pull request #${pr.prNumber} (${pr.prUrl}), review round ${round} of ${maxRounds}.\n` +
      (taskText ? `\nThe original task was:\n${taskText}\n` : "") +
      fixNote +
      disputeNote +
      `\n\nInstructions:\n` +
      `- Do NOT change, commit, or push any code. You are only reviewing. Another agent shares this checkout.\n` +
      `- Read the full PR: \`gh pr view ${pr.prNumber}\`, \`gh pr diff ${pr.prNumber}\`, and the existing review comments (\`gh pr view ${pr.prNumber} --comments\`). Read the surrounding code as needed, and run the tests if you can do that without modifying files.\n` +
      `- Check for correctness bugs, missed requirements, security issues, missing tests, and clear maintainability problems.` +
      (closesLine ? ` The PR must solve issue #${issue} as the issue describes it, and its body must have the line \"${closesLine}\"; if either is missing, that is blocking.` : "") +
      ` Mark an issue "blocking" only if it really must be fixed before merging. Label style preferences as "nit".\n` +
      `- Post your review on GitHub with \`gh pr review ${pr.prNumber} --comment --body-file <file>\`. Start the body with "**${REVIEWER_NAME} review (round ${round})**" and end it with a verdict line: "Verdict: APPROVE" or "Verdict: CHANGES REQUESTED". Use --comment, not --approve or --request-changes, because the PR may belong to the same GitHub account.\n` +
      `- Return verdict "approve" if there are no blocking issues left. Nits alone do not block approval.`,
    { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: `${REVIEWER_NAME}: review round ${round}`, phase: "Review", schema: REVIEW_SCHEMA },
  );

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
    `You are the IMPLEMENTER in an automated build/review loop. The reviewer (${REVIEWER_NAME}) requested changes on GitHub PR #${pr.prNumber} (${pr.prUrl}), branch \`${pr.branch}\`.\n` +
      (taskText ? `\nThe original task was:\n${taskText}\n` : "") +
      `\nReviewer summary: ${lastReview.summary}\n\nIssues:\n${issueList}\n\n` +
      `Steps:\n` +
      `1. Check out \`${pr.branch}\` and pull the latest changes.\n` +
      `2. Fix every blocking issue. Fix the nits too when they are cheap and sensible.\n` +
      `3. If you think a point is wrong, don't change the code for it. List it under "disputed" with a concrete technical reason. Do not dispute a point just to avoid the work.\n` +
      `4. Run the relevant tests, linters, and type checks until they pass. Commit and push to the same branch.\n` +
      `5. Post a short reply on the PR with \`gh pr comment ${pr.prNumber} --body-file <file>\`, starting with "**${IMPLEMENTER_NAME} response (round ${round})**". List what you fixed and what you disputed, with reasons.\n` +
      `Return a summary, the list of addressed issues, the disputed issues with reasons, and the new head SHA.`,
    { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", label: `${IMPLEMENTER_NAME}: address review round ${round}`, phase: "Fix", schema: FIX_SCHEMA },
  );
  rounds[rounds.length - 1].fixSummary = lastFix.summary;
}

return {
  pr: pr.prUrl,
  prNumber: pr.prNumber,
  branch: pr.branch,
  issue,
  approved,
  implementer: IMPLEMENTER_NAME,
  reviewer: REVIEWER_NAME,
  rounds,
  outstanding: approved ? [] : (lastReview ? lastReview.issues.filter((i) => i.severity === "blocking") : []),
};
