// Fills the task prompts and agent choices into the build-review workflow template.
//
// bb's workflow validator needs provider, model and reasoningLevel as string
// literals at every agent() call, so they cannot come in through run args.
// The template carries the default tuples as literals; this swaps them out.

export interface AgentChoice {
  provider: string;
  model: string;
  reasoningLevel: string;
}

export interface WorkflowPrompts {
  build: string;
  review: string;
}

export interface RenderOptions {
  implementer?: AgentChoice;
  reviewer?: AgentChoice;
  implementerName?: string;
  reviewerName?: string;
}

export const DEFAULT_IMPLEMENTER: AgentChoice = { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high" };
export const DEFAULT_REVIEWER: AgentChoice = { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high" };

// How many agent() calls each role has in the template. A mismatch means the
// template changed without this file, and the output would mix agents.
const IMPLEMENTER_CALLS = 4;
const REVIEWER_CALLS = 1;

function tuple(choice: AgentChoice): string {
  return `provider: ${JSON.stringify(choice.provider)}, model: ${JSON.stringify(choice.model)}, reasoningLevel: ${JSON.stringify(choice.reasoningLevel)}`;
}

function replaceExactly(source: string, from: string, to: string, count: number, what: string): string {
  const found = source.split(from).length - 1;
  if (found !== count) {
    throw new Error(`build-review template has ${found} ${what}, expected ${count}; the template and render.ts are out of sync`);
  }
  return source.split(from).join(to);
}

export function renderWorkflow(template: string, prompts: WorkflowPrompts, options: RenderOptions = {}): string {
  if (tuple(DEFAULT_IMPLEMENTER) === tuple(DEFAULT_REVIEWER)) {
    throw new Error("default implementer and reviewer must differ so the template can tell their calls apart");
  }
  const implementer = options.implementer ?? DEFAULT_IMPLEMENTER;
  const reviewer = options.reviewer ?? DEFAULT_REVIEWER;
  const implementerName = options.implementerName ?? (options.implementer ? implementer.provider : "Claude");
  const reviewerName = options.reviewerName ?? (options.reviewer ? reviewer.provider : "Codex");

  let source = template;
  source = replaceExactly(source, tuple(DEFAULT_IMPLEMENTER), tuple(implementer), IMPLEMENTER_CALLS, "implementer agent selections");
  source = replaceExactly(source, tuple(DEFAULT_REVIEWER), tuple(reviewer), REVIEWER_CALLS, "reviewer agent selections");
  source = replaceExactly(source, 'const IMPLEMENTER_NAME = "Claude";', `const IMPLEMENTER_NAME = ${JSON.stringify(implementerName)};`, 1, "IMPLEMENTER_NAME lines");
  source = replaceExactly(source, 'const REVIEWER_NAME = "Codex";', `const REVIEWER_NAME = ${JSON.stringify(reviewerName)};`, 1, "REVIEWER_NAME lines");
  // Prompts go in last, so the replacements above never match text inside them.
  source = replaceExactly(source, 'const BUILD_TASK = "";', `const BUILD_TASK = ${JSON.stringify(prompts.build)};`, 1, "BUILD_TASK lines");
  source = replaceExactly(source, 'const REVIEW_TASK = "";', `const REVIEW_TASK = ${JSON.stringify(prompts.review)};`, 1, "REVIEW_TASK lines");
  return source;
}
