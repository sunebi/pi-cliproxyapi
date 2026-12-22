import type { CodexClientModel, PiProviderModel } from './catalog.ts'

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { resolveEndpoints } from '../config.ts'
import { codexModelId, supportsFastServiceTier, toPiModel } from './catalog.ts'
import { fetchModelsDevCostMap } from './pricing.ts'

export const MODELS_CACHE_FILE_NAME = 'cliproxyapi-models.json'
export const MODELS_REQUEST_TIMEOUT_MS = 60_000

export const DEFAULT_MODEL_STALE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface CodexClientModelsResponse {
  models?: CodexClientModel[]
  data?: CodexClientModel[]
}

export interface MappedModels {
  models: PiProviderModel[]
  fastModelIds: string[]
  inferenceBaseUrl: string
  modelsUrl: string
  fastMode?: boolean
}

interface ModelsCacheFile extends MappedModels {
  fetchedAt: number
}

interface ResolvedModelsResult {
  loaded: MappedModels
  fromCache: boolean
}

interface MergeModelsResult {
  merged: MappedModels
  retainedStaleModels: PiProviderModel[]
  droppedModelIds: string[]
}

/** HTTP error from /v1/models (used to detect 401). */
export class ModelsHttpError extends Error {
  readonly status: number
  readonly statusText: string

  constructor(status: number, statusText: string, body: string) {
    super(`models request failed: ${status} ${statusText}${body
      ? ` body=${body.slice(0, 200)}`
      : ''}`)

    this.name = 'ModelsHttpError'
    this.status = status
    this.statusText = statusText
  }
}

export function isUnauthorizedModelsError(error: unknown): boolean {
  return error instanceof ModelsHttpError && error.status === 401
}

export async function fetchCodexModels(
  modelsUrl: string,
  apiKey: string,
  timeoutMs = MODELS_REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CodexClientModel[]> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)

  const requestSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal

  const response = await fetch(modelsUrl, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
    signal: requestSignal,
  })

  // Login validation only requires HTTP 200; non-2xx means credentials/baseUrl failed.
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new ModelsHttpError(response.status, response.statusText, body)
  }

  // Status 200 is enough for success, even when the catalog is empty or non-JSON.
  let payload: unknown

  try {
    payload = await response.json()
  }
  catch {
    return []
  }

  if (Array.isArray(payload)) {
    return payload as CodexClientModel[]
  }

  if (payload && typeof payload === 'object') {
    const obj = payload as CodexClientModelsResponse

    if (Array.isArray(obj.models)) {
      return obj.models
    }

    if (Array.isArray(obj.data)) {
      return obj.data
    }
  }

  return []
}

export function loadModelsCache(agentDir: string, baseUrlInput: string): ModelsCacheFile | null {
  const cachePath = join(agentDir, MODELS_CACHE_FILE_NAME)
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<ModelsCacheFile>
    const endpoints = resolveEndpoints(baseUrlInput)

    if (
      typeof parsed.fetchedAt !== 'number'
      || parsed.modelsUrl !== endpoints.modelsUrl
      || parsed.inferenceBaseUrl !== endpoints.inferenceBaseUrl
      || !Array.isArray(parsed.models)
      || !Array.isArray(parsed.fastModelIds)
    ) {
      return null
    }

    return parsed as ModelsCacheFile
  }
  catch {
    return null
  }
}

export function saveModelsCache(agentDir: string, loaded: MappedModels, fetchedAt = Date.now()): void {
  const cachePath = join(agentDir, MODELS_CACHE_FILE_NAME)

  mkdirSync(dirname(cachePath), { recursive: true })
  writeFileSync(cachePath, `${JSON.stringify({ ...loaded, fetchedAt }, null, 2)}\n`, 'utf8')
}

/**
 * Merge newly fetched models with the existing disk cache to prevent transient
 * upstream pruning (such as HTTP 503 / 429 capacity blips) from wiping out valid models.
 */
export function mergeModelsWithExistingCache(
  existingCache: ModelsCacheFile | null,
  fresh: MappedModels,
  now = Date.now(),
  staleTtlMs = DEFAULT_MODEL_STALE_TTL_MS,
): MergeModelsResult {
  if (!existingCache || !Array.isArray(existingCache.models) || existingCache.models.length === 0) {
    const modelsWithTimestamp = fresh.models.map(model => ({
      ...model,
      lastSeenAt: now,
      stale: false,
    }))
    return {
      merged: {
        ...fresh,
        models: modelsWithTimestamp,
      },
      retainedStaleModels: [],
      droppedModelIds: [],
    }
  }

  const freshModelMap = new Map<string, PiProviderModel>()
  const freshFastSet = new Set(fresh.fastModelIds)

  for (const model of fresh.models) {
    const updated: PiProviderModel = {
      ...model,
      lastSeenAt: now,
      stale: false,
    }

    delete updated.staleSince
    freshModelMap.set(model.id, updated)
  }

  const retainedStaleModels: PiProviderModel[] = []
  const droppedModelIds: string[] = []
  const previousFastIds = new Set(existingCache.fastModelIds)

  for (const prevModel of existingCache.models) {
    if (freshModelMap.has(prevModel.id)) {
      continue
    }

    const lastSeen = prevModel.lastSeenAt ?? existingCache.fetchedAt ?? now
    const isFirstMissing = prevModel.stale !== true

    const staleSince = isFirstMissing
      ? now
      : (prevModel.staleSince ?? lastSeen)

    // Retain models from the moment they first go missing until they have been
    // missing across the full stale retention window.
    if (now - staleSince < staleTtlMs) {
      const retained: PiProviderModel = {
        ...prevModel,
        lastSeenAt: lastSeen,
        staleSince,
        stale: true,
      }

      retainedStaleModels.push(retained)

      if (previousFastIds.has(prevModel.id))
        freshFastSet.add(prevModel.id)
    }
    else {
      droppedModelIds.push(prevModel.id)
    }
  }

  const mergedModels = [
    ...freshModelMap.values(),
    ...retainedStaleModels,
  ]

  return {
    merged: {
      ...fresh,
      models: mergedModels,
      fastModelIds: Array.from(freshFastSet),
    },
    retainedStaleModels,
    droppedModelIds,
  }
}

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
