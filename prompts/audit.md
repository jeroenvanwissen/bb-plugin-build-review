# Task: Security and Stability Audit

## Objective

Perform a read-only security and stability audit of the code written
in this repository. For every security or stability issue found,
create a corresponding GitHub Issue using the authenticated `gh` CLI.
Do not modify any source code, tests, or configuration files.

The result must:

- Identify potential security vulnerabilities (e.g., path traversal,
  injection, unsafe deserialization, resource exhaustion, improper
  input validation, crashes on untrusted input).
- Identify stability issues (e.g., unhandled errors or exceptions,
  unchecked assumptions, integer overflows, resource or memory leaks,
  race conditions).
- Classify each finding with a simple severity: `Critical`, `High`,
  `Medium`, or `Low`.
- Create a GitHub Issue for each finding using `gh issue create`.
- Remain strictly read-only with respect to the repository files.

## Critical Constraint

Do not make unauthorized product, architecture, scope, or policy
decisions. If a requirement is ambiguous, contradictory,
security-relevant, or would require an irreversible or otherwise
consequential choice, stop and ask the user. You may make ordinary
technical implementation choices when they are necessary to fulfill
clear requirements and remain within the explicitly assigned scope.

## Dependency

This task assumes:

- The repository contains source code to audit.
- The `gh` CLI is installed and authenticated against the repository's
  GitHub remote.
- The current branch is the one the user intends to audit.
- The working tree is clean or contains only unrelated, preserved
  user changes.

If any of the above is missing, stop and report — do not create or
re-create them as part of this task.

## Pre-Flight Requirements

Before auditing or creating issues:

1. Read the repository's agent and contributor guidance completely,
   where present: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`,
   `SECURITY.md`, and any guidelines under `docs/`.
2. Inspect the repository structure. Identify the languages and
   frameworks in use, where the source code and tests live, and which
   parts handle untrusted input (network, files, archives, CLI
   arguments, environment, user content).
3. **Confirm `gh` is authenticated** by running `gh auth status`.
   If not authenticated, stop and report.
4. **Confirm the current Git remote** points to the expected GitHub
   repository by running `gh repo view`.
5. Check the currently checked-out Git branch. Work only on that
   branch; do not switch branches.
6. Inspect the current Git status. Do not overwrite, discard, or stage
   unrelated existing changes.
7. List the existing open issues (`gh issue list --state open`) so you
   do not file duplicates of issues that are already reported.

## Scope Restrictions

- **Read-Only:** Do not modify, format, or refactor any files in the
  repository.
- Do **not** run formatters, auto-fixers, code generators, or any
  command that alters the working tree.
- Do **not** create commits, branches, tags, or pull requests.
- Do **not** create or modify files (e.g., no `SECURITY_AUDIT.md`).
  The only output is GitHub Issues.
- Do **not** add or install dependencies.
- Do **not** audit third-party dependencies (e.g., with dependency
  vulnerability scanners); audit only the code written in this
  repository.

## Audit Focus Areas

Analyze the source code and tests for the following, as far as they
apply to the languages and features in use:

- **Path Traversal:** File paths built from untrusted input, and
  archive extraction that could write outside the target directory
  (e.g., via `../` in entry names or absolute paths).
- **Injection:** Untrusted input reaching shell commands, SQL queries,
  templates, HTML output, regular expressions, or `eval`-like calls.
- **Resource Exhaustion:** Unbounded memory allocation, decompression
  bombs, unbounded recursion, or infinite loops on untrusted input.
- **Crashes & Error Handling:** Unhandled errors or exceptions, forced
  unwraps or non-null assertions, out-of-bounds indexing, arithmetic
  overflows, and ignored error results that could crash or corrupt
  state on malformed input.
- **Input Validation:** Whether input from configuration files,
  manifests, requests, and CLI arguments is validated before use
  (especially in file paths, commands, or queries).
- **Secrets & Sensitive Data:** Hard-coded credentials, secrets in
  logs or error messages, and insecure defaults.
- **Permissions:** Files written with unsafe permissions, symlinks
  followed or created unsafely, and missing authorization checks.
- **Stability:** Fragile assumptions about the filesystem, OS-specific
  behavior (Windows vs. Unix), time zones or locales, concurrency, or
  unsanitized external input.

## Execution Order

1. Run all Pre-Flight checks, including `gh auth status` and
   `gh repo view`.
2. Read the source code and tests.
3. Compile a list of findings. For each finding, determine:
   - Short title.
   - Severity (`Critical`, `High`, `Medium`, `Low`).
   - Exact file path and line number(s).
   - Description of the issue and potential impact.
4. For each finding, execute `gh issue create` with the following
   format:
   - **Title:** `[Security] <Short Title> (Severity: <Level>)`
   - **Body:**

     ```text
     **Severity:** <Critical|High|Medium|Low>
     **Location:** `path/to/file` (line X)

     **Description:**
     <Detailed explanation of the security or stability issue.>

     **Impact:**
     <What could go wrong if this is exploited or triggered.>

     **Recommendation:**
     <Brief suggestion on how to fix or mitigate it (read-only context).>
     ```

   - **Labels:** `bug` (if the repository has a `security` label,
     append it, but do not create new labels).
5. If no issues are found, report that the audit yielded no findings.
6. Report a summary of all created issues (titles and URLs).

## Final Verification Checklist

- [ ] Pre-flight checks, including `gh auth status`, were executed.
- [ ] The source code and tests were thoroughly read and analyzed.
- [ ] The working tree remains unchanged (`git status` shows no new
      modifications).
- [ ] No commits, branches, or pull requests were created.
- [ ] No files were modified or created in the repository.
- [ ] Every identified finding has a corresponding GitHub Issue, and
      no issue duplicates an existing open issue.
- [ ] Every issue contains severity, location, description, impact,
      and recommendation.
- [ ] The issues are correctly assigned to the repository via `gh`.
- [ ] A summary of the audit (including issue URLs) is provided to the
      user.

## Stop Conditions

Stop and ask the user before proceeding if:

- `gh` CLI is not authenticated.
- The repository remote cannot be resolved.
- The repository contains no source code to audit.
- The audit requires modifying files to verify a finding.
- A finding is ambiguous or requires a consequential decision (e.g.,
  whether a behavior is intentional) that is not authorized.
- Existing changes make it unclear which files belong to the task.

## Out of Scope (Follow-Up Tasks)

The following items are intentionally excluded from this task:

- Fixing the identified vulnerabilities or stability issues.
- Writing new tests to reproduce the findings.
- Running dynamic analysis tools (e.g., fuzzers, dependency scanners).
- Modifying the CI pipeline to include security scanning.
- Creating or modifying issue labels or repository policies.
