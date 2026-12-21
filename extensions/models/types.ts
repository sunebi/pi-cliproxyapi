/** Local shape matching pi ThinkingLevelMap; avoid hard runtime peer imports here. */
export type ThinkingLevelMap = Partial<
  Record<'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra', string | null>
>

/** Local subset of pi OpenAIResponsesCompat; only the flags this plugin emits. */
export interface PiProviderModelCompat {
  supportsMidConvoEffort?: boolean
  supportsOpenAIGrammarTools?: boolean
}

interface CodexReasoningLevel {
  effort?: string
  description?: string
}

interface CodexServiceTier {
  id?: string
  name?: string
  description?: string
}

export interface CodexClientModel {
  slug?: string
  id?: string
  display_name?: string
  name?: string
  description?: string
  context_window?: number
  max_context_window?: number
  max_tokens?: number
  max_output_tokens?: number
  max_completion_tokens?: number
  input_modalities?: string[]
  supported_reasoning_levels?: CodexReasoningLevel[] | string[]
  supports_reasoning_effort_updates?: boolean
  supports_decisions?: boolean
  apply_patch_tool_type?: string | null
  default_service_tier?: string | null
  service_tiers?: Array<CodexServiceTier | string>
  additional_speed_tiers?: string[]
  visibility?: string
}

export interface CodexClientModelsResponse {
  models?: CodexClientModel[]
  data?: CodexClientModel[]
}

export interface PiProviderCostTier {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Apply this rate when total input-side usage is above this threshold. */
  inputTokensAbove: number
}

export interface PiProviderCost {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tiers?: PiProviderCostTier[]
}

export interface PiProviderModel {
  id: string
  name: string
  reasoning: boolean
  input: Array<'text' | 'image'>
  cost: PiProviderCost
  contextWindow: number
  maxTokens: number
  thinkingLevelMap?: ThinkingLevelMap
  compat?: PiProviderModelCompat
  decisions?: true
  stale?: boolean
  lastSeenAt?: number
  staleSince?: number
}

export interface MappedModels {
  models: PiProviderModel[]
  fastModelIds: string[]
  inferenceBaseUrl: string
  modelsUrl: string
  fastMode?: boolean
}

export interface ModelsCacheFile extends MappedModels {
  fetchedAt: number
}

export interface ModelsDevCostPayload {
  input?: unknown
  output?: unknown
  cache_read?: unknown
  cache_write?: unknown
  tiers?: unknown
  context_over_200k?: unknown
}

interface ModelsDevModePayload {
  cost?: ModelsDevCostPayload
}

export interface ModelsDevModelPayload {
  cost?: ModelsDevCostPayload
  experimental?: {
    modes?: Record<string, ModelsDevModePayload | undefined>
  }
}

export interface ModelsDevCostEntry {
  providerId: string
  modelId: string
  standard: PiProviderCost
  fast?: PiProviderCost
}

export interface ModelsDevCostCatalog {
  exact: Map<string, ModelsDevCostEntry[]>
  normalized: Map<string, ModelsDevCostEntry[]>
}

export interface ResolvedModelsResult {
  loaded: MappedModels
  fromCache: boolean
}

export interface ModelsDevCacheFile {
  timestamp: number
  providers: Record<string, unknown>
}

export interface MergeModelsResult {
  merged: MappedModels
  retainedStaleModels: PiProviderModel[]
  droppedModelIds: string[]
}
