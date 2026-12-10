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

## Agents

Each role has a fallback chain. A command takes the first agent whose
provider is available on the calling thread's machine:

| role                  | chain                                                                 |
| --------------------- | --------------------------------------------------------------------- |
| audit, build, builder | Claude (`claude-code` / `claude-opus-5-5`), Codex (`codex` / `gpt-6.2-sol`), Copilot |
| review, reviewer      | Codex, Copilot, Claude                                                |

Copilot is the ACP provider `acp-github-copilot-cli` (add it with
`bb acp add github-copilot-cli`). Its model is picked from its catalog: an
OpenAI model when Claude is the other role, a Claude model otherwise.

In build-review the builder and the reviewer are kept apart: the reviewer
gets a different provider with a model from a different vendor where one is
available, then just a different provider, and only as a last resort the
same agent. The command's output notes any fallback.

`bb labs agents` shows what each command would pick now, and why earlier
agents in a chain were skipped. Check it before starting a run when a
provider may be down.

## Thread options

All four commands take:

- `--provider`, `--model`, `--reasoning`: a fixed agent for the new thread
  instead of the role's chain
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
fixes or disputes each point, and they loop until the reviewer approves.
Workflow agents can't ask questions, so where a prompt says to stop and ask,
the run ends with status `blocked` and the question.

The loop always ends. Each point gets an id (`R1-1`, …) that the agents keep
across rounds. From round 2 on, the reviewer only checks its previous points
and the new commits: a new blocking point must be a regression in those
commits, and any other new blocking point is downgraded to a nit. The run
stops with status `needs_human` and a `stopReason` when:

| stopReason       | when                                                                |
| ---------------- | ------------------------------------------------------------------- |
| `deadlock`       | the reviewer keeps a point blocking after the implementer disputed it |
| `fix_failed`     | a point the implementer said it fixed is still blocking a second time |
| `no_progress`    | the implementer reported fixes but the branch head did not move     |
| `not_converging` | two reviews in a row did not reduce the blocking points             |
| `max_rounds`     | `--max-rounds` (1-10, default 4) ran out                            |

On `needs_human` the workflow posts a hand-off comment on the PR with the
open points, the implementer's disputes, and each round's result. The result
has `status` (`approved`, `needs_human`, `blocked`), `stopReason`, the PR URL,
each round's blocking ids and downgrades, the open blocking points, and the
hand-off comment URL.

- `--pr <n>`: an existing PR for the issue; skip the build and start reviewing
- `--implementer-provider/-model/-reasoning` and `--reviewer-provider/-model/-reasoning`:
  fix a workflow agent instead of using its chain. Give all three for a role;
  the other role is still picked from its chain, away from the fixed one.
- `--provider`, `--model`, `--reasoning` choose only the thread that starts
  and follows the run (default: the picked builder).
- `--implementer-name`, `--reviewer-name`: names in labels and PR comments

Check a tuple first with
`bb provider models <provider-id> --environment "$BB_ENVIRONMENT_ID" --selected-model <model-id> --json`.

To run the workflow from the current thread instead of a new one, use the
command above directly, and copy the returned previewDirective into the reply
once. `bb labs script` picks the agents the same way and takes the same agent
options. Check a script with
`bb workflows validate --script "$(bb labs script …)"`, and follow a run with
`bb workflows status <run-id>`.
