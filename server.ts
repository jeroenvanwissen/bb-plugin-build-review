// bb-plugin-labs: `bb labs` starts agent threads for a security audit, for
// resolving a GitHub issue, for reviewing a PR, and for a build-review loop.
//
// Plugins can spawn threads but cannot start workflow runs, so `build-review`
// spawns a thread that starts the workflow with `bb workflows run --script`,
// and `script` prints that workflow source. See skills/labs/SKILL.md.
import { PluginCliError, cliCommand, defineCli, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import { describe, resolveRole, type Catalog, type CatalogModel, type Resolved, type Role } from "./agents.ts";
import { BUILD_PROMPT, BUILD_REVIEW_TEMPLATE, REVIEW_PROMPT } from "./generated.ts";
import { auditPrompt, buildPrompt, buildReviewPrompt, reviewPrompt } from "./prompts.ts";
import { renderWorkflow, type AgentChoice } from "./render.ts";

type Options = Record<string, string | number | boolean | undefined>;
type WorkflowRole = "implementer" | "reviewer";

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

function explicitChoice(o: Options, role: WorkflowRole): AgentChoice | undefined {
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

// ---------- Option sets ----------

const agentOptions = (role: WorkflowRole, does: string) =>
  ({
    [`${role}-provider`]: { type: "string", description: `Provider id for the agent that ${does}` },
    [`${role}-model`]: { type: "string", description: `Model id for the ${role}` },
    [`${role}-reasoning`]: { type: "string", aliases: [`${role}-reasoning-level`, `${role}-effort`], description: `Reasoning level for the ${role}` },
    [`${role}-name`]: { type: "string", description: `Name for the ${role} in labels and PR comments` },
  }) as const;

const workflowAgentOptions = {
  ...agentOptions("implementer", "resolves the issue and fixes review feedback (default: first available of Claude, Codex, Copilot)"),
  ...agentOptions("reviewer", "reviews the PR (default: first available of Codex, Copilot, Claude, unlike the implementer)"),
} as const;

const threadOptions = {
  provider: { type: "string", description: "Provider id for the new thread (default: picked from the role's fallback chain)" },
  model: { type: "string", description: "Model id for the new thread (with --provider)" },
  reasoning: { type: "string", aliases: ["reasoning-level", "effort"], description: "Reasoning level for the new thread (with --provider)" },
  project: { type: "string", description: "Project id (default: the current thread's project)" },
  "parent-self": { type: "boolean", description: "Make the new thread a child of the thread running this command" },
  json: { type: "boolean", description: "Print the new thread as JSON" },
} as const;

function cliError(error: unknown): never {
  if (error instanceof PluginCliError) throw error;
  throw new PluginCliError((error as Error).message, { code: "agent_unavailable", hint: "Run `bb labs agents` to see which agents are available." });
}

// ---------- Plugin ----------

export default async function plugin(bb: BbPluginApi) {
  async function environmentOfCaller(ctx: PluginCliContext): Promise<string | undefined> {
    if (!ctx.threadId) return undefined;
    const thread = await bb.sdk.threads.get({ threadId: ctx.threadId });
    return thread.environmentId ?? undefined;
  }

  async function hostOfCaller(ctx: PluginCliContext): Promise<string | undefined> {
    const environmentId = await environmentOfCaller(ctx);
    if (!environmentId) return undefined;
    const environment = await bb.sdk.environments.get({ environmentId });
    return environment.hostId;
  }

  // Provider availability and models on the machine of the calling thread.
  async function catalogFor(ctx: PluginCliContext): Promise<Catalog> {
    const environmentId = await environmentOfCaller(ctx);
    const routing = environmentId ? { environmentId } : {};
    let providers: Promise<Map<string, boolean>> | undefined;
    const models = new Map<string, Promise<CatalogModel[] | null>>();
    return {
      async available(provider) {
        providers ??= bb.sdk.providers.list(routing).then((list) => new Map(list.map((p) => [p.id, p.available])));
        return (await providers).get(provider) === true;
      },
      models(provider) {
        let found = models.get(provider);
        if (!found) {
          const args = environmentId ? { environmentId, providerId: provider } : { projectId: ctx.projectId, providerId: provider };
          found = bb.sdk.providers
            .models(args)
            .then((r) => (r.modelLoadError ? null : (r.models as CatalogModel[])))
            .catch(() => null);
          models.set(provider, found);
        }
        return found;
      },
    };
  }

  interface ThreadAgent {
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    resolved?: Resolved;
  }

  async function threadAgent(o: Options, ctx: PluginCliContext, role: Role): Promise<ThreadAgent> {
    const provider = str(o, "provider");
    if (provider) return { providerId: provider, model: str(o, "model"), reasoningLevel: str(o, "reasoning") };
    if (str(o, "model") || str(o, "reasoning")) {
      throw new PluginCliError("--model and --reasoning need --provider", { code: "provider_required" });
    }
    const resolved = await resolveRole(role, await catalogFor(ctx)).catch(cliError);
    return { providerId: resolved.provider, model: resolved.model, reasoningLevel: resolved.reasoningLevel, resolved };
  }

  interface WorkflowAgents {
    implementer: AgentChoice;
    reviewer: AgentChoice;
    implementerName: string;
    reviewerName: string;
    notes: string[];
  }

  function displayName(r: Resolved): string {
    return r.name === "Copilot" ? `Copilot (${r.model})` : r.name;
  }

  // An explicit tuple wins for its role; the other role is picked from its
  // chain, away from the first one's provider and model vendor.
  async function workflowAgents(o: Options, ctx: PluginCliContext): Promise<WorkflowAgents> {
    const explicitImplementer = explicitChoice(o, "implementer");
    const explicitReviewer = explicitChoice(o, "reviewer");
    const needsCatalog = !explicitImplementer || !explicitReviewer;
    const catalog = needsCatalog ? await catalogFor(ctx) : undefined;
    const notes: string[] = [];
    let implementer: AgentChoice;
    let reviewer: AgentChoice;
    let implementerName = str(o, "implementer-name");
    let reviewerName = str(o, "reviewer-name");

    try {
      if (explicitImplementer) {
        implementer = explicitImplementer;
      } else {
        const r = await resolveRole("builder", catalog!, explicitReviewer);
        implementer = r;
        implementerName ??= displayName(r);
        notes.push(...r.skipped.map((s) => `implementer: skipped ${s}`));
      }
      if (explicitReviewer) {
        reviewer = explicitReviewer;
      } else {
        const r = await resolveRole("reviewer", catalog!, implementer);
        reviewer = r;
        reviewerName ??= displayName(r);
        notes.push(...r.skipped.map((s) => `reviewer: skipped ${s}`));
      }
    } catch (error) {
      cliError(error);
    }
    if (implementer.provider === reviewer.provider && implementer.model === reviewer.model) {
      notes.push("implementer and reviewer use the same agent: no other was available");
    }
    return {
      implementer,
      reviewer,
      implementerName: implementerName ?? implementer.provider,
      reviewerName: reviewerName ?? reviewer.provider,
      notes,
    };
  }

  async function startThread(
    o: Options,
    ctx: PluginCliContext,
    title: string,
    prompt: string,
    where: "checkout" | "worktree",
    agent: ThreadAgent,
    extra: { agents?: WorkflowAgents } = {},
  ) {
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
      providerId: agent.providerId,
      model: agent.model,
      reasoningLevel: agent.reasoningLevel,
      parentThreadId: o["parent-self"] ? ctx.threadId : undefined,
    });

    const agentLine = [agent.providerId ?? "project default", agent.model, agent.reasoningLevel].filter(Boolean).join(" / ");
    const notes = [...(agent.resolved?.skipped.map((s) => `skipped ${s}`) ?? []), ...(extra.agents?.notes ?? [])];
    if (o.json) {
      const json = {
        threadId: thread.id,
        title,
        projectId,
        agent: { provider: agent.providerId ?? null, model: agent.model ?? null, reasoningLevel: agent.reasoningLevel ?? null },
        ...(extra.agents ? { implementer: extra.agents.implementer, reviewer: extra.agents.reviewer } : {}),
        notes,
      };
      return { exitCode: 0, stdout: JSON.stringify(json) + "\n" };
    }
    const lines = [`Started thread ${thread.id} (${title}) with ${agentLine}. Reference it as @thread:${thread.id}.`];
    if (extra.agents) {
      lines.push(`Implementer: ${describe(extra.agents.implementer)}`, `Reviewer:    ${describe(extra.agents.reviewer)}`);
    }
    lines.push(...notes.map((n) => `Note: ${n}`));
    return { exitCode: 0, stdout: lines.join("\n") + "\n" };
  }

  bb.cli.register(
    defineCli({
      name: "labs",
      summary: "Start agent threads that audit the repo, resolve an issue, review a PR, or loop build and review",
      description:
        "Each command starts a new bb thread that runs one of the plugin's task prompts:\n" +
        "  bb labs audit                 security and stability audit; files a GitHub issue per finding\n" +
        "  bb labs build <issue>         resolve a GitHub issue and open a PR (in a new worktree)\n" +
        "  bb labs review <pr>           review a PR and submit the review on GitHub (in a new worktree)\n" +
        "  bb labs build-review <issue>  build, then review and fix in a loop until approved\n" +
        "  bb labs agents                show which agents the commands would use\n" +
        "  bb labs script                print the build-review workflow for `bb workflows run --script`\n" +
        "Audits and builds use the first available of Claude, Codex, Copilot; reviews use Codex, Copilot, Claude.",
      commands: {
        audit: cliCommand({
          summary: "Start a thread that audits the repository's code for security and stability issues and files a GitHub issue for each",
          options: threadOptions,
          async run(input, ctx) {
            const o = input.options as Options;
            return startThread(o, ctx, "Security and stability audit", auditPrompt(), "checkout", await threadAgent(o, ctx, "builder"));
          },
        }),
        build: cliCommand({
          summary: "Start a thread in a new worktree that resolves a GitHub issue and opens a PR",
          positionals: [{ name: "issue", description: "GitHub issue number", required: true }],
          options: threadOptions,
          async run(input, ctx) {
            const o = input.options as Options;
            const issue = githubNumber(input.positionals.issue, "issue");
            return startThread(o, ctx, `Build #${issue}`, buildPrompt(issue), "worktree", await threadAgent(o, ctx, "builder"));
          },
        }),
        review: cliCommand({
          summary: "Start a thread in a new worktree that reviews a pull request and submits the review on GitHub",
          positionals: [{ name: "pr", description: "Pull request number", required: true }],
          options: threadOptions,
          async run(input, ctx) {
            const o = input.options as Options;
            const pr = githubNumber(input.positionals.pr, "pr");
            return startThread(o, ctx, `Review PR #${pr}`, reviewPrompt(pr), "worktree", await threadAgent(o, ctx, "reviewer"));
          },
        }),
        "build-review": cliCommand({
          summary: "Start a thread in a new worktree that runs the build-review workflow for a GitHub issue",
          description:
            "The thread starts `bb workflows run` with the build-review workflow: an implementer agent resolves the issue and " +
            "opens a PR, a reviewer agent reviews it, and they loop until the reviewer approves or --max-rounds runs out. " +
            "The agents are picked now, from what is available, and kept apart: different providers and, where possible, " +
            "models from different vendors. --provider, --model and --reasoning choose the thread that starts and follows the run; " +
            "the --implementer-* and --reviewer-* options fix the workflow's agents.",
          positionals: [{ name: "issue", description: "GitHub issue number", required: true }],
          options: {
            ...threadOptions,
            ...workflowAgentOptions,
            pr: { type: "string", description: "An existing PR for the issue: skip the build and start reviewing it" },
            "max-rounds": { type: "integer", min: 1, max: 10, description: "Review/fix rounds before stopping for a human (1-10, default 4)" },
          },
          async run(input, ctx) {
            const o = input.options as Options;
            const issue = githubNumber(input.positionals.issue, "issue");
            const prOption = str(o, "pr");
            const pr = prOption !== undefined ? githubNumber(prOption, "--pr") : undefined;
            const agents = await workflowAgents(o, ctx);
            // Pass the picked agents on in full, so the script the thread prints matches what was reported here.
            const scriptOptions: Array<[string, string]> = [
              ["implementer-provider", agents.implementer.provider],
              ["implementer-model", agents.implementer.model],
              ["implementer-reasoning", agents.implementer.reasoningLevel],
              ["implementer-name", agents.implementerName],
              ["reviewer-provider", agents.reviewer.provider],
              ["reviewer-model", agents.reviewer.model],
              ["reviewer-reasoning", agents.reviewer.reasoningLevel],
              ["reviewer-name", agents.reviewerName],
            ];
            let prompt: string;
            try {
              prompt = buildReviewPrompt({ issue, pr, maxRounds: input.options["max-rounds"], scriptOptions });
            } catch (error) {
              throw new PluginCliError((error as Error).message, { code: "invalid_option" });
            }
            const runner = str(o, "provider")
              ? await threadAgent(o, ctx, "builder")
              : { providerId: agents.implementer.provider, model: agents.implementer.model, reasoningLevel: agents.implementer.reasoningLevel };
            return startThread(o, ctx, `Build-review #${issue}`, prompt, "worktree", runner, { agents });
          },
        }),
        agents: cliCommand({
          summary: "Show which agents audit, build, review and build-review would use now, and which were skipped",
          options: { json: { type: "boolean", description: "Print as JSON" } },
          async run(input, ctx) {
            const catalog = await catalogFor(ctx);
            const builder = await resolveRole("builder", catalog).catch((e: Error) => e);
            const reviewer = await resolveRole("reviewer", catalog).catch((e: Error) => e);
            const pair = await workflowAgents({}, ctx).catch((e: Error) => e);
            const show = (r: Resolved | Error) => (r instanceof Error ? { error: r.message } : { agent: describe(r), skipped: r.skipped });
            const result = {
              auditAndBuild: show(builder),
              review: show(reviewer),
              buildReview:
                pair instanceof Error
                  ? { error: pair.message }
                  : { implementer: describe(pair.implementer), reviewer: describe(pair.reviewer), notes: pair.notes },
            };
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(result, null, 2) + "\n" };
            const lines: string[] = [];
            const add = (label: string, r: Resolved | Error) => {
              lines.push(`${label}${r instanceof Error ? `none (${r.message})` : describe(r)}`);
              if (!(r instanceof Error)) lines.push(...r.skipped.map((s) => `    skipped ${s}`));
            };
            add("audit, build:          ", builder);
            add("review:                ", reviewer);
            if (pair instanceof Error) {
              lines.push(`build-review:          none (${pair.message})`);
            } else {
              lines.push(`build-review builder:  ${describe(pair.implementer)}`, `build-review reviewer: ${describe(pair.reviewer)}`);
              lines.push(...pair.notes.map((n) => `    ${n}`));
            }
            return { exitCode: 0, stdout: lines.join("\n") + "\n" };
          },
        }),
        script: cliCommand({
          summary: "Print the build-review workflow source, with the task prompts and the agents filled in",
          description:
            "Run it with:\n" +
            "  bb workflows run --script \"$(bb labs script)\" --args '{\"issue\":42}'\n" +
            "args: issue (GitHub issue number, required), pr (existing PR to review), maxRounds (default 4).\n" +
            "Agents not given as options are picked from what is available, as for build-review.",
          options: workflowAgentOptions,
          async run(input, ctx) {
            const agents = await workflowAgents(input.options as Options, ctx);
            const source = renderWorkflow(BUILD_REVIEW_TEMPLATE, { build: BUILD_PROMPT, review: REVIEW_PROMPT }, agents);
            return { exitCode: 0, stdout: source };
          },
        }),
      },
    }),
  );
}
