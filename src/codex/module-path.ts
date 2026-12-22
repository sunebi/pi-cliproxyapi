import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { getPackageDir } from '@earendil-works/pi-coding-agent'

const CODEX_MODULE_RELATIVE = join(
  'node_modules',
  '@earendil-works',
  'pi-ai',
  'dist',
  'api',
  'openai-codex-responses.js',
)

const CODEX_MODULE_FLAT_RELATIVE = join(
  'node_modules',
  '@earendil-works',
  'pi-ai',
  'dist',
  'openai-codex-responses.js',
)

const CODEX_DIST_SUBPATHS = [
  join('dist', 'api', 'openai-codex-responses.js'),
  join('dist', 'openai-codex-responses.js'),
] as const

interface ResolveOriginalCodexModulePathOptions {
  /** Override `import.meta.resolve`. Throw to simulate a bundled host with no package graph. */
  resolveSpecifier?: (specifier: string) => string
  /** Override `process.argv[1]`. Pass a non-Node host path to skip createRequire success. */
  nodeEntry?: string | undefined
  /** Override `HOME` / `USERPROFILE` for well-known filesystem fallbacks. */
  homeDirectory?: string | undefined
}

/**
 * Well-known filesystem locations for openai-codex-responses.js on bundled hosts.
 *
 * @param homeDirectory - User home used as the root for `.omp` and `.pi` plugin trees
 * @returns Candidate absolute paths in probe order
 */
export function wellKnownCodexModuleCandidates(homeDirectory: string): string[] {
  return [
    join(homeDirectory, '.omp', 'plugins', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      '.omp',
      'plugins',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(homeDirectory, '.pi', 'agent', 'npm', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      '.pi',
      'agent',
      'npm',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(homeDirectory, '.pi', 'runtime', CODEX_MODULE_RELATIVE),
    join(homeDirectory, '.pi', 'runtime', CODEX_MODULE_FLAT_RELATIVE),
    join(
      homeDirectory,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(
      homeDirectory,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_FLAT_RELATIVE,
    ),
    join(homeDirectory, '.bun', 'install', 'global', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      '.bun',
      'install',
      'global',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(homeDirectory, '.npm-global', CODEX_MODULE_RELATIVE),
    join(homeDirectory, '.npm-global', 'lib', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      '.npm-global',
      'lib',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(homeDirectory, 'Library', 'pnpm', 'global', '5', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      'Library',
      'pnpm',
      'global',
      '5',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join(homeDirectory, '.local', 'share', 'pnpm', 'global', '5', CODEX_MODULE_RELATIVE),
    join(
      homeDirectory,
      '.local',
      'share',
      'pnpm',
      'global',
      '5',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_MODULE_RELATIVE,
    ),
    join('/usr', 'local', 'lib', CODEX_MODULE_RELATIVE),
    join('/usr', 'local', 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_RELATIVE),
    join('/opt', 'homebrew', 'lib', CODEX_MODULE_RELATIVE),
    join('/opt', 'homebrew', 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_RELATIVE),
  ]
}

// Path-like string literals, such as "/foo/bar", "./cli.js" or "../dist/cli.js".
const PATH_LITERAL = /["'`]((\/|[A-Z]:[\\/]|\.{1,2}[\\/])[^"'`\r\n]+)["'`]/gi
const HOME_JOIN = /join\s*\(\s*(homedir\(\)|process\.env\.HOME|process\.env\.USERPROFILE)\s*,([^)]*)\)/g
const STRING_LITERAL = /["'`]([^"'`\r\n]+)["'`]/g
const SHELL_HOME_PATH = /["'`]?(?:~|\$HOME|\$\{HOME\})([\\/][^"'`\s]+)["'`]?/g

/** `<installDir>/releases/<current-version>` of a managed pi install, when it has a current version. */
function currentReleaseDir(installDir: string): string | undefined {
  const versionPath = join(installDir, 'current-version')

  if (!existsSync(versionPath))
    return undefined

  const version = readFileSync(versionPath, 'utf8').trim()

  return version
    ? join(installDir, 'releases', version)
    : undefined
}

/** pi-ai's module in the node_modules that `entry` resolves from, also nested under pi-coding-agent. */
function findInstalledCodexModule(entry: string): string | undefined {
  const nodeModulesDirs = createRequire(pathToFileURL(entry)).resolve.paths('@earendil-works/pi-ai') ?? []

  return nodeModulesDirs
    .flatMap(nodeModulesDir => CODEX_DIST_SUBPATHS.flatMap(distSubpath => [
      join(nodeModulesDir, '@earendil-works', 'pi-ai', distSubpath),
      join(nodeModulesDir, '@earendil-works', 'pi-coding-agent', 'node_modules', '@earendil-works', 'pi-ai', distSubpath),
    ]))
    .find(candidate => existsSync(candidate))
}

function homesFor(base: string, defaultHome: string): string[] {
  if (base === 'process.env.USERPROFILE')
    return [process.env.USERPROFILE || defaultHome]

  if (base === 'process.env.HOME')
    return [process.env.HOME || defaultHome]

  return [
    ...new Set([
      homedir(),
      defaultHome,
    ].filter(Boolean)),
  ]
}

/** Entry points a small wrapper script refers to: path literals, `join(homedir(), ...)` calls and `~/...` paths. */
function referencedEntries(script: string): string[] {
  if (statSync(script).size >= 8192)
    return []

  const content = readFileSync(script, 'utf8')
  const defaultHome = process.env.HOME || process.env.USERPROFILE || homedir()

  const literals = [
    ...content.matchAll(PATH_LITERAL),
  ]
    .flatMap(match => match[1]?.trim() || [])
    .map(ref => resolve(dirname(script), ref))

  const homeJoins = [
    ...content.matchAll(HOME_JOIN),
  ].flatMap(([, base = '', args = '']) => {
    const segments = [
      ...args.matchAll(STRING_LITERAL),
    ].flatMap(match => match[1]?.trim() || [])

    return segments.length > 0
      ? homesFor(base, defaultHome).map(home => join(home, ...segments))
      : []
  })

  const shellHomes = [
    ...content.matchAll(SHELL_HOME_PATH),
  ]
    .flatMap(match => match[1]?.trim() || [])
    .map(ref => join(defaultHome, ref.replace(/^[\\/]+/, '')))

  return [
    ...literals,
    ...homeJoins,
    ...shellHomes,
  ]
}

export function resolveCodexModuleFromNodeEntry(entryPath: string): string | undefined {
  const visited = new Set<string>()
  const queue = [entryPath]

  while (queue.length > 0) {
    const current = queue.shift()

    if (!current || visited.has(current))
      continue

    visited.add(current)

    try {
      if (!existsSync(current))
        continue

      const real = realpathSync(current)
      const found = findInstalledCodexModule(real)

      if (found)
        return found

      // Managed pi launcher: <agentDir>/bin/pi runs <agentDir>/install/releases/<version>.
      const release = currentReleaseDir(join(dirname(dirname(real)), 'install'))

      if (release)
        queue.push(join(release, 'package.json'))

      // A small text script (wrapper, trampoline) may name the real entry.
      queue.push(...referencedEntries(real))
    }
    catch {
      // Ignore invalid or unavailable runtime entrypoints.
    }
  }

  return undefined
}

function resolveManagedInstallCandidates(homeDirectory: string): string[] {
  try {
    const releaseDir = currentReleaseDir(join(homeDirectory, '.pi', 'agent', 'install'))

    if (!releaseDir)
      return []

    return [
      join(releaseDir, CODEX_MODULE_RELATIVE),
      join(releaseDir, CODEX_MODULE_FLAT_RELATIVE),
      join(releaseDir, 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_RELATIVE),
      join(releaseDir, 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_FLAT_RELATIVE),
    ]
  }
  catch {
    // Ignore unreadable managed install state.
    return []
  }
}

function expandCodexCandidateVariants(candidate: string): string[] {
  const apiSuffix = join('dist', 'api', 'openai-codex-responses.js')

  if (candidate.endsWith(apiSuffix)) {
    const flatCandidate = `${candidate.slice(0, -apiSuffix.length)}${join('dist', 'openai-codex-responses.js')}`
    return [candidate, flatCandidate]
  }

  return [candidate]
}

/** The result of `run`, or `undefined` when it throws. */
function attempt<T>(run: () => T): T | undefined {
  try {
    return run()
  }
  catch {
    return undefined
  }
}

/** The pi-coding-agent package the extension runs in, when the host exposes it. */
function packageEntry(): string | undefined {
  const packageDir = attempt(() => getPackageDir())

  return packageDir
    ? join(packageDir, 'package.json')
    : undefined
}

function wellKnownPiEntries(homeDirectory: string): string[] {
  return [
    join(homeDirectory, '.pi', 'bin', 'pi'),
    join(homeDirectory, '.pi', 'agent', 'bin', 'pi'),
    join(homeDirectory, '.pi', 'runtime', 'bin', 'pi'),
    join(homeDirectory, '.pi', 'runtime', 'node_modules', '.bin', 'pi'),
    join(homeDirectory, '.bun', 'bin', 'pi'),
    join(homeDirectory, '.local', 'bin', 'pi'),
    join(homeDirectory, '.npm-global', 'bin', 'pi'),
    '/usr/local/bin/pi',
    '/opt/homebrew/bin/pi',
  ]
}

/**
 * Entry points of the running pi host, most specific first.
 *
 * pi's bundled Node CLI exposes pi-ai to extensions as a virtual module. Resolving the physical nested
 * dependency from the CLI entry first lets the extension share the host's module instances, such as
 * session resources. Oh My Pi Mach-O hosts have no Node entry at argv[1], so they are skipped.
 */
function* hostEntries(
  options: ResolveOriginalCodexModulePathOptions,
  nodeEntry: string | undefined,
  homeDirectory: string | undefined,
): Generator<string> {
  if (nodeEntry)
    yield nodeEntry

  // Without an explicit entry (e.g. inside subagent runners), also check the active
  // pi-coding-agent package root and the well-known CLI binaries.
  if ('nodeEntry' in options)
    return

  if (!('resolveSpecifier' in options)) {
    const entry = packageEntry()

    if (entry)
      yield entry
  }

  if (!homeDirectory)
    return

  for (const entry of wellKnownPiEntries(homeDirectory)) {
    if (entry !== nodeEntry && existsSync(entry))
      yield entry
  }
}

/**
 * Files next to the pi-ai entry the extension resolves. Pi >=1.5 maps @earendil-works/pi-ai to
 * pi-coding-agent's extension view rather than pi-ai/dist, so the physical module comes from that host entry.
 */
function piAiCandidates(resolveSpecifier: (specifier: string) => string): string[] {
  const main = attempt(() => fileURLToPath(resolveSpecifier('@earendil-works/pi-ai')))

  if (!main)
    return []

  const distDir = dirname(main)

  const direct = [
    join(distDir, 'api/openai-codex-responses.js'),
    join(distDir, 'openai-codex-responses.js'),
  ]

  if (direct.some(candidate => existsSync(candidate)))
    return direct

  const hostModule = resolveCodexModuleFromNodeEntry(main)

  return hostModule
    ? [...direct, hostModule]
    : direct
}

/** Where the module may be: the pi-ai the extension resolves, the host it came from, then managed and well-known installs. */
function codexModuleCandidates(
  resolveSpecifier: (specifier: string) => string,
  homeDirectory: string | undefined,
): string[] {
  const candidates: string[] = []
  const subpath = attempt(() => fileURLToPath(resolveSpecifier('@earendil-works/pi-ai/api/openai-codex-responses')))

  if (subpath)
    candidates.push(subpath)

  candidates.push(...piAiCandidates(resolveSpecifier))

  if (!candidates.some(candidate => existsSync(candidate))) {
    const hostModule = attempt(() =>
      resolveCodexModuleFromNodeEntry(fileURLToPath(resolveSpecifier('@earendil-works/pi-coding-agent'))))

    if (hostModule)
      candidates.push(hostModule)
  }

  if (homeDirectory)
    candidates.push(...resolveManagedInstallCandidates(homeDirectory), ...wellKnownCodexModuleCandidates(homeDirectory))

  return candidates
}

/**
 * Locate the physical openai-codex-responses.js used as the patch source.
 *
 * Probe order: host nodeEntry, import.meta.resolve, then HOME/well-known paths.
 *
 * @param options - Optional resolve/argv/home overrides for tests and bundled hosts
 * @returns Existing module path and its directory
 * @throws If no candidate exists on disk
 */
export function resolveOriginalCodexModulePath(options: ResolveOriginalCodexModulePathOptions = {}): {
  path: string
  dir: string
} {
  // Under pi's extension loader, `@earendil-works/pi-ai` may resolve to dist/compat.js
  // and package subpath resolve for `/api/*` can fail. Prefer locating the physical
  // dist file next to the resolved package entry.
  const resolveSpecifier = options.resolveSpecifier ?? ((specifier: string) => import.meta.resolve(specifier))

  const nodeEntry = 'nodeEntry' in options
    ? options.nodeEntry
    : process.argv[1]

  const homeDirectory = 'homeDirectory' in options
    ? options.homeDirectory
    : process.env.HOME || process.env.USERPROFILE

  for (const entry of hostEntries(options, nodeEntry, homeDirectory)) {
    const hostModule = resolveCodexModuleFromNodeEntry(entry)

    if (hostModule && existsSync(hostModule)) {
      return {
        path: hostModule,
        dir: dirname(hostModule),
      }
    }
  }

  const candidates = codexModuleCandidates(resolveSpecifier, homeDirectory)

  const path = candidates
    .flatMap(candidate => expandCodexCandidateVariants(candidate))
    .find(candidate => existsSync(candidate))

  if (!path)
    throw new Error(`Cannot resolve openai-codex-responses.js (tried: ${candidates.join(', ') || 'none'})`)

  return {
    path,
    dir: dirname(path),
  }
}
