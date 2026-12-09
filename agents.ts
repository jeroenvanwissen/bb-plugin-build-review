// Picks the agent for each role from a fallback chain, skipping providers that
// are not available, and keeps the builder and the reviewer apart: different
// providers, and models from different vendors where the catalog allows it.
import type { AgentChoice } from "./render.ts";

export type Role = "builder" | "reviewer";

export const COPILOT = "acp-github-copilot-cli";

// A fixed model, or `model: null` to pick one from the provider's catalog.
export interface Candidate {
  provider: string;
  model: string | null;
  reasoningLevel: string;
  name: string;
}

const CLAUDE: Candidate = { provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high", name: "Claude" };
const CODEX: Candidate = { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", name: "Codex" };
const COPILOT_ANY: Candidate = { provider: COPILOT, model: null, reasoningLevel: "high", name: "Copilot" };

// Audits and builds: Claude, then Codex, then Copilot.
// Reviews: Codex, then Copilot, then Claude.
export const CHAINS: Record<Role, readonly Candidate[]> = {
  builder: [CLAUDE, CODEX, COPILOT_ANY],
  reviewer: [CODEX, COPILOT_ANY, CLAUDE],
};

export interface CatalogModel {
  id: string;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: ReadonlyArray<{ reasoningEffort: string }>;
}

// What the resolver needs to know about the machine the agents run on.
export interface Catalog {
  available(provider: string): Promise<boolean>;
  // The provider's models, or null when they cannot be listed.
  models(provider: string): Promise<CatalogModel[] | null>;
}

export interface Resolved extends AgentChoice {
  name: string;
  // Why earlier candidates in the chain were passed over.
  skipped: string[];
}

export type Vendor = "anthropic" | "openai" | "google" | "xai" | "other";

export function vendorOf(model: string): Vendor {
  const m = model.toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return "anthropic";
  if (/gpt|codex|^o\d/.test(m)) return "openai";
  if (/gemini/.test(m)) return "google";
  if (/grok/.test(m)) return "xai";
  return "other";
}

function reasoningFor(model: CatalogModel | undefined, wanted: string): string {
  const levels = model?.supportedReasoningEfforts?.map((l) => l.reasoningEffort) ?? [];
  if (levels.length === 0 || levels.includes(wanted)) return wanted;
  return model?.defaultReasoningEffort || levels[levels.length - 1]!;
}

// Copilot serves several vendors' models. Prefer one from a vendor the other
// role is not using: OpenAI models next to a Claude builder, Claude models
// otherwise.
function pickCatalogModel(models: CatalogModel[], avoid: Vendor | null): CatalogModel | undefined {
  const preferred: Vendor[] = avoid === "anthropic" ? ["openai", "google", "xai", "other"] : ["anthropic", "openai", "google", "xai", "other"];
  for (const vendor of preferred) {
    if (vendor === avoid) continue;
    const inVendor = models.filter((m) => vendorOf(m.id) === vendor);
    const pick = inVendor.find((m) => m.isDefault) ?? inVendor[0];
    if (pick) return pick;
  }
  return undefined;
}

type Strictness = "vendor" | "provider" | "none";

async function tryCandidate(
  candidate: Candidate,
  catalog: Catalog,
  other: AgentChoice | undefined,
  strictness: Strictness,
): Promise<{ choice?: Resolved; reason?: string }> {
  if (other && strictness !== "none" && candidate.provider === other.provider) {
    return { reason: `${candidate.name}: same provider as the other role` };
  }
  if (!(await catalog.available(candidate.provider))) return { reason: `${candidate.name}: provider ${candidate.provider} not available` };
  const avoidVendor = other && strictness === "vendor" ? vendorOf(other.model) : null;
  const models = await catalog.models(candidate.provider);

  if (candidate.model === null) {
    const pick = models ? pickCatalogModel(models, avoidVendor) : undefined;
    if (!pick) return { reason: `${candidate.name}: no suitable model in the catalog` };
    return { choice: { provider: candidate.provider, model: pick.id, reasoningLevel: reasoningFor(pick, candidate.reasoningLevel), name: candidate.name, skipped: [] } };
  }
  if (avoidVendor && vendorOf(candidate.model) === avoidVendor) {
    return { reason: `${candidate.name}: same model vendor as the other role` };
  }
  const listed = models?.find((m) => m.id === candidate.model);
  if (models && models.length > 0 && !listed) return { reason: `${candidate.name}: model ${candidate.model} not offered` };
  return {
    choice: { provider: candidate.provider, model: candidate.model, reasoningLevel: reasoningFor(listed, candidate.reasoningLevel), name: candidate.name, skipped: [] },
  };
}

// Walks the role's chain. With `other` (the agent already chosen for the other
// role), it first looks for a different provider with a different model
// vendor, then for just a different provider, and only then accepts the same.
export async function resolveRole(role: Role, catalog: Catalog, other?: AgentChoice): Promise<Resolved> {
  const passes: Strictness[] = other ? ["vendor", "provider", "none"] : ["none"];
  const skipped: string[] = [];
  for (const strictness of passes) {
    for (const candidate of CHAINS[role]) {
      const { choice, reason } = await tryCandidate(candidate, catalog, other, strictness);
      if (choice) return { ...choice, skipped };
      if (reason && !skipped.includes(reason)) skipped.push(reason);
    }
  }
  throw new Error(`no ${role} agent is available: ${skipped.join("; ")}`);
}

export function describe(choice: Resolved | AgentChoice): string {
  return `${choice.provider} / ${choice.model} / ${choice.reasoningLevel}`;
}
