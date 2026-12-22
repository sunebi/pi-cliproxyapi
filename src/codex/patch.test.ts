import type { Api, Model } from '@earendil-works/pi-ai'

import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  CODEX_RELATIVE,
  failingResolveSpecifier,
  removeTempDirs,
  tempDir,
  writeFile,
  writeMachOLikeHost,
  writeOmpPluginsCodexTree,
} from './fixtures.ts'
import { loadCliproxyCodexStreams } from './load.ts'
import { resolveOriginalCodexModulePath } from './module-path.ts'
import { computePatchedModuleCachePath, patchCodexSource, writePatchedModuleCache } from './patch.ts'

afterEach(removeTempDirs)

describe('writePatchedModuleCache', () => {
  it('rewrites a bare partial-json import so a tmpdir cache can load it', async () => {
    const home = tempDir('pi-cpa-bare-home-')
    const cacheDir = tempDir('pi-cpa-bare-cache-')
    const { codexPath, partialJsonPath } = writeOmpPluginsCodexTree(home)
    const cachePath = join(cacheDir, 'patched-bare.mjs')

    writePatchedModuleCache(
      cachePath,
      `import { parse } from "partial-json";\nexport const parsed = parse("x");\n`,
      codexPath,
    )

    const rewritten = readFileSync(cachePath, 'utf8')

    expect(rewritten).toContain(pathToFileURL(partialJsonPath).href)
    expect(rewritten).not.toContain('from "partial-json"')

    const loaded = (await import(pathToFileURL(cachePath).href)) as { parsed: { ok: boolean, text: string } }

    expect(loaded.parsed).toEqual({ ok: true, text: 'x' })
  })

  it('resolves partial-json after locating openai-codex-responses via HOME/.omp and writing the cache outside that tree', async () => {
    const home = tempDir('pi-cpa-graph-home-')
    const hostDir = tempDir('pi-cpa-graph-host-')
    const cacheDir = tempDir('pi-cpa-graph-cache-')
    const { codexPath, jsonParsePath } = writeOmpPluginsCodexTree(home)

    const resolved = resolveOriginalCodexModulePath({
      resolveSpecifier: failingResolveSpecifier,
      nodeEntry: writeMachOLikeHost(hostDir),
      homeDirectory: home,
    })

    expect(resolved.path).toBe(codexPath)

    const cachePath = join(cacheDir, 'openai-codex-responses-cpa-test.mjs')

    writePatchedModuleCache(cachePath, readFileSync(resolved.path, 'utf8'), resolved.path)

    const entrySource = readFileSync(cachePath, 'utf8')

    expect(entrySource).not.toContain('from "../utils/json-parse.js"')
    expect(entrySource).toContain(pathToFileURL(jsonParsePath).href)

    const loaded = (await import(pathToFileURL(cachePath).href)) as {
      streamSimple: () => { ok: boolean, text: string }
    }

    expect(loaded.streamSimple()).toEqual({ ok: true, text: '{"ok":' })
  })

  it('preserves shared module identity so session-resources cleanup reaches patched streams', async () => {
    const home = tempDir('pi-cpa-shared-home-')
    const cacheDir = tempDir('pi-cpa-shared-cache-')
    const codexPath = join(home, '.omp', 'plugins', CODEX_RELATIVE)
    const sessionResourcesPath = join(dirname(dirname(codexPath)), 'session-resources.js')

    writeFile(
      sessionResourcesPath,
      `export const cleanups = new Set();
export function registerCleanup(fn) { cleanups.add(fn); }
export function runCleanups() { for (const fn of cleanups) fn(); }
`,
    )

    writeFile(
      codexPath,
      `import { registerCleanup } from "../session-resources.js";
export function registerHook(fn) { registerCleanup(fn); }
`,
    )

    const cachePath = join(cacheDir, 'openai-codex-responses-cpa-test.mjs')

    writePatchedModuleCache(cachePath, readFileSync(codexPath, 'utf8'), codexPath)

    // Host imports original module directly
    const hostModule = (await import(pathToFileURL(sessionResourcesPath).href)) as {
      cleanups: Set<() => void>
      runCleanups: () => void
    }

    // Patched cache module registers into session resources
    const patchedModule = (await import(pathToFileURL(cachePath).href)) as {
      registerHook: (fn: () => void) => void
    }

    let cleanedUp = false

    patchedModule.registerHook(() => {
      cleanedUp = true
    })

    expect(hostModule.cleanups.size).toBe(1)
    hostModule.runCleanups()
    expect(cleanedUp).toBe(true)
  })

  it('isolates cache keys across different installation paths using production hashing', async () => {
    const homeA = tempDir('pi-cpa-inst-a-')
    const homeB = tempDir('pi-cpa-inst-b-')
    const { codexPath: codexPathA } = writeOmpPluginsCodexTree(homeA)
    const { codexPath: codexPathB } = writeOmpPluginsCodexTree(homeB)

    // Same content, different locations
    expect(readFileSync(codexPathA, 'utf8')).toBe(readFileSync(codexPathB, 'utf8'))

    const cacheDir = tempDir('pi-cpa-dual-cache-')
    const source = readFileSync(codexPathA, 'utf8')

    const outPathA = computePatchedModuleCachePath(codexPathA, source, cacheDir)
    const outPathB = computePatchedModuleCachePath(codexPathB, source, cacheDir)

    // Cache paths must be different because originalPath is hashed
    expect(outPathA).not.toBe(outPathB)

    writePatchedModuleCache(outPathA, source, codexPathA)
    writePatchedModuleCache(outPathB, source, codexPathB)

    const sourceA = readFileSync(outPathA, 'utf8')
    const sourceB = readFileSync(outPathB, 'utf8')

    expect(sourceA).not.toBe(sourceB)
    expect(sourceA).toContain(pathToFileURL(homeA).href)
    expect(sourceB).toContain(pathToFileURL(homeB).href)

    // Removing install A does not affect install B
    rmSync(homeA, { recursive: true, force: true })

    const loadedB = (await import(pathToFileURL(outPathB).href)) as {
      streamSimple: () => { ok: boolean, text: string }
    }

    expect(loadedB.streamSimple()).toEqual({ ok: true, text: '{"ok":' })
  })
})

describe('codex WebSocket transport patch', () => {
  it('falls back to SSE after exhausting WebSocket retries before stream start (Issue #33)', () => {
    const source = readFileSync(
      new URL('../../node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js', import.meta.url),
      'utf8',
    )

    const patched = patchCodexSource(source, ['cliproxyapi'])

    // WebSocket retries are still attempted before message stream start
    expect(patched).toContain('let websocketRetries = 0;')
    expect(patched).toContain('const maxWebSocketRetries = Number.isFinite(options?.maxRetries)')
    expect(patched).toContain('? Math.min(Math.max(0, Math.floor(options.maxRetries)), 5)')
    expect(patched).toContain(': 3;')

    // When retries are exhausted before start, it must fall back to SSE instead of throwing
    expect(patched).toContain('fallbackTransport: websocketStarted ? undefined : "sse"')
    expect(patched).toContain('websocketSseFallbackSessions.add(sessionId);')
    expect(patched).toMatch(/recordWebSocketSseFallback\([^)]*\);\s*break;/)
    expect(patched).not.toContain('const websocketDisabledForSession = false;')
    expect(patched).toContain('isWebSocketSseFallbackActive(')
    expect(patched).toContain('(process.env.CLIPROXYAPI_TRANSPORT || options?.transport || "auto")')
    expect(patched).toContain('export function closeOpenAICodexWebSocketSessions(sessionId)')
  })

  it('extends WebSocket idle TTL to 30 minutes to preserve implicit cache (Issue #33)', () => {
    const source = readFileSync(
      new URL('../../node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js', import.meta.url),
      'utf8',
    )

    const patched = patchCodexSource(source, ['cliproxyapi'])

    expect(patched).not.toContain('const SESSION_WEBSOCKET_CACHE_TTL_MS = 5 * 60 * 1000;')
    expect(patched).toMatch(/SESSION_WEBSOCKET_CACHE_TTL_MS\s*=.*30\s*\*\s*60\s*\*\s*1000/)
  })

  it('falls back to SSE fetch when WebSocket connect fails before start (Issue #33)', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    let fetchCalls = 0

    const customFetch = async () => {
      fetchCalls++
      return new Response('', { status: 500, statusText: 'Server Error' })
    }

    const testModel = {
      id: 'gpt-5.4',
      provider: 'cliproxyapi',
      baseUrl: 'http://127.0.0.1:19999',
      input: ['text'],
    } as unknown as Model<Api>

    const stream1 = streams.streamSimple(
      testModel,
      {
        messages: [
          {
            role: 'user',
            content: 'hi',
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey: 'test-api-key',
        sessionId: 'test-ws-fallback-sess',
        websocketConnectTimeoutMs: 50,
        fetch: customFetch as unknown as typeof fetch,
        maxRetries: 0,
      },
    )

    await stream1.result()
    expect(fetchCalls).toBe(1)

    // Subsequent request in same session uses sticky SSE and calls fetch directly
    const stream2 = streams.streamSimple(
      testModel,
      {
        messages: [
          {
            role: 'user',
            content: 'turn 2',
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey: 'test-api-key',
        sessionId: 'test-ws-fallback-sess',
        fetch: customFetch as unknown as typeof fetch,
        maxRetries: 0,
      },
    )

    await stream2.result()
    expect(fetchCalls).toBe(2)
  })

  it('exports closeOpenAICodexWebSocketSessions from the patched module instance', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])

    expect(typeof (streams as any).closeOpenAICodexWebSocketSessions).toBe('function')
    expect(() => (streams as any).closeOpenAICodexWebSocketSessions('missing-session')).not.toThrow()
  })
})
