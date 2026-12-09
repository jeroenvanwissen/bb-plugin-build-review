// bb-plugin-labs: `bb labs` starts agent threads for a security audit, for
// resolving a GitHub issue, for reviewing a PR, and for a build-review loop.
//
// Plugins can spawn threads but cannot start workflow runs, so `build-review`
// spawns a thread that starts the workflow with `bb workflows run --script`,
// and `script` prints that workflow source. See skills/labs/SKILL.md.
import { PluginCliError, cliCommand, defineCli, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import { BUILD_PROMPT, BUILD_REVIEW_TEMPLATE, REVIEW_PROMPT } from "./generated.ts";
import { auditPrompt, buildPrompt, buildReviewPrompt, reviewPrompt } from "./prompts.ts";
import { renderWorkflow, type AgentChoice } from "./render.ts";

type Options = Record<string, string | number | boolean | undefined>;
type Role = "implementer" | "reviewer";

// ---------- Parsing ----------

function githubNumber(value: string, what: string): number {
  const match = /^#?(\d+)$/.exec(value.trim());
  const n = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new PluginCliError(`${what} must be a positive number, got ${JSON.stringify(value)}`, { code: "invalid_number" });
  }
  return n;
}

function str(o: Options, name: string): string | undefined {
  const v = o[name];
  return typeof v === "string" && v !== "" ? v : undefined;
}

function choice(o: Options, role: Role): AgentChoice | undefined {
  const provider = str(o, `${role}-provider`);
  const model = str(o, `${role}-model`);
  const reasoningLevel = str(o, `${role}-reasoning`);
  const given = [provider, model, reasoningLevel].filter((v) => v !== undefined).length;
  if (given === 0) return undefined;
  if (!provider || !model || !reasoningLevel) {
    throw new PluginCliError(`--${role}-provider, --${role}-model and --${role}-reasoning go together`, {
      code: "partial_agent_choice",
      hint: "Check a tuple with `bb provider models <provider-id> --selected-model <model-id> --json`.",
    });
  }
  return { provider, model, reasoningLevel };
}

// The agent options of `script`, as name/value pairs to pass on to it.
function scriptOptionPairs(o: Options): Array<[string, string]> {
  choice(o, "implementer");
  choice(o, "reviewer");
  const pairs: Array<[string, string]> = [];
  for (const role of ["implementer", "reviewer"] as const) {
    for (const field of ["provider", "model", "reasoning", "name"]) {
      const value = str(o, `${role}-${field}`);
      if (value !== undefined) pairs.push([`${role}-${field}`, value]);
    }
  }
  return pairs;
}

// ---------- Option sets ----------

const agentOptions = (role: Role, does: string) =>
  ({
    [`${role}-provider`]: { type: "string", description: `Provider id for the agent that ${does}` },
    [`${role}-model`]: { type: "string", description: `Model id for the ${role}` },
    [`${role}-reasoning`]: { type: "string", aliases: [`${role}-reasoning-level`, `${role}-effort`], description: `Reasoning level for the ${role}` },
    [`${role}-name`]: { type: "string", description: `Name for the ${role} in labels and PR comments (default: its provider id)` },
  }) as const;

const workflowAgentOptions = {
  ...agentOptions("implementer", "resolves the issue and fixes review feedback (default claude-code / claude-opus-5-5 / high)"),
  ...agentOptions("reviewer", "reviews the PR (default codex / gpt-6.2-sol / high)"),
} as const;

const threadOptions = {
  provider: { type: "string", description: "Provider id for the new thread (default: the project's remembered choice)" },
  model: { type: "string", description: "Model id for the new thread (default: the project's remembered choice)" },
  reasoning: { type: "string", aliases: ["reasoning-level", "effort"], description: "Reasoning level for the new thread" },
  project: { type: "string", description: "Project id (default: the current thread's project)" },
  "parent-self": { type: "boolean", description: "Make the new thread a child of the thread running this command" },
  json: { type: "boolean", description: "Print the new thread as JSON" },
} as const;

// ---------- Plugin ----------

export default async function plugin(bb: BbPluginApi) {
  async function hostOfCaller(ctx: PluginCliContext): Promise<string | undefined> {
    if (!ctx.threadId) return undefined;
    const thread = await bb.sdk.threads.get({ threadId: ctx.threadId });
    if (!thread.environmentId) return undefined;
    const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
    return environment.hostId;
  }

  async function startThread(o: Options, ctx: PluginCliContext, title: string, prompt: string, where: "checkout" | "worktree") {
    const projectId = str(o, "project") ?? ctx.projectId;
    if (!projectId) {
      throw new PluginCliError("no project: run this inside a bb thread or pass --project", {
        code: "project_required",
        hint: "List projects with `bb project list`, then add `--project <id>`.",
      });
    }
    if (o["parent-self"] && !ctx.threadId) {
      throw new PluginCliError("--parent-self needs to run inside a bb thread", { code: "no_current_thread" });
    }
    const environment =
      where === "checkout"
        ? ({ type: "project-default" } as const)
        : ({
            type: "host",
            hostId: await hostOfCaller(ctx),
            workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
          } as const);
    const thread = await bb.sdk.threads.spawn({
      projectId,
      environment,
      prompt,
      title,
      providerId: str(o, "provider"),
      model: str(o, "model"),
      reasoningLevel: str(o, "reasoning"),
      parentThreadId: o["parent-self"] ? ctx.threadId : undefined,
    });
    const stdout = o.json
      ? JSON.stringify({ threadId: thread.id, title, projectId }) + "\n"
      : `Started thread ${thread.id} (${title}). Reference it as @thread:${thread.id}.\n`;
    return { exitCode: 0, stdout };
  }

  bb.cli.register(
    defineCli({
      name: "labs",
      summary: "Start agent threads that audit the repo, resolve an issue, review a PR, or loop build and review",
      description:
        "Each command starts a new bb thread that runs one of the plugin's task prompts:\n" +
        "  bb labs audit              security and stability audit; files a GitHub issue per finding\n" +
        "  bb labs build <issue>      resolve a GitHub issue and open a PR (in a new worktree)\n" +
        "  bb labs review <pr>        review a PR and submit the review on GitHub (in a new worktree)\n" +
        "  bb labs build-review <issue>  build, then review and fix in a loop until approved\n" +
        "  bb labs script             print the build-review workflow for `bb workflows run --script`",
      commands: {
        audit: cliCommand({
          summary: "Start a thread that audits the repository's code for security and stability issues and files a GitHub issue for each",
          options: threadOptions,
          async run(input, ctx) {
            return startThread(input.options as Options, ctx, "Security and stability audit", auditPrompt(), "checkout");
          },
        }),
        build: cliCommand({
          summary: "Start a thread in a new worktree that resolves a GitHub issue and opens a PR",
          positionals: [{ name: "issue", description: "GitHub issue number", required: true }],
          options: threadOptions,
          async run(input, ctx) {
            const issue = githubNumber(input.positionals.issue, "issue");
            return startThread(input.options as Options, ctx, `Build #${issue}`, buildPrompt(issue), "worktree");
          },
        }),
        review: cliCommand({
          summary: "Start a thread in a new worktree that reviews a pull request and submits the review on GitHub",
          positionals: [{ name: "pr", description: "Pull request number", required: true }],
          options: threadOptions,
          async run(input, ctx) {
            const pr = githubNumber(input.positionals.pr, "pr");
            return startThread(input.options as Options, ctx, `Review PR #${pr}`, reviewPrompt(pr), "worktree");
          },
        }),
        "build-review": cliCommand({
          summary: "Start a thread in a new worktree that runs the build-review workflow for a GitHub issue",
          description:
            "The thread starts `bb workflows run` with the build-review workflow: an implementer agent resolves the issue and " +
            "opens a PR, a reviewer agent reviews it, and they loop until the reviewer approves or --max-rounds runs out. " +
            "--provider, --model and --reasoning choose the thread that starts and follows the run; the --implementer-* and " +
            "--reviewer-* options choose the workflow's agents.",
          positionals: [{ name: "issue", description: "GitHub issue number", required: true }],
          options: {
            ...threadOptions,
            ...workflowAgentOptions,
            pr: { type: "string", description: "An existing PR for the issue: skip the build and start reviewing it" },
            "max-rounds": { type: "integer", min: 1, max: 20, description: "Review/fix rounds before stopping for a human (1-20, default 4)" },
          },
          async run(input, ctx) {
            const o = input.options as Options;
            const issue = githubNumber(input.positionals.issue, "issue");
            const prOption = str(o, "pr");
            const pr = prOption !== undefined ? githubNumber(prOption, "--pr") : undefined;
            const maxRounds = input.options["max-rounds"];
            let prompt: string;
            try {
              prompt = buildReviewPrompt({ issue, pr, maxRounds, scriptOptions: scriptOptionPairs(o) });
            } catch (error) {
              if (error instanceof PluginCliError) throw error;
              throw new PluginCliError((error as Error).message, { code: "invalid_option" });
            }
            return startThread(o, ctx, `Build-review #${issue}`, prompt, "worktree");
          },
        }),
        script: cliCommand({
          summary: "Print the build-review workflow source, with the task prompts and chosen agents filled in",
          description:
            "Run it with:\n" +
            "  bb workflows run --script \"$(bb labs script)\" --args '{\"issue\":42}'\n" +
            "args: issue (GitHub issue number, required), pr (existing PR to review), maxRounds (default 4).",
          options: workflowAgentOptions,
          async run(input) {
            const o = input.options as Options;
            const source = renderWorkflow(
              BUILD_REVIEW_TEMPLATE,
              { build: BUILD_PROMPT, review: REVIEW_PROMPT },
              {
                implementer: choice(o, "implementer"),
                reviewer: choice(o, "reviewer"),
                implementerName: str(o, "implementer-name"),
                reviewerName: str(o, "reviewer-name"),
              },
            );
            return { exitCode: 0, stdout: source };
          },
        }),
      },
    }),
  );
}
