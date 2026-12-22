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
      const require = createRequire(pathToFileURL(real))

      for (const nodeModulesDir of require.resolve.paths('@earendil-works/pi-ai') ?? []) {
        for (const distSubpath of CODEX_DIST_SUBPATHS) {
          const directCandidate = join(nodeModulesDir, '@earendil-works', 'pi-ai', distSubpath)

          if (existsSync(directCandidate)) {
            return directCandidate
          }

          const nestedCandidate = join(
            nodeModulesDir,
            '@earendil-works',
            'pi-coding-agent',
            'node_modules',
            '@earendil-works',
            'pi-ai',
            distSubpath,
          )

          if (existsSync(nestedCandidate)) {
            return nestedCandidate
          }
        }
      }

      // Managed Pi launcher (<agentDir>/bin/pi -> <agentDir>/install/releases/<version>)
      const managedInstallDir = join(dirname(dirname(real)), 'install')
      const managedCurrentVersionPath = join(managedInstallDir, 'current-version')

      if (existsSync(managedCurrentVersionPath)) {
        const currentVersion = readFileSync(managedCurrentVersionPath, 'utf8').trim()
        if (currentVersion) {
          queue.push(join(managedInstallDir, 'releases', currentVersion, 'package.json'))
        }
      }

      // If current is a small text script (wrapper / trampoline), inspect it for referenced entry paths or imports
      if (statSync(real).size < 8192) {
        const content = readFileSync(real, 'utf8')
        // Look for path-like string literals (e.g. "/foo/bar", "./cli.js", "../dist/cli.js")
        const pathMatches = content.matchAll(/["'`]((\/|[A-Z]:[\\/]|\.{1,2}[\\/])[^"'`\r\n]+)["'`]/gi)

        for (const match of pathMatches) {
          const ref = match[1]?.trim()
          if (ref) {
            queue.push(resolve(dirname(real), ref))
          }
        }

        const defaultHome = process.env.HOME || process.env.USERPROFILE || homedir()

        for (const homeJoinMatch of content.matchAll(
          /join\s*\(\s*(homedir\(\)|process\.env\.HOME|process\.env\.USERPROFILE)\s*,([^)]*)\)/g,
        )) {
          const baseExpr = homeJoinMatch[1] ?? ''

          const baseHomes
            = baseExpr === 'process.env.USERPROFILE'
              ? [process.env.USERPROFILE || defaultHome]
              : baseExpr === 'process.env.HOME'
                ? [process.env.HOME || defaultHome]
                : Array.from(new Set([
                    homedir(),
                    defaultHome,
                  ].filter(Boolean)))

          const argsText = homeJoinMatch[2] ?? ''

          const segments = [
            ...argsText.matchAll(/["'`]([^"'`\r\n]+)["'`]/g),
          ]
            .flatMap(match => match[1]?.trim() || [])

          if (segments.length > 0) {
            for (const baseHome of baseHomes) {
              queue.push(join(baseHome, ...segments))
            }
          }
        }

        for (const shellHomeMatch of content.matchAll(/["'`]?(?:~|\$HOME|\$\{HOME\})([\\/][^"'`\s]+)["'`]?/g)) {
          const rel = shellHomeMatch[1]?.trim()
          if (rel) {
            queue.push(join(defaultHome, rel.replace(/^[\\/]+/, '')))
          }
        }
      }
    }
    catch {
      // Ignore invalid or unavailable runtime entrypoints.
    }
  }

  return undefined
}

function resolveManagedInstallCandidates(homeDirectory: string): string[] {
  const installDirs = [
    join(homeDirectory, '.pi', 'agent', 'install'),
  ]

  const candidates: string[] = []

  for (const installDir of installDirs) {
    try {
      const currentVersionPath = join(installDir, 'current-version')

      if (!existsSync(currentVersionPath))
        continue

      const currentVersion = readFileSync(currentVersionPath, 'utf8').trim()

      if (!currentVersion)
        continue

      const releaseDir = join(installDir, 'releases', currentVersion)

      candidates.push(
        join(releaseDir, CODEX_MODULE_RELATIVE),
        join(releaseDir, CODEX_MODULE_FLAT_RELATIVE),
        join(releaseDir, 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_RELATIVE),
        join(releaseDir, 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_MODULE_FLAT_RELATIVE),
      )
    }
    catch {
      // Ignore unreadable managed install state.
    }
  }

  return candidates
}

function expandCodexCandidateVariants(candidate: string): string[] {
  const apiSuffix = join('dist', 'api', 'openai-codex-responses.js')

  if (candidate.endsWith(apiSuffix)) {
    const flatCandidate = `${candidate.slice(0, -apiSuffix.length)}${join('dist', 'openai-codex-responses.js')}`
    return [candidate, flatCandidate]
  }

  return [candidate]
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

  const homeDirectory
    = 'homeDirectory' in options
      ? options.homeDirectory
      : process.env.HOME || process.env.USERPROFILE

  const candidates: string[] = []

  // pi's bundled Node CLI exposes pi-ai to extensions as a virtual module. Resolve the
  // physical nested dependency from the CLI entry first so the extension shares the host's
  // module instances, such as session resources. Oh My Pi Mach-O hosts have no Node entry
  // at argv[1], so skip them.
  if (nodeEntry) {
    const bundledHostModule = resolveCodexModuleFromNodeEntry(nodeEntry)
    if (bundledHostModule && existsSync(bundledHostModule)) {
      return {
        path: bundledHostModule,
        dir: dirname(bundledHostModule),
      }
    }
  }

  // Also check the active pi-coding-agent package root and well-known CLI binaries
  // if nodeEntry wasn't explicitly provided in options (e.g. inside subagent runners).
  if (!('nodeEntry' in options) && !('resolveSpecifier' in options)) {
    try {
      if (typeof getPackageDir === 'function') {
        const packageDir = getPackageDir()
        if (packageDir) {
          const bundledHostModule = resolveCodexModuleFromNodeEntry(join(packageDir, 'package.json'))
          if (bundledHostModule && existsSync(bundledHostModule)) {
            return {
              path: bundledHostModule,
              dir: dirname(bundledHostModule),
            }
          }
        }
      }
    }
    catch {
      // Ignore when host does not expose a resolvable package directory.
    }
  }

  if (!('nodeEntry' in options) && homeDirectory) {
    const wellKnownEntries = [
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
    for (const entry of wellKnownEntries) {
      if (entry !== nodeEntry && existsSync(entry)) {
        const bundledHostModule = resolveCodexModuleFromNodeEntry(entry)
        if (bundledHostModule && existsSync(bundledHostModule)) {
          return {
            path: bundledHostModule,
            dir: dirname(bundledHostModule),
          }
        }
      }
    }
  }

  try {
    const subpath = resolveSpecifier('@earendil-works/pi-ai/api/openai-codex-responses')
    candidates.push(fileURLToPath(subpath))
  }
  catch {
    // ignore and try filesystem candidates
  }

  try {
    const main = fileURLToPath(resolveSpecifier('@earendil-works/pi-ai'))
    const distDir = dirname(main)

    const directCandidates = [
      join(distDir, 'api/openai-codex-responses.js'),
      join(distDir, 'openai-codex-responses.js'),
    ]

    candidates.push(...directCandidates)

    // Pi >=1.5 maps @earendil-works/pi-ai to pi-coding-agent's extension view
    // rather than pi-ai/dist. Resolve the physical pi-ai module from that host entry.
    if (!directCandidates.some(candidate => existsSync(candidate))) {
      const hostModule = resolveCodexModuleFromNodeEntry(main)
      if (hostModule) {
        candidates.push(hostModule)
      }
    }
  }
  catch {
    // ignore
  }

  if (!candidates.some(candidate => candidate && existsSync(candidate))) {
    try {
      const hostEntry = fileURLToPath(resolveSpecifier('@earendil-works/pi-coding-agent'))
      const hostModule = resolveCodexModuleFromNodeEntry(hostEntry)

      if (hostModule) {
        candidates.push(hostModule)
      }
    }
    catch {
      // ignore
    }
  }

  if (homeDirectory) {
    candidates.push(...resolveManagedInstallCandidates(homeDirectory))
    candidates.push(...wellKnownCodexModuleCandidates(homeDirectory))
  }

  for (const candidate of candidates) {
    for (const path of expandCodexCandidateVariants(candidate)) {
      if (path && existsSync(path)) {
        return {
          path,
          dir: dirname(path),
        }
      }
    }
  }

  throw new Error(`Cannot resolve openai-codex-responses.js (tried: ${candidates.join(', ') || 'none'})`)
}
