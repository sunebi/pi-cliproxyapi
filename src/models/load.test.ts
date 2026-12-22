import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCodexModel, createMappedModels, createModel, removeTempAgentDirs, tempAgentDir } from './fixtures.ts'
import {
  DEFAULT_MODEL_STALE_TTL_MS,
  fetchCodexModels,
  isUnauthorizedModelsError,
  loadMappedModels,
  loadModelsCache,
  mergeModelsWithExistingCache,
  MODELS_CACHE_FILE_NAME,
  MODELS_REQUEST_TIMEOUT_MS,
  ModelsHttpError,
  resolveMappedModels,
  saveModelsCache,
} from './load.ts'

afterEach(removeTempAgentDirs)

describe('modelsHttpError', () => {
  it('detects unauthorized status', () => {
    const unauthorized = new ModelsHttpError(401, 'Unauthorized', 'nope')
    const forbidden = new ModelsHttpError(403, 'Forbidden', '')

    expect(isUnauthorizedModelsError(unauthorized)).toBe(true)
    expect(isUnauthorizedModelsError(forbidden)).toBe(false)
    expect(isUnauthorizedModelsError(new Error('401'))).toBe(false)
    expect(unauthorized.message).toContain('401')
  })
})

describe('models cache helpers', () => {
  it('save and load round-trip cache when endpoints match', () => {
    const agentDir = tempAgentDir()

    const loaded = createMappedModels({
      models: [
        createModel('cached-model'),
      ],
      fastModelIds: ['fast-model'],
    })

    const fetchedAt = Date.now() - 60 * 60 * 1000

    saveModelsCache(agentDir, loaded, fetchedAt)
    const cache = loadModelsCache(agentDir, 'http://127.0.0.1:8317')

    expect(cache).toEqual({ ...loaded, fetchedAt })
  })

  it('returns null when the cache file is missing', () => {
    const agentDir = tempAgentDir()
    expect(loadModelsCache(agentDir, 'http://127.0.0.1:8317')).toBeNull()
  })

  it('returns null when the cached endpoint URLs do not match', () => {
    const agentDir = tempAgentDir()

    const loaded = createMappedModels({
      models: [
        createModel('m1'),
      ],
    })

    saveModelsCache(agentDir, loaded, Date.now())

    expect(loadModelsCache(agentDir, 'http://127.0.0.1:9999')).toBeNull()
  })

  it('matches cache across equivalent baseUrl forms', () => {
    const agentDir = tempAgentDir()

    const loaded = createMappedModels({
      models: [
        createModel('m1'),
      ],
    })

    const fetchedAt = Date.now()

    saveModelsCache(agentDir, loaded, fetchedAt)

    expect(loadModelsCache(agentDir, '127.0.0.1:8317')).toEqual({ ...loaded, fetchedAt })
    expect(loadModelsCache(agentDir, 'http://127.0.0.1:8317/')).toEqual({ ...loaded, fetchedAt })
    expect(loadModelsCache(agentDir, 'http://127.0.0.1:8317/v1')).toEqual({ ...loaded, fetchedAt })
  })

  it('writes pretty-printed JSON to disk', () => {
    const agentDir = tempAgentDir()

    const loaded = createMappedModels({
      models: [
        createModel('m1'),
      ],
    })

    saveModelsCache(agentDir, loaded, 12345)

    const raw = readFileSync(join(agentDir, MODELS_CACHE_FILE_NAME), 'utf8')

    expect(raw.endsWith('\n')).toBe(true)
    expect(JSON.parse(raw)).toEqual({ ...loaded, fetchedAt: 12345 })
  })
})

describe('models request timeout wiring', () => {
  it('uses the 60-second default timeout for mapped model requests', async () => {
    const timeoutSpy = vi.spyOn(globalThis.AbortSignal, 'timeout')

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ models: [] }), { status: 200 }))

    try {
      await loadMappedModels('http://127.0.0.1:8317', 'key')
      expect(MODELS_REQUEST_TIMEOUT_MS).toBe(60_000)
      expect(timeoutSpy).toHaveBeenCalledWith(MODELS_REQUEST_TIMEOUT_MS)
      expect(timeoutSpy).toHaveBeenCalledTimes(1)
      const requestInit = fetchMock.mock.calls[0]?.[1]

      expect(requestInit).toBeDefined()
      expect(requestInit).toHaveProperty('signal')
    }
    finally {
      fetchMock.mockRestore()
      timeoutSpy.mockRestore()
    }
  })

  it('uses the 60-second default timeout through fetchCodexModels', async () => {
    const timeoutSpy = vi.spyOn(globalThis.AbortSignal, 'timeout')

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ models: [] }), { status: 200 }))

    try {
      await fetchCodexModels('http://127.0.0.1:8317/v1/models?client_version=pi', 'key')
      expect(timeoutSpy).toHaveBeenCalledWith(60_000)
      const requestInit = fetchMock.mock.calls[0]?.[1]

      expect(requestInit).toBeDefined()
      expect(requestInit).toHaveProperty('signal')
    }
    finally {
      fetchMock.mockRestore()
      timeoutSpy.mockRestore()
    }
  })
})

describe('resolveMappedModels cache behavior', () => {
  it('returns an existing cache without fetching regardless of age', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('cached'),
      ],
      fastModelIds: ['fast-cached'],
    })

    saveModelsCache(agentDir, cached, 1)

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('should not fetch'))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key')

      expect(fetchMock).not.toHaveBeenCalled()
      expect(result.fromCache).toBe(true)
      expect(result.loaded.models).toEqual(cached.models)
      expect(result.loaded.fastModelIds).toEqual(['fast-cached'])
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('does not use a cache generated for a different Fast mode', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('cached'),
      ],
      fastMode: false,
    })

    saveModelsCache(agentDir, cached, Date.now())

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('models.dev')) {
        return new Response('{}', { status: 200 })
      }
      return new Response(JSON.stringify({
        models: [
          createCodexModel('remote-fast'),
        ],
      }), { status: 200 })
    })

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', { fastMode: true })

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(result.fromCache).toBe(false)
      expect(result.loaded.models[0]?.id).toBe('remote-fast')
      expect(loadModelsCache(agentDir, 'http://127.0.0.1:8317')?.fastMode).toBe(true)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('fetches remotely when no cache exists', async () => {
    const agentDir = tempAgentDir()

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({
        models: [
          createCodexModel('remote'),
        ],
      }), { status: 200 }))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key')

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result.fromCache).toBe(false)
      expect(result.loaded.models.map(model => model.id)).toEqual(['remote'])
      const diskCache = loadModelsCache(agentDir, 'http://127.0.0.1:8317')

      expect(diskCache?.models[0]!.id).toBe('remote')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('forceRefresh bypasses even a fresh cache', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('cached'),
      ],
    })

    saveModelsCache(agentDir, cached, Date.now())

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({
        models: [
          createCodexModel('forced'),
        ],
      }), { status: 200 }))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', {
        forceRefresh: true,
      })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result.fromCache).toBe(false)
      expect(result.loaded.models[0]!.id).toBe('forced')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('leaves the existing cache untouched until a forced refresh', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('cached-fallback'),
      ],
    })

    saveModelsCache(agentDir, cached, 1)

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key')

      expect(fetchMock).not.toHaveBeenCalled()
      expect(result.fromCache).toBe(true)
      expect(result.loaded.models[0]!.id).toBe('cached-fallback')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('does not fall back when forceRefresh is requested and the remote call fails', async () => {
    const agentDir = tempAgentDir()

    const stale = createMappedModels({
      models: [
        createModel('stale'),
      ],
    })

    saveModelsCache(agentDir, stale, 1)

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'))

    try {
      await expect(
        resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', { forceRefresh: true }),
      ).rejects.toThrow('network down')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('retains previously cached models with stale marker when remote catalog temporarily shrinks (Issue #34)', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('gemini-3.8-flash-high'),
        createModel('gpt-4o'),
      ],
      fastModelIds: ['gemini-3.8-flash-high'],
    })

    saveModelsCache(agentDir, cached, Date.now())

    // Remote catalog temporarily drops gemini-3.8-flash-high due to transient 503
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({
        models: [
          createCodexModel('gpt-4o'),
        ],
      }), { status: 200 }))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', {
        forceRefresh: true,
      })

      expect(result.fromCache).toBe(false)
      // gemini-3.8-flash-high must be preserved as stale rather than permanently dropped
      const geminiModel = result.loaded.models.find(m => m.id === 'gemini-3.8-flash-high')

      expect(geminiModel).toBeDefined()
      expect(geminiModel?.stale).toBe(true)
      expect(result.loaded.fastModelIds).toContain('gemini-3.8-flash-high')

      // On-disk cache must also retain the model across sessions
      const diskCache = loadModelsCache(agentDir, 'http://127.0.0.1:8317')

      expect(diskCache?.models.find(m => m.id === 'gemini-3.8-flash-high')).toBeDefined()
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('replaceCache overwrites the cache with the fetched catalog', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('gemini-3.8-flash-high'),
        createModel('gpt-4o'),
      ],
      fastModelIds: ['gemini-3.8-flash-high'],
    })

    saveModelsCache(agentDir, cached, Date.now())

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({
        models: [
          createCodexModel('gpt-4o'),
        ],
      }), { status: 200 }))

    try {
      const result = await resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', {
        forceRefresh: true,
        replaceCache: true,
      })

      expect(result.fromCache).toBe(false)
      expect(result.loaded.models.map(model => model.id)).toEqual(['gpt-4o'])
      expect(result.loaded.models[0]?.stale).toBe(false)
      expect(result.loaded.fastModelIds).not.toContain('gemini-3.8-flash-high')

      const diskCache = loadModelsCache(agentDir, 'http://127.0.0.1:8317')

      expect(diskCache?.models.map(model => model.id)).toEqual(['gpt-4o'])
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('replaceCache leaves the previous cache untouched when the refresh fails', async () => {
    const agentDir = tempAgentDir()

    const cached = createMappedModels({
      models: [
        createModel('cached-model'),
      ],
    })

    saveModelsCache(agentDir, cached, 1)

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'))

    try {
      await expect(
        resolveMappedModels(agentDir, 'http://127.0.0.1:8317', 'key', {
          forceRefresh: true,
          replaceCache: true,
        }),
      ).rejects.toThrow('network down')
      expect(loadModelsCache(agentDir, 'http://127.0.0.1:8317')?.models.map(model => model.id)).toEqual([
        'cached-model',
      ])
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  it('retains a model from an 8-day old cache when it first goes missing', () => {
    const eightDaysMs = 8 * 24 * 60 * 60 * 1000
    const eightDaysAgo = 1_000_000_000
    const now = eightDaysAgo + eightDaysMs

    const existingCache = {
      ...createMappedModels({
        models: [
          createModel('gemini-3.8-flash-high'),
          createModel('gpt-4o'),
        ],
      }),
      fetchedAt: eightDaysAgo,
    }

    // Google temporarily prunes gemini-3.8-flash-high
    const fresh = createMappedModels({
      models: [
        createModel('gpt-4o'),
      ],
    })

    const result = mergeModelsWithExistingCache(existingCache, fresh, now)

    expect(result.merged.models.map(m => m.id)).toEqual(['gpt-4o', 'gemini-3.8-flash-high'])
    const gemini = result.merged.models.find(m => m.id === 'gemini-3.8-flash-high')

    expect(gemini?.stale).toBe(true)
    expect(gemini?.staleSince).toBe(now)
    expect(result.retainedStaleModels).toHaveLength(1)
  })

  it('drops stale models that exceed the stale retention window', () => {
    const existingCache = {
      ...createMappedModels({
        models: [
          {
            ...createModel('expired-model'),
            stale: true,
            staleSince: 1000,
          },
        ],
      }),
      fetchedAt: 1000,
    }

    const fresh = createMappedModels({
      models: [
        createModel('fresh-model'),
      ],
    })

    const result = mergeModelsWithExistingCache(existingCache, fresh, 1000 + DEFAULT_MODEL_STALE_TTL_MS + 1)

    expect(result.merged.models.map(m => m.id)).toEqual(['fresh-model'])
    expect(result.droppedModelIds).toEqual(['expired-model'])
    expect(result.retainedStaleModels).toHaveLength(0)
  })

  it('restores a stale model to fresh when it reappears in the remote catalog', () => {
    const existingCache = {
      ...createMappedModels({
        models: [
          {
            ...createModel('recovering-model'),
            stale: true,
            lastSeenAt: 5000,
          },
        ],
      }),
      fetchedAt: 5000,
    }

    const fresh = createMappedModels({
      models: [
        createModel('recovering-model'),
      ],
    })

    const result = mergeModelsWithExistingCache(existingCache, fresh, 6000)

    expect(result.merged.models).toHaveLength(1)
    expect(result.merged.models[0]!.id).toBe('recovering-model')
    expect(result.merged.models[0]!.stale).toBe(false)
    expect(result.merged.models[0]!.lastSeenAt).toBe(6000)
    expect(result.retainedStaleModels).toHaveLength(0)
  })
})

describe('fast catalog mapping', () => {
  it('returns the model ids that advertise Fast', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [
            {
              slug: 'gpt-5.4',
              service_tiers: [
                { id: 'priority', name: 'Fast' },
              ],
            },
            {
              slug: 'gpt-5.5',
              service_tiers: [
                { id: 'flex' },
              ],
            },
            {
              slug: 'speed-tier-only',
              additional_speed_tiers: ['fast'],
            },
            { slug: 'custom-model', service_tiers: [] },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    )

    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-fast-test-'))

    try {
      const loaded = await loadMappedModels('http://127.0.0.1:8317', 'test-key', false, agentDir)

      expect(loaded.fastModelIds).toEqual(['gpt-5.4', 'gpt-5.5'])

      expect(loaded.models.map(entry => entry.id)).toEqual([
        'gpt-5.4',
        'gpt-5.5',
        'speed-tier-only',
        'custom-model',
      ])

      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:8317/v1/models?client_version=pi',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer test-key' }),
        }),
      )
    }
    finally {
      fetchMock.mockRestore()
      rmSync(agentDir, { recursive: true, force: true })
    }
  })
})

describe('fast pricing mapping', () => {
  it('uses models.dev standard and experimental Fast prices when loading CPA models', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).startsWith('https://models.dev/')) {
        return new Response(
          JSON.stringify({
            openai: {
              models: {
                'gpt-5.6-sol': {
                  cost: {
                    input: 5,
                    output: 30,
                    cache_read: 0.5,
                    cache_write: 6.25,
                  },
                  experimental: {
                    modes: {
                      fast: {
                        cost: {
                          input: 10,
                          output: 60,
                          cache_read: 1,
                          cache_write: 12.5,
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        )
      }
      return new Response(
        JSON.stringify({
          models: [
            {
              slug: 'gpt-5.6-sol',
              service_tiers: [
                { id: 'priority' },
              ],
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    })

    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-fast-test-'))

    try {
      const standard = await loadMappedModels('http://127.0.0.1:8317', 'test-key', false, agentDir)
      const fast = await loadMappedModels('http://127.0.0.1:8317', 'test-key', true, agentDir)

      expect(standard.models[0]?.cost).toEqual({
        input: 5,
        output: 30,
        cacheRead: 0.5,
        cacheWrite: 6.25,
      })

      expect(fast.models[0]?.cost).toEqual({
        input: 10,
        output: 60,
        cacheRead: 1,
        cacheWrite: 12.5,
      })
    }
    finally {
      fetchMock.mockRestore()
      rmSync(agentDir, { recursive: true, force: true })
    }
  })
})
