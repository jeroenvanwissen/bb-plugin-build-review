# Task: Review Pull Request

## Objective

Review the specified Pull Request (PR). Analyze the proposed changes
against the repository's design, style, and security guidelines.
Provide constructive feedback and submit a formal review (Approve,
Request Changes, or Comment) using the authenticated `gh` CLI.

The result must:

- Verify the changes adhere to the repository's documented coding,
  design, and Git guidelines.
- Identify potential security, stability, or logic issues.
- Check for scope creep or unrelated changes.
- Provide a clear, actionable review summary.
- Submit the review to GitHub without modifying the code or merging
  the PR.

## Critical Constraint

Do not make unauthorized product, architecture, scope, or policy
decisions. If a requirement is ambiguous, contradictory,
security-relevant, or would require an irreversible or otherwise
consequential choice, stop and ask the user. You may make ordinary
technical implementation choices when they are necessary to fulfill
clear requirements and remain within the explicitly assigned scope.

## Dependency

This task assumes:

- The `gh` CLI is installed and authenticated against the repository's
  GitHub remote (`gh auth status` passes).
- A specific Pull Request is open and provided by the user (e.g.,
  `<PR_NUMBER_OR_URL>`).

## Pre-Flight Requirements

Before starting the review:

1. Read the repository's agent and contributor guidance completely,
   where present: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, the
   `README`, and any coding, design, or Git guidelines under `docs/`.
2. Verify `gh auth status` is successful.
3. Fetch the PR metadata using
   `gh pr view <PR_NUMBER> --json number,title,body,author,state,baseRefName,headRefName,commits`.
4. Fetch the diff of the PR using `gh pr diff <PR_NUMBER>`.
5. If the PR references an issue (e.g., `Closes #<n>`), read it with
   `gh issue view <n> --comments` to know what the PR must achieve.
6. Check the currently checked-out branch. If you need to inspect the
   code locally, checkout the PR branch. **Do not** make any changes
   to the files.
7. Inspect the current Git status. Ensure the working tree is clean.
   If there are changes, stop and ask how to proceed.

## Scope Restrictions

- **Read-Only:** Do not modify, format, or refactor any files.
- Do **not** commit, push, or merge.
- Do **not** create issues during the review (unless explicitly
  authorized).
- Do **not** review changes outside the scope of the PR diff.

## Review Criteria

Evaluate the PR based on the following criteria:

- **Correctness:** The change does what the PR and its linked issue
  describe, handles edge cases, and introduces no logic errors or
  regressions.
- **Coding Guidelines:** The change follows the repository's
  documented language and style rules, and is consistent with the
  conventions of the surrounding code.
- **Design Guidelines:** Readability over cleverness. Simplicity,
  explicit error handling, no unnecessary abstractions.
- **Security & Stability:** Check for potential crashes, unhandled
  errors, injection, path traversal, resource exhaustion, leaked
  secrets, or unsafe assumptions.
- **Git Guidelines:** Commit messages follow the repository's
  conventions (if it has none: imperative mood, subject under 72
  characters), with no AI co-authorship. The PR is focused on a single
  logical unit.
- **Tests:** Tests are added/updated if behavior changed, and they
  cover the new logic. Where it is possible without modifying files,
  run the project's checks and tests on the PR branch.

## Execution Order

1. Run all Pre-Flight checks.
2. Analyze the PR diff against the Review Criteria.
3. Formulate the review comments:
   - **Line-level comments:** If there are specific issues, note the
     file and line number.
   - **General summary:** A brief overview of the changes, strengths,
     and required fixes.
4. Determine the review action:
   - `--approve` if no changes are required.
   - `--request-changes` if there are blocking issues (bugs,
     guideline violations, security flaws).
   - `--comment` if there are non-blocking suggestions.
5. Submit the review using `gh`:
   `gh pr review <PR_NUMBER> --<action> --body "<summary>"` (and
   optionally `--comment` for line-level feedback, though `gh` limits
   inline comments via CLI, so put them in the body).
6. Report the submitted review status and a summary to the user.

## Final Verification Checklist

- [ ] Pre-flight checks were executed.
- [ ] `gh auth status` passed.
- [ ] PR metadata and diff were fetched.
- [ ] The review evaluated correctness, the repository's guidelines,
      security, and tests.
- [ ] The working tree remains unchanged.
- [ ] No commits, pushes, or merges were performed.
- [ ] A formal review was submitted via `gh pr review`.
- [ ] The review body clearly explains the decision (Approve,
      Request Changes, or Comment).
- [ ] A summary of the review was provided to the user.

## Stop Conditions

Stop and ask the user before proceeding if:

- `gh` CLI is not authenticated.
- The PR does not exist or is closed/merged.
- The PR branch cannot be checked out or inspected.
- The review requires a consequential decision that is not authorized.
- The working tree contains unrelated changes.
- Requirements are contradictory.

## Out of Scope (Follow-Up Tasks)

The following items are intentionally excluded from this task:

- Merging the PR.
- Fixing the issues found during the review.
- Creating GitHub issues from the review comments.
- Modifying the CI pipeline.
