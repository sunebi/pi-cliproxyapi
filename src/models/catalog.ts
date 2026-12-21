import type {
  CodexClientModel,
  ModelsDevCostCatalog,
  PiProviderModel,
  PiProviderModelCompat,
  ThinkingLevelMap,
} from './types.ts'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, PI_THINKING_LEVELS, ZERO_COST } from './constants.ts'
import { matchModelCost } from './pricing.ts'

export function extractReasoningEfforts(model: CodexClientModel): string[] {
  const efforts = new Set<string>()

  for (const entry of model.supported_reasoning_levels ?? []) {
    const effort = typeof entry === 'string'
      ? entry
      : entry?.effort

    const normalized = typeof effort === 'string'
      ? effort.trim().toLowerCase()
      : ''

    if (normalized)
      efforts.add(normalized)
  }

  return Array.from(efforts)
}

export function buildThinkingLevelMap(efforts: string[]): ThinkingLevelMap | undefined {
  if (efforts.length === 0) {
    return undefined
  }

  const supported = new Set(efforts)
  const map: ThinkingLevelMap = {}

  for (const level of PI_THINKING_LEVELS) {
    if (level === 'off') {
      map.off = supported.has('none')
        ? 'none'
        : null
      continue
    }
    map[level] = supported.has(level)
      ? level
      : null
  }

  return map
}

export function buildInputModalities(model: CodexClientModel): Array<'text' | 'image'> {
  const raw = model.input_modalities ?? []
  const input: Array<'text' | 'image'> = []

  for (const modality of raw) {
    const value = String(modality).trim().toLowerCase()
    if ((value === 'text' || value === 'image') && !input.includes(value)) {
      input.push(value)
    }
  }

  if (!input.includes('text')) {
    input.unshift('text')
  }

  return input
}

export function codexModelId(model: CodexClientModel): string {
  return (model.slug ?? model.id ?? '').trim()
}

export function supportsFastServiceTier(model: CodexClientModel): boolean {
  return model.supports_decisions !== true && Array.isArray(model.service_tiers) && model.service_tiers.length > 0
}

export function supportsReasoningEffortUpdates(model: CodexClientModel): boolean {
  return model.supports_reasoning_effort_updates === true
}

export function supportsOpenAIGrammarTools(model: CodexClientModel): boolean {
  return (
    model.supports_decisions !== true
    && typeof model.apply_patch_tool_type === 'string'
    && model.apply_patch_tool_type.trim().toLowerCase() === 'freeform'
  )
}

export function toPiModel(
  model: CodexClientModel,
  costCatalog?: ModelsDevCostCatalog,
  fastMode = false,
): PiProviderModel | null {
  const id = codexModelId(model)

  if (!id) {
    return null
  }

  const decisions = model.supports_decisions === true

  if (!decisions && String(model.visibility ?? '').toLowerCase() === 'hide') {
    return null
  }

  const efforts = extractReasoningEfforts(model)
  const hasReasoning = efforts.some(effort => effort !== 'none')

  const contextWindow
    = (typeof model.context_window === 'number' && model.context_window > 0
      ? model.context_window
      : undefined)
    ?? (typeof model.max_context_window === 'number' && model.max_context_window > 0
      ? model.max_context_window
      : undefined)
    ?? DEFAULT_CONTEXT_WINDOW

  const cost = costCatalog
    ? matchModelCost(id, costCatalog, fastMode && supportsFastServiceTier(model))
    : { ...ZERO_COST }

  const maxTokens
    = (typeof model.max_tokens === 'number' && Number.isFinite(model.max_tokens) && model.max_tokens > 0
      ? model.max_tokens
      : undefined)
    ?? (typeof model.max_output_tokens === 'number'
      && Number.isFinite(model.max_output_tokens)
      && model.max_output_tokens > 0
      ? model.max_output_tokens
      : undefined)
    ?? (typeof model.max_completion_tokens === 'number'
      && Number.isFinite(model.max_completion_tokens)
      && model.max_completion_tokens > 0
      ? model.max_completion_tokens
      : undefined)
    ?? DEFAULT_MAX_TOKENS

  const compat: PiProviderModelCompat = {}

  if (hasReasoning && supportsReasoningEffortUpdates(model)) {
    compat.supportsMidConvoEffort = true
  }

  if (supportsOpenAIGrammarTools(model)) {
    compat.supportsOpenAIGrammarTools = true
  }

  return {
    id,
    name: (model.display_name ?? model.name ?? id).trim() || id,
    reasoning: hasReasoning,
    input: buildInputModalities(model),
    cost,
    contextWindow,
    maxTokens,
    thinkingLevelMap: buildThinkingLevelMap(efforts),
    ...(Object.keys(compat).length > 0
      ? { compat }
      : {}),
    ...(decisions
      ? { decisions }
      : {}),
  }
}
