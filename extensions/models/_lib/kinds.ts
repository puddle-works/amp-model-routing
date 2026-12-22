/**
 * What this version knows about each type of connection. A type that isn't
 * here might serve anything, might be paused, might replace another of its
 * type when turned on, and is never tested.
 *
 * @module
 */

/** A group of models with one start, such as every Claude model. */
export interface Family {
  prefix: string;
  label: string;
}
/** Every Claude model. */
export const CLAUDE: Family = {
  prefix: "anthropic/claude-",
  label: "Claude models",
};
/** Every OpenAI model. */
export const OPENAI: Family = { prefix: "openai/", label: "OpenAI models" };

/** One type of connection. */
export interface Kind {
  label: string;
  /** Only a subscription is ever paused by Amp. */
  subscription: boolean;
  /** Several can be on at once. */
  together: boolean;
  /** What it surely serves without a mapping. */
  serves?: Family;
  /** The start of the only models it might serve without a mapping. Missing: it might serve any. */
  only?: string[];
  /** What its lines in `amp usage` start with. */
  usage?: string;
  /** Why it isn't tested. Missing: Amp's check is known to call no model. */
  noTest?: string;
}

const CALLS = "Amp's check calls a model";
const UNSURE = "Amp's check may call a model";

const router = (label: string, more: Partial<Kind> = {}): Kind => ({
  label,
  subscription: false,
  together: true,
  noTest: UNSURE,
  ...more,
});
const subscription = (label: string, more: Partial<Kind> = {}): Kind => ({
  label,
  subscription: true,
  together: false,
  noTest: UNSURE,
  ...more,
});

const KINDS: Record<string, Kind> = {
  // Both seen: the check only lists models, and two subscriptions stay on.
  claude_sub: subscription("Claude subscription", {
    together: true,
    serves: CLAUDE,
    only: ["anthropic/"],
    usage: "Claude Subscription",
    noTest: undefined,
  }),
  anthropic: router("Anthropic API key", {
    serves: CLAUDE,
    only: ["anthropic/"],
    noTest: undefined,
  }),
  // Seen: the check asks for a response from a model.
  chatgpt: subscription("ChatGPT subscription", {
    only: ["openai/"],
    usage: "ChatGPT Subscription",
    noTest: CALLS,
  }),
  openai_chatgpt: subscription("ChatGPT subscription (legacy)", {
    together: true,
    only: ["openai/"],
    usage: "ChatGPT Subscription (Legacy)",
    noTest: CALLS,
  }),
  openai: router("OpenAI API key", { serves: OPENAI, only: ["openai/"] }),
  xai_grok: subscription("SuperGrok subscription", { only: ["xai/"] }),
  xai: router("SpaceXAI API key", { only: ["xai/"] }),
  meta: router("Meta AI API key", { only: ["meta/"] }),
  // Amp documents that its check only fetches the list of models.
  github_copilot: subscription("GitHub Copilot subscription", {
    noTest: undefined,
  }),
  google_ai_ultra: subscription("Google AI Ultra subscription", {
    only: ["google"],
  }),
  cursor_sub: subscription("Cursor subscription"),
  antigravity_sub: subscription("Antigravity subscription"),
  deepseek: router("DeepSeek", { only: ["deepseek/"] }),
  zai: router("Z.ai", { only: ["zhipuai/", "zai/"] }),
  alibaba: router("Alibaba Cloud", { only: ["alibaba/"] }),
  kimi: router("Kimi Code", { only: ["moonshotai/", "kimi/"] }),
  // Seen: the check only reads the usage.
  opencode_go: router("OpenCode Go", { noTest: undefined }),
  google_ai_studio: router("Google AI Studio key", {
    only: ["google"],
    noTest: CALLS,
  }),
  custom_url: router("Custom URL", { noTest: CALLS }),
  fireworks: router("Fireworks"),
  baseten: router("Baseten"),
  nvidia: router("NVIDIA"),
  boundless: router("Boundless"),
  ollama_cloud: router("Ollama Cloud"),
  openrouter: router("OpenRouter"),
  vercel_ai_gateway: router("Vercel AI Gateway"),
  cloudflare_ai_gateway: router("Cloudflare AI Gateway"),
  ngrok_ai_gateway: router("ngrok AI Gateway"),
  google_cloud_agent_platform: router("Google Cloud Agent Platform"),
  amazon_bedrock: router("Amazon Bedrock"),
  azure_ai_foundry: router("Microsoft Foundry"),
};

/** What is known about a type as Amp's list names it, such as `model_provider_anthropic`. */
export function kindOf(type: string): Kind {
  const short = type.replace(/^model_provider_/, "");
  return Object.hasOwn(KINDS, short) ? KINDS[short] : {
    label: `unknown type ${short}`,
    subscription: true,
    together: false,
    noTest: UNSURE,
  };
}

/** The types whose lines in `amp usage` start with this label. A "ChatGPT Subscription" may be either kind. */
export function typesOfUsage(label: string): string[] {
  return Object.keys(KINDS).filter((short) => {
    const usage = KINDS[short].usage;
    return usage === label || usage === `${label} (Legacy)`;
  }).map((short) => `model_provider_${short}`);
}

/** Every label a usage line can start with. */
export const USAGE_LABELS: string[] = Object.values(KINDS).flatMap((k) =>
  k.usage ? [k.usage] : []
);
