import type { MappedModels, ModelsCacheFile, ResolvedModelsResult } from './types.ts'
import { resolveEndpoints } from '../config.ts'
import { loadModelsCache, mergeModelsWithExistingCache, saveModelsCache } from './cache.ts'
import { codexModelId, supportsFastServiceTier, toPiModel } from './catalog.ts'
import { MODELS_REQUEST_TIMEOUT_MS } from './constants.ts'
import { fetchCodexModels } from './fetch.ts'
import { fetchModelsDevCostMap } from './pricing.ts'

export async function loadMappedModels(
  baseUrlInput: string,
  apiKey: string,
  timeoutOrFastMode: number | boolean = MODELS_REQUEST_TIMEOUT_MS,
  agentDir?: string,
  signal?: AbortSignal,
): Promise<MappedModels> {
  const pricingEnabled = typeof timeoutOrFastMode === 'boolean'

  const effectiveFastMode = typeof timeoutOrFastMode === 'boolean'
    ? timeoutOrFastMode
    : false

  const timeoutMs = typeof timeoutOrFastMode === 'number'
    ? timeoutOrFastMode
    : MODELS_REQUEST_TIMEOUT_MS

  const endpoints = resolveEndpoints(baseUrlInput)

  const [remoteModels, costCatalog] = await Promise.all([
    fetchCodexModels(endpoints.modelsUrl, apiKey, timeoutMs, signal),
    pricingEnabled
      ? fetchModelsDevCostMap(agentDir, false, signal)
      : Promise.resolve(undefined),
  ])

  const models = remoteModels.flatMap(model => toPiModel(model, costCatalog, effectiveFastMode) ?? [])

  const fastModelIds = Array.from(
    new Set(
      remoteModels
        .filter(supportsFastServiceTier)
        .map(codexModelId)
        .filter(modelId => modelId.length > 0),
    ),
  )

  // Empty catalog is valid: credentials passed (HTTP 200), just no usable models yet.
  return {
    models,
    fastModelIds,
    inferenceBaseUrl: endpoints.inferenceBaseUrl,
    modelsUrl: endpoints.modelsUrl,
    ...(pricingEnabled
      ? { fastMode: effectiveFastMode }
      : {}),
  }
}

/**
 * Load mapped models from the matching cache, or fetch remotely and update the cache.
 * A forced refresh bypasses the cache read but still retains models missing from the
 * fresh catalog. replaceCache writes that catalog as-is after a successful fetch.
 */
export async function resolveMappedModels(
  agentDir: string,
  baseUrlInput: string,
  apiKey: string,
  options: {
    forceRefresh?: boolean
    replaceCache?: boolean
    fastMode?: boolean
    signal?: AbortSignal
    shouldCommit?: () => boolean
    staleTtlMs?: number
  } = {},
): Promise<ResolvedModelsResult> {
  const cacheMatchesFastMode = (cache: ModelsCacheFile): boolean =>
    options.fastMode === undefined || (cache.fastMode ?? false) === options.fastMode

  const existingCache = loadModelsCache(agentDir, baseUrlInput)

  if (!options.forceRefresh && !options.replaceCache && existingCache && cacheMatchesFastMode(existingCache)) {
    return { loaded: existingCache, fromCache: true }
  }

  const fresh = await loadMappedModels(baseUrlInput, apiKey, options.fastMode, agentDir, options.signal)

  const { merged } = mergeModelsWithExistingCache(
    options.replaceCache ? null : existingCache,
    fresh,
    Date.now(),
    options.staleTtlMs,
  )

  if (!options.signal?.aborted && (options.shouldCommit?.() ?? true)) {
    saveModelsCache(agentDir, merged)
  }

  return { loaded: merged, fromCache: false }
}
