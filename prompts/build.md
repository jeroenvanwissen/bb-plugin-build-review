# Task: Resolve Issue and Open Pull Request

## Objective

Select the oldest open GitHub Issue in the repository, create a
dedicated branch for it, implement the requested fix or change, verify
the implementation, and open a Pull Request (PR). Do **not** merge
the PR.

The result must:

- Address the selected issue accurately.
- Pass all of the project's local checks (formatting, linting, type
  checks, and tests, as the repository defines them).
- Be committed on a dedicated branch with a descriptive name.
- Be pushed to the remote repository.
- Have an open PR targeting the repository's default branch, with a
  description that links back to the original issue.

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
- The repository has at least one open issue.
- The local default branch is up to date with the remote default
  branch.
- The working tree is clean or contains only unrelated, preserved
  user changes.

If any of the above is missing, stop and report — do not create or
re-create them as part of this task.

## Pre-Flight Requirements

Before changing any files:

1. Read the repository's agent and contributor guidance completely,
   where present: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, the
   `README`, and any coding, design, or Git guidelines under `docs/`.
2. Determine the project's verification commands (formatter check,
   linter, type checker, tests) from that guidance, the CI
   configuration (e.g., `.github/workflows/`), and the build files
   (e.g., `package.json`, `Makefile`, `pyproject.toml`, `Cargo.toml`,
   `go.mod`). If none can be determined, stop and ask.
3. Verify `gh auth status` is successful.
4. Run `gh issue list --state open --limit 10 --json number,title,body,labels`
   to identify the oldest open issue (the first in the list). If no
   issues exist, stop and report.
5. Inspect the current Git status. Ensure the working tree is clean
   (or only contains authorized, unrelated changes). If there are
   unrelated changes, stop and ask the user how to proceed.
6. Check the currently checked-out branch. Work only on that branch
   until the new feature branch is created; do not switch to an
   unrelated branch.
7. Check the configured Git user name and email without changing Git
   configuration.
8. Determine the default branch (`gh repo view --json defaultBranchRef`)
   and ensure the local repository is up to date with it.

## Scope Restrictions

- **Only address the selected issue.** Do not refactor unrelated code,
  fix other bugs, or make opportunistic improvements.
- Do **not** merge the Pull Request. It must remain open.
- Do **not** commit directly to the default branch.
- Do **not** add dependencies unless the issue explicitly requires it
  and no standard-library or existing-dependency solution exists.
- Do **not** modify `.github/`, `README.md`, or governance files
  unless the issue explicitly requires it.

## Branch & Commit Rules

- **Branch Name:** `fix/issue-<issue-number>-<short-slug>`, unless the
  repository's guidelines define another convention.
  - `<issue-number>` is the GitHub issue number.
  - `<short-slug>` is a max-3-word kebab-case summary (e.g.,
    `fix/issue-42-path-validation`).
- **Commit Messages:** Follow the repository's commit conventions. If
  it has none: imperative mood, subject under 72 characters, no
  emojis.
- **PR Body:** Must include a reference to the issue, e.g.,
  `Closes #<issue-number>`, and a brief summary of the changes and
  how they were verified.

## Execution Order

1. Run all Pre-Flight checks, including `gh auth status`, identifying
   the oldest open issue, and checking the working tree.
2. Create and checkout the new branch from the default branch:
   `git checkout -b fix/issue-<number>-<slug>`
3. Implement the fix or change described in the issue. Follow the
   repository's coding and design guidelines. Add or update tests that
   cover the changed behavior.
4. Run the project's verification commands (formatter check, linter,
   type checker, tests). If any of these fail, fix the code before
   committing.
5. Inspect the diff to ensure only changes relevant to the issue are
   included.
6. Commit the changes as one or more logical units.
7. Push the branch to the remote repository:
   `git push -u origin fix/issue-<number>-<slug>`
8. Create the Pull Request using `gh`:
   `gh pr create --title "<short title>" --body "Closes #<number>\n\n<brief summary>" --base <default-branch>`
9. Report the PR URL and a summary of the changes to the user.

## Final Verification Checklist

- [ ] The oldest open issue was selected and addressed.
- [ ] A new branch was created from the default branch following the
      naming convention.
- [ ] All changes are committed on the new branch.
- [ ] The formatter check passes.
- [ ] The linter and type checker pass.
- [ ] The tests pass, and tests cover the changed behavior.
- [ ] The branch is pushed to the remote.
- [ ] A Pull Request is open, targeting the default branch.
- [ ] The PR body contains `Closes #<number>`.
- [ ] The PR is **not** merged.
- [ ] No unrelated changes are included in the commits.
- [ ] No commit identifies the coding agent as author or co-author.

## Stop Conditions

Stop and ask the user before proceeding if:

- `gh` CLI is not authenticated.
- There are no open issues in the repository.
- The selected issue is ambiguous, contradictory, or requires a
  consequential decision that is not authorized.
- Git identity is missing.
- The project's verification commands cannot be determined.
- The working tree contains changes that could be confused with this
  task.
- The local default branch is behind the remote default branch.
- Requirements in the issue contradict the repository's guidelines.
- The task requires modifying files outside the issue's scope.

## Out of Scope (Follow-Up Tasks)

The following items are intentionally excluded from this task:

- Merging the Pull Request.
- Closing the issue manually (the PR merge will handle this).
- Adding CI workflows, security scans, or automated releases.
- Fixing any issue other than the selected one.
- Refactoring unrelated code.
