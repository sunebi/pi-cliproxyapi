export const MODELS_CACHE_FILE_NAME = 'cliproxyapi-models.json'
export const MODELS_REQUEST_TIMEOUT_MS = 60_000
export const MODELS_DEV_CACHE_TTL_MS = 24 * 60 * 60 * 1000

export const ZERO_COST = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
} as const

export const DEFAULT_MAX_TOKENS = 16384
export const DEFAULT_CONTEXT_WINDOW = 128000

export const PI_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const

export const MODEL_NAMESPACE_PREFIX
  = /^(openai|anthropic|google(?:-vertex)?|xai|deepseek|mistral|cohere|zhipuai|moonshotai|minimax|meta)[/:.]/i

export const MODEL_PROVIDER_PREFERENCES: Array<{ pattern: RegExp, providers: string[] }> = [
  {
    pattern: /^(?:gpt-|o[134](?:-|$)|chatgpt-|codex-)/,
    providers: ['openai', 'openai-codex', 'opencode'],
  },
  {
    pattern: /^claude-/,
    providers: ['anthropic'],
  },
  {
    pattern: /^(?:gemini-|gemma-)/,
    providers: ['google', 'google-vertex'],
  },
  {
    pattern: /^grok-/,
    providers: ['xai'],
  },
  {
    pattern: /^deepseek-/,
    providers: ['deepseek'],
  },
  {
    pattern: /^mistral-/,
    providers: ['mistral'],
  },
  {
    pattern: /^command-/,
    providers: ['cohere'],
  },
  {
    pattern: /^glm-/,
    providers: ['zhipuai'],
  },
  {
    pattern: /^(?:kimi-|moonshot-)/,
    providers: ['moonshotai'],
  },
  {
    pattern: /^minimax-/,
    providers: ['minimax'],
  },
  {
    pattern: /^llama-/,
    providers: ['meta'],
  },
]

/** Explicit aliases for proxy-specific model ids whose billable base model is known. */
export const MODEL_PRICE_ALIASES: Record<string, string[]> = {
  'gemini-pro-agent': ['gemini-3.1-pro-preview'],
  'gemini-3.1-pro-low': ['gemini-3.1-pro-preview'],
  'gemini-3.6-flash-high': ['gemini-3.6-flash'],
  'gemini-3-flash-agent': ['gemini-3.5-flash'],
  'grok-composer-2.5-fast': ['grok-4.3'],
  'grok-3-mini': ['xai/grok-3-mini'],
}

export const DEFAULT_MODEL_STALE_TTL_MS = 7 * 24 * 60 * 60 * 1000
