import type { PiProviderModel } from './catalog.ts'
import type { MappedModels } from './load.ts'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveEndpoints } from '../config.ts'

const tempAgentDirs: string[] = []

export function createModel(id: string): PiProviderModel {
  return {
    id,
    name: id,
    reasoning: false,
    input: ['text'],
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: 128000,
    maxTokens: 16384,
  }
}

export function createCodexModel(id: string, fast = false) {
  return {
    slug: id,
    display_name: id,
    input_modalities: ['text'],
    ...(fast
      ? {
          service_tiers: [
            { id: 'priority', name: 'Fast' },
          ],
        }
      : {}),
  }
}

export function createMappedModels(
  options: { models?: PiProviderModel[], fastModelIds?: string[], fastMode?: boolean } = {},
): MappedModels {
  const endpoints = resolveEndpoints('http://127.0.0.1:8317')
  return {
    models: options.models ?? [],
    fastModelIds: options.fastModelIds ?? [],
    inferenceBaseUrl: endpoints.inferenceBaseUrl,
    modelsUrl: endpoints.modelsUrl,
    ...(options.fastMode === undefined
      ? {}
      : { fastMode: options.fastMode }),
  }
}

export function tempAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-cache-test-'))

  tempAgentDirs.push(dir)

  return dir
}

export function removeTempAgentDirs(): void {
  for (const dir of tempAgentDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
}
