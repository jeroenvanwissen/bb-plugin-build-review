// Composes the first message for each thread `bb labs` starts. The task files
// in prompts/ are used verbatim; a short assignment above them supplies what
// the command line chose (the issue or PR number).
import { AUDIT_PROMPT, BUILD_PROMPT, REVIEW_PROMPT } from "./generated.ts";

const SEPARATOR = "\n\n---\n\n";

export function auditPrompt(): string {
  return "Your assignment: carry out the task below on this repository." + SEPARATOR + AUDIT_PROMPT;
}

export function buildPrompt(issue: number): string {
  return (
    `Your assignment: resolve GitHub issue #${issue}. Read all of it with \`gh issue view ${issue} --comments\`. ` +
    `This replaces the task's "oldest open issue" selection: work on issue #${issue}, and if it is closed or does not exist, stop and report. ` +
    "Everything else in the task below applies as written." +
    SEPARATOR +
    BUILD_PROMPT
  );
}

export function reviewPrompt(pr: number): string {
  return (
    `Your assignment: review GitHub pull request #${pr}. Use ${pr} wherever the task below says <PR_NUMBER>. ` +
    "GitHub refuses --approve and --request-changes on a PR opened by your own account; if gh refuses for that reason, " +
    "submit with --comment and put your decision in the body's first line." +
    SEPARATOR +
    REVIEW_PROMPT
  );
}

// Only characters that are safe unquoted in a POSIX shell word.
const SHELL_SAFE = /^[A-Za-z0-9._:@\/+=-]+$/;

export function shellWord(value: string, what: string): string {
  if (SHELL_SAFE.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  throw new Error(`${what} must not contain a single quote`);
}

export interface BuildReviewRequest {
  issue: number;
  pr?: number;
  maxRounds?: number;
  // `bb labs script` options, already validated, as name/value pairs.
  scriptOptions: Array<[string, string]>;
}

export function buildReviewCommand(request: BuildReviewRequest): string {
  const args: Record<string, number> = { issue: request.issue };
  if (request.pr !== undefined) args.pr = request.pr;
  if (request.maxRounds !== undefined) args.maxRounds = request.maxRounds;
  const options = request.scriptOptions.map(([name, value]) => ` --${name} ${shellWord(value, `--${name}`)}`).join("");
  return `bb workflows run --script "$(bb labs script${options})" --args '${JSON.stringify(args)}'`;
}

export function buildReviewPrompt(request: BuildReviewRequest): string {
  const command = buildReviewCommand(request);
  return (
    `Start the build-review workflow for GitHub issue #${request.issue}: an implementer agent resolves the issue and opens a PR, ` +
    "a reviewer agent reviews it on GitHub, and they loop until the reviewer approves.\n\n" +
    "1. Start it by running exactly this command:\n\n" +
    "```sh\n" +
    command +
    "\n```\n\n" +
    "2. Do not do the build or the review yourself, and do not change any files: the workflow's agents do that.\n" +
    "3. Follow the run with `bb workflows status <run-id>` until it finishes. Then report the PR URL, the result status " +
    "(approved, needs_human, or blocked), the verdict of each round, and any outstanding blocking issues or the reason it was blocked.\n" +
    "If the command fails, report the error and stop."
  );
}
