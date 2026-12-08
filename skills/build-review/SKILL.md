---
name: build-review
description: Run the build-review workflow in any bb project. One agent implements a task or GitHub issue and opens a PR, a second agent reviews it on GitHub, and they loop until the reviewer approves. Use when the user asks to build-review, "build and review", or to have one agent build and another review a PR or issue.
---

# build-review

Running this starts a multi-agent workflow. Start it only when the user asks
for build-review or for one agent to build while another reviews.

## Run

```sh
bb workflows run --script "$(bb build-review script)" --args '{"issue":42}'
```

`bb build-review script` prints the workflow source. bb has no global
workflows folder, so the source goes in inline. The project needs a GitHub
remote and a signed-in `gh`.

`--args` (a bare string is read as `task`, a bare number as `issue`):

| key         | meaning                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `task`      | what to build                                                                                   |
| `issue`     | GitHub issue number to build; the PR body gets `Closes #<n>`. With `task`, task adds to it      |
| `pr`        | an existing PR to start reviewing; skips the build step                                         |
| `maxRounds` | review/fix rounds before stopping for a human (default 4)                                       |
| `base`      | base branch for a new PR (default: the repo's default branch)                                   |

One of `task`, `issue` or `pr` is required.

## Choosing the agents

The implementer defaults to `claude-code` / `claude-opus-5-5` / `high` and
the reviewer to `codex` / `gpt-6.2-sol` / `high`. Override either role with all
three values. Workflow validation needs them as literals, so they are options of
`script`, not `--args`:

```sh
bb workflows run --script "$(bb build-review script \
  --reviewer-provider claude-code --reviewer-model claude-opus-5-5 --reviewer-reasoning high \
  --reviewer-name Opus)" --args '{"pr":17}'
```

Check a tuple against the live catalog first:
`bb provider models <provider-id> --environment "$BB_ENVIRONMENT_ID" --selected-model <model-id> --json`.
To check the whole script, run `bb workflows validate --script "$(bb build-review script …)"`.

## After starting

Copy the returned previewDirective into the reply once. Use
`bb workflows status <run-id>` for progress. The result has the PR URL,
`approved`, the per-round verdicts, and any blocking issues left open.
