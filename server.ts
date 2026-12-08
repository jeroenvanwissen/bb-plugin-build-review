// bb-plugin-build-review: ships the build-review workflow to every project.
//
// bb resolves named workflows only from a project's .bb/workflows/, and plugins
// cannot start workflow runs, so this plugin prints the workflow source and the
// caller hands it to `bb workflows run --script`. See skills/build-review/SKILL.md.
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { renderWorkflow, type AgentChoice } from "./render.ts";
import { BUILD_REVIEW_TEMPLATE } from "./workflow-source.generated.ts";

function choice(role: string, provider?: string, model?: string, reasoningLevel?: string): AgentChoice | undefined {
  const given = [provider, model, reasoningLevel].filter((v) => v !== undefined).length;
  if (given === 0) return undefined;
  if (given !== 3 || !provider || !model || !reasoningLevel) {
    throw new PluginCliError(`--${role}-provider, --${role}-model and --${role}-reasoning go together`, {
      code: "partial_agent_choice",
      hint: `Check a tuple with \`bb provider models <provider-id> --selected-model <model-id> --json\`.`,
    });
  }
  return { provider, model, reasoningLevel };
}

const agentOptions = (role: "implementer" | "reviewer", does: string) =>
  ({
    [`${role}-provider`]: { type: "string", description: `Provider id for the agent that ${does}` },
    [`${role}-model`]: { type: "string", description: `Model id for the ${role}` },
    [`${role}-reasoning`]: { type: "string", aliases: [`${role}-reasoning-level`, `${role}-effort`], description: `Reasoning level for the ${role}` },
    [`${role}-name`]: { type: "string", description: `Name for the ${role} in labels and PR comments (default: its provider id)` },
  }) as const;

export default async function plugin(bb: BbPluginApi) {
  bb.cli.register(
    defineCli({
      name: "build-review",
      summary: "Print the build-review workflow: one agent builds a PR, another reviews it until approved",
      description:
        "Run it in any project with:\n" +
        "  bb workflows run --script \"$(bb build-review script)\" --args '{\"issue\":42}'\n" +
        "args: task (what to build), issue (GitHub issue number), pr (existing PR to review), maxRounds (default 4), base (branch).",
      commands: {
        script: cliCommand({
          summary: "Print the workflow source, with the chosen implementer and reviewer agents filled in",
          options: {
            ...agentOptions("implementer", "builds the PR and fixes review feedback (default claude-code / claude-opus-5-5 / high)"),
            ...agentOptions("reviewer", "reviews the PR (default codex / gpt-6.2-sol / high)"),
          },
          async run(input) {
            const o = input.options as Record<string, string | undefined>;
            const source = renderWorkflow(BUILD_REVIEW_TEMPLATE, {
              implementer: choice("implementer", o["implementer-provider"], o["implementer-model"], o["implementer-reasoning"]),
              reviewer: choice("reviewer", o["reviewer-provider"], o["reviewer-model"], o["reviewer-reasoning"]),
              implementerName: o["implementer-name"],
              reviewerName: o["reviewer-name"],
            });
            return { exitCode: 0, stdout: source };
          },
        }),
      },
    }),
  );
}
