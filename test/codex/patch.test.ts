import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { resolveOriginalCodexModulePath } from '../../extensions/codex/module-path.ts'
import { computePatchedModuleCachePath, writePatchedModuleCache } from '../../extensions/codex/patch.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))

  tempDirs.push(dir)

  return dir
}

function writeFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents, 'utf8')
}

const CODEX_RELATIVE = join('node_modules', '@earendil-works', 'pi-ai', 'dist', 'api', 'openai-codex-responses.js')

function failingResolveSpecifier(): string {
  throw Object.assign(new Error('Cannot find package \'@earendil-works/pi-ai\''), { code: 'ERR_MODULE_NOT_FOUND' })
}

function writeMachOLikeHost(root: string): string {
  const entryPath = join(root, 'omp-darwin-arm64')

  writeFile(entryPath, '\x00Mach-O')

  return entryPath
}

function writePartialJsonPackage(nodeModulesDir: string): string {
  const packageDir = join(nodeModulesDir, 'partial-json')

  writeFile(
    join(packageDir, 'package.json'),
    JSON.stringify({
      name: 'partial-json',
      type: 'module',
      exports: './index.js',
    }),
  )

  writeFile(join(packageDir, 'index.js'), `export function parse(text) {\n\treturn { ok: true, text };\n}\n`)

  return join(packageDir, 'index.js')
}

function writeOmpPluginsCodexTree(home: string): { codexPath: string, jsonParsePath: string, partialJsonPath: string } {
  const pluginsNodeModules = join(home, '.omp', 'plugins', 'node_modules')
  const codexPath = join(home, '.omp', 'plugins', CODEX_RELATIVE)
  const jsonParsePath = join(dirname(dirname(codexPath)), 'utils', 'json-parse.js')

  writeFile(
    codexPath,
    `import { parsePartial } from "../utils/json-parse.js";\nexport function streamSimple() {\n\treturn parsePartial('{"ok":');\n}\nexport function stream() {\n\treturn streamSimple();\n}\n`,
  )

  writeFile(
    jsonParsePath,
    `import { parse } from "partial-json";\nexport function parsePartial(text) {\n\treturn parse(text);\n}\n`,
  )

  const partialJsonPath = writePartialJsonPackage(pluginsNodeModules)

  return { codexPath, jsonParsePath, partialJsonPath }
}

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
