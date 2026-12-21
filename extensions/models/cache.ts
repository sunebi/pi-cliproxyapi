import type { MappedModels, MergeModelsResult, ModelsCacheFile, PiProviderModel } from './types.ts'

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { resolveEndpoints } from '../config.ts'
import { DEFAULT_MODEL_STALE_TTL_MS, MODELS_CACHE_FILE_NAME } from './constants.ts'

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
