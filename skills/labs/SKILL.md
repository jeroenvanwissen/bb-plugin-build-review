---
name: labs
description: Start agent threads with `bb labs` that audit a repo for security and stability issues, resolve a GitHub issue into a PR, review a PR, or run a build-review loop where one agent builds and another reviews until approved. Use when the user asks for `bb labs`, an audit, to build or resolve an issue, to review a PR, or to build-review.
---

# labs

Each command starts a new bb thread, so it spends agent time. Run one only
when the user asks for it.

| command                         | the new thread                                                                   | runs in               |
| ------------------------------- | -------------------------------------------------------------------------------- | --------------------- |
| `bb labs audit`                 | audits the repo's code read-only and files a GitHub issue per finding            | the project checkout  |
| `bb labs build <issue>`         | resolves the GitHub issue on a `fix/issue-<n>-…` branch and opens a PR           | a new worktree        |
| `bb labs review <pr>`           | reviews the PR and submits the review with `gh pr review`                        | a new worktree        |
| `bb labs build-review <issue>`  | starts the build-review workflow for the issue and reports its result            | a new worktree        |

The command prints the new thread's id. Mention it as `@thread:<id>`.

The task each thread follows is a prompt file in the plugin's `prompts/`
(`audit.md`, `build.md`, `review.md`), used verbatim. The command adds a short
assignment above it with the issue or PR number. The project needs a GitHub
remote and a signed-in `gh`. The prompts are language-agnostic: the agent
reads the repo's own guidance and finds its check commands from it, CI, and
build files. Where a prompt says to stop and ask, the thread stops and
waits for the user.

## Thread options

All four commands take:

- `--provider`, `--model`, `--reasoning`: the agent for the new thread
  (default: the project's remembered choice)
- `--project <id>`: needed outside a bb thread
- `--parent-self`: make the new thread a child of the current thread, so the
  current thread is notified when it finishes
- `--json`: print `{ threadId, title, projectId }`

## build-review

`bb labs build-review 42` starts a thread that runs:

```sh
bb workflows run --script "$(bb labs script)" --args '{"issue":42}'
```

In the workflow, an implementer agent resolves the issue and opens a PR using
`build.md`, and a reviewer agent reviews it using `review.md`. The implementer
fixes or disputes each point, and they loop until the reviewer approves or
`--max-rounds` (default 4) runs out. Workflow agents can't ask questions, so
where a prompt says to stop and ask, the run ends with status `blocked` and
the question. The result has `status` (`approved`, `needs_human`, `blocked`),
the PR URL, each round's verdict, and any open blocking issues.

- `--pr <n>`: an existing PR for the issue; skip the build and start reviewing
- `--implementer-provider/-model/-reasoning` and `--reviewer-provider/-model/-reasoning`:
  the workflow's agents. Give all three for a role. The implementer defaults
  to `claude-code` / `claude-opus-5-5` / `high`, the reviewer to `codex` /
  `gpt-6.2-sol` / `high`.
- `--implementer-name`, `--reviewer-name`: names in labels and PR comments

Check a tuple first with
`bb provider models <provider-id> --environment "$BB_ENVIRONMENT_ID" --selected-model <model-id> --json`.

To run the workflow from the current thread instead of a new one, use the
command above directly, and copy the returned previewDirective into the reply
once. `bb labs script` takes the same agent options. Check a script with
`bb workflows validate --script "$(bb labs script …)"`, and follow a run with
`bb workflows status <run-id>`.
