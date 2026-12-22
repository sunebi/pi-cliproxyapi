import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const tempDirs: string[] = []

export function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))

  tempDirs.push(dir)

  return dir
}

export function writeFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents, 'utf8')
}

export const CODEX_RELATIVE = join('node_modules', '@earendil-works', 'pi-ai', 'dist', 'api', 'openai-codex-responses.js')

export const CODEX_FLAT_RELATIVE = join('node_modules', '@earendil-works', 'pi-ai', 'dist', 'openai-codex-responses.js')

export function failingResolveSpecifier(): string {
  throw Object.assign(new Error('Cannot find package \'@earendil-works/pi-ai\''), { code: 'ERR_MODULE_NOT_FOUND' })
}

export function writeMachOLikeHost(root: string): string {
  const entryPath = join(root, 'omp-darwin-arm64')

  writeFile(entryPath, '\x00Mach-O')

  return entryPath
}

export function writePartialJsonPackage(nodeModulesDir: string): string {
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

export function writeOmpPluginsCodexTree(home: string): { codexPath: string, jsonParsePath: string, partialJsonPath: string } {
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

export function removeTempDirs(): void {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
}
