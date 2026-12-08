# bb-plugin-build-review

The build-review workflow for every bb project. An implementer agent builds a
task or GitHub issue and opens a PR. A reviewer agent reviews it on GitHub. The
implementer fixes or disputes each point, and they loop until the reviewer
approves or `maxRounds` runs out.

```sh
bb workflows run --script "$(bb build-review script)" --args '{"issue":42}'
```

See [skills/build-review/SKILL.md](skills/build-review/SKILL.md) for the args
and for choosing the agents.

## Why a printed script

bb resolves `--name` workflows only from a project's `.bb/workflows/`. Plugins
can't ship workflows or start runs. So this plugin prints the source for
`bb workflows run --script`. Validation needs each agent's provider, model and
reasoning level as literals, so `script` writes them into the source instead
of taking them as run args.

## Develop

- `workflows/build-review.js` is the workflow. After editing it, run
  `npm run embed` to regenerate `workflow-source.generated.ts`.
- `npm run check` checks that the embed is current, typechecks, and runs the tests.
- `bb plugin install .` installs it. Then run `bb plugin reload build-review` after changes.
