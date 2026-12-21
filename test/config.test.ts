import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  AUTH_FILE_NAME,
  CONFIG_FILE_NAME,
  decodeRefreshMeta,
  DEFAULT_BASE_URL,
  DEFAULT_PROVIDER_ID,
  DEFAULT_PROVIDER_NAME,
  encodeRefreshMeta,
  isModelReferencedAsDefault,
  loadAuthConnection,
  loadConfigFile,
  loadConfiguredDefaultSettings,
  parseBooleanSetting,
  resolveEndpoints,
  resolveFastDefault,
  resolveIdentity,
  saveConfigFile,
} from '../extensions/config.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function tempAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-test-'))

  tempDirs.push(dir)

  return dir
}

describe('resolveEndpoints', () => {
  it('normalizes host:port input', () => {
    const result = resolveEndpoints('http://127.0.0.1:8317')
    expect(result).toEqual({
      inferenceBaseUrl: 'http://127.0.0.1:8317/backend-api/',
      modelsUrl: 'http://127.0.0.1:8317/v1/models?client_version=pi',
      rootOrigin: 'http://127.0.0.1:8317',
    })
  })

  it('keeps /backend-api for inference', () => {
    const result = resolveEndpoints('http://127.0.0.1:8317/backend-api')

    expect(result.inferenceBaseUrl).toBe('http://127.0.0.1:8317/backend-api/')
    expect(result.modelsUrl).toBe('http://127.0.0.1:8317/v1/models?client_version=pi')
  })

  it('rewrites /v1 to /backend-api for inference', () => {
    const result = resolveEndpoints('http://127.0.0.1:8317/v1')

    expect(result.inferenceBaseUrl).toBe('http://127.0.0.1:8317/backend-api/')
    expect(result.modelsUrl).toBe('http://127.0.0.1:8317/v1/models?client_version=pi')
  })

  it('adds http scheme when missing', () => {
    const result = resolveEndpoints('127.0.0.1:8317')

    expect(result.inferenceBaseUrl).toBe('http://127.0.0.1:8317/backend-api/')
    expect(result.modelsUrl).toBe('http://127.0.0.1:8317/v1/models?client_version=pi')
  })

  it('throws on empty baseUrl', () => {
    expect(() => resolveEndpoints('   ')).toThrow(/baseUrl is empty/)
  })
})

describe('refresh meta codec', () => {
  it('round-trips baseUrl metadata', () => {
    const encoded = encodeRefreshMeta('http://127.0.0.1:8317')
    expect(decodeRefreshMeta(encoded)).toEqual({ baseUrl: 'http://127.0.0.1:8317' })
  })

  it('returns null for invalid or empty refresh tokens', () => {
    expect(decodeRefreshMeta(undefined)).toBeNull()
    expect(decodeRefreshMeta('')).toBeNull()
    expect(decodeRefreshMeta('not-json')).toBeNull()
    expect(decodeRefreshMeta(JSON.stringify({ foo: 1 }))).toBeNull()
  })
})

describe('config and auth file helpers', () => {
  it('loads empty config when file is missing', () => {
    const agentDir = tempAgentDir()
    expect(loadConfigFile(agentDir)).toEqual({})
  })

  it('saves and merges config file', () => {
    const agentDir = tempAgentDir()

    saveConfigFile(agentDir, { baseUrl: 'http://a', apiKey: 'k1', fast: true })
    saveConfigFile(agentDir, { apiKey: 'k2', providerName: 'CPA' })

    const loaded = loadConfigFile(agentDir)

    expect(loaded).toEqual({
      baseUrl: 'http://a',
      apiKey: 'k2',
      providerName: 'CPA',
      fast: true,
    })

    const raw = readFileSync(join(agentDir, CONFIG_FILE_NAME), 'utf8')

    expect(raw.endsWith('\n')).toBe(true)
  })

  it('does not overwrite malformed or structurally invalid config files', () => {
    const agentDir = tempAgentDir()
    const configPath = join(agentDir, CONFIG_FILE_NAME)

    for (const invalid of [
      '{not-json\n',
      'null\n',
      '[]\n',
      '"invalid"\n',
    ]) {
      writeFileSync(configPath, invalid, 'utf8')
      expect(() => saveConfigFile(agentDir, { fast: true })).toThrow()
      expect(readFileSync(configPath, 'utf8')).toBe(invalid)
    }
  })

  it('loads oauth auth connection metadata', () => {
    const agentDir = tempAgentDir()

    writeFileSync(
      join(agentDir, AUTH_FILE_NAME),
      JSON.stringify({
        cliproxyapi: {
          type: 'oauth',
          access: 'sk-test',
          refresh: encodeRefreshMeta('http://127.0.0.1:8317'),
        },
      }),
      'utf8',
    )

    expect(loadAuthConnection(agentDir, 'cliproxyapi')).toEqual({
      apiKey: 'sk-test',
      baseUrl: 'http://127.0.0.1:8317',
    })
  })

  it('loads api_key auth connection', () => {
    const agentDir = tempAgentDir()

    writeFileSync(
      join(agentDir, AUTH_FILE_NAME),
      JSON.stringify({
        cliproxyapi: {
          type: 'api_key',
          key: 'plain-key',
        },
      }),
      'utf8',
    )

    expect(loadAuthConnection(agentDir, 'cliproxyapi')).toEqual({
      apiKey: 'plain-key',
    })
  })

  it('parses Fast boolean settings', () => {
    for (const value of ['true', '1', 'yes', 'ON']) {
      expect(parseBooleanSetting(value)).toBe(true)
    }

    for (const value of ['false', '0', 'no', 'OFF']) {
      expect(parseBooleanSetting(value)).toBe(false)
    }

    expect(parseBooleanSetting('sometimes')).toBeUndefined()
  })

  it('resolves Fast default from config with env precedence', () => {
    const agentDir = tempAgentDir()

    saveConfigFile(agentDir, { fast: true })
    const previous = process.env.CLIPROXYAPI_FAST

    try {
      delete process.env.CLIPROXYAPI_FAST
      expect(resolveFastDefault(agentDir)).toBe(true)
      saveConfigFile(agentDir, { fast: 'ultrafast' })
      expect(resolveFastDefault(agentDir)).toBe('ultrafast')
      process.env.CLIPROXYAPI_FAST = 'on'
      expect(resolveFastDefault(agentDir)).toBe(true)
      process.env.CLIPROXYAPI_FAST = 'off'
      expect(resolveFastDefault(agentDir)).toBe(false)
      process.env.CLIPROXYAPI_FAST = 'ultrafast'
      expect(() => resolveFastDefault(agentDir)).toThrow(/CLIPROXYAPI_FAST/)
    }
    finally {
      if (previous === undefined) {
        delete process.env.CLIPROXYAPI_FAST
      }
      else {
        process.env.CLIPROXYAPI_FAST = previous
      }
    }
  })

  it('resolves identity defaults', () => {
    const agentDir = tempAgentDir()
    const identity = resolveIdentity(agentDir)

    expect(identity).toEqual({
      providerId: DEFAULT_PROVIDER_ID,
      providerName: DEFAULT_PROVIDER_NAME,
    })

    expect(DEFAULT_BASE_URL).toBe('http://127.0.0.1:8317')
  })

  it('loads configured default settings from settings.json', () => {
    const agentDir = tempAgentDir()

    expect(loadConfiguredDefaultSettings(agentDir)).toEqual({})

    writeFileSync(
      join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'google', defaultModel: 'gemini-3.8-flash-high' }),
      'utf8',
    )

    expect(loadConfiguredDefaultSettings(agentDir)).toEqual({
      defaultProvider: 'google',
      defaultModel: 'gemini-3.8-flash-high',
    })
  })

  it('checks if a model is referenced as default', () => {
    expect(isModelReferencedAsDefault(undefined, 'model-a', 'cliproxyapi')).toBe(false)

    expect(
      isModelReferencedAsDefault(
        { defaultModel: 'model-a', defaultProvider: 'cliproxyapi' },
        'model-a',
        'cliproxyapi',
      ),
    ).toBe(true)

    expect(
      isModelReferencedAsDefault({ defaultModel: 'model-a', defaultProvider: 'google' }, 'model-a', 'cliproxyapi'),
    ).toBe(false)

    expect(isModelReferencedAsDefault({ defaultModel: 'cliproxyapi/model-a' }, 'model-a', 'cliproxyapi')).toBe(true)
    expect(isModelReferencedAsDefault({ defaultModel: 'cliproxyapi:model-a' }, 'model-a', 'cliproxyapi')).toBe(true)
    expect(isModelReferencedAsDefault({ defaultModel: 'other/model-a' }, 'model-a', 'cliproxyapi')).toBe(false)
  })
})
