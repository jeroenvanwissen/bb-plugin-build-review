# bb-plugin-labs

A [bb](https://getbb.app) plugin that starts agent threads for four
repository tasks:

```sh
bb labs audit                # security and stability audit; one GitHub issue per finding
bb labs build 42             # resolve issue #42 and open a PR
bb labs review 17            # review PR #17 and submit the review on GitHub
bb labs build-review 42      # build, then review and fix in a loop until approved
```

Each command starts a new bb thread and prints its id. `build`, `review` and
`build-review` run in a new worktree; `audit` runs in the project checkout.

## Agents

Audits and builds use Claude, falling back to Codex, then GitHub Copilot.
Reviews use Codex, falling back to Copilot, then Claude. A command skips
providers that aren't available. In `build-review` the builder and the
reviewer get different providers and, where possible, models from different
vendors. `bb labs agents` shows the current picks.

Copilot runs as the ACP provider `acp-github-copilot-cli`; add it with
`bb acp add github-copilot-cli`.

## Requirements

- A project with a GitHub remote and a signed-in `gh` CLI.
- Any language works. The prompts in `prompts/` have the agent read the
  repository's own guidance (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`,
  `docs/`) and find its format, lint, type-check and test commands from that
  guidance, CI and build files. A `build` thread stops and asks when it can't
  find them.

## How it works

The tasks are plain Markdown prompts in [`prompts/`](prompts/). A command
puts a short assignment with the issue or PR number above the prompt and
starts a thread with it.

`build-review` runs a bb workflow ([`workflows/build-review.js`](workflows/build-review.js)).
An implementer agent follows `build.md` to open a PR. A reviewer agent
follows `review.md` to review it. The implementer fixes or disputes each
point, and they loop until the reviewer approves. The loop always ends: from
round 2 the reviewer may only add blocking points for regressions in the new
commits, and the run stops for a human on a deadlocked dispute, a fix that
fails twice, a fix with no new commit, two rounds without fewer blocking
points, or the round limit (at most 10). It then posts a summary on the PR.
Plugins can't start workflow runs, so the command starts a thread
that runs `bb workflows run --script "$(bb labs script)"`. bb's workflow
validator needs each agent's provider, model and reasoning level as literals,
so `bb labs script` writes the chosen agents and the prompts into the
workflow source.

See [`skills/labs/SKILL.md`](skills/labs/SKILL.md) for every option,
including how to choose the agents.

## Install

```sh
bb plugin install .        # from a checkout
bb plugin reload labs      # after changes
```

## Develop

- `prompts/*.md` are the tasks. `workflows/build-review.js` is the workflow
  template. After editing either, run `npm run embed` to regenerate
  `generated.ts`, which carries them into the server bundle.
- `agents.ts` holds the fallback chains and picks the agents,
  `prompts.ts` composes the thread prompts, `render.ts` fills in the
  workflow template, and `server.ts` defines the `bb labs` commands.
- `npm run check` checks that `generated.ts` is current, typechecks, and runs
  the tests.
