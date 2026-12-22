import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  CODEX_FLAT_RELATIVE,
  CODEX_RELATIVE,
  failingResolveSpecifier,
  removeTempDirs,
  tempDir,
  writeFile,
  writeMachOLikeHost,
  writeOmpPluginsCodexTree,
} from './fixtures.ts'
import {
  resolveCodexModuleFromNodeEntry,
  resolveOriginalCodexModulePath,
  wellKnownCodexModuleCandidates,
} from './module-path.ts'

afterEach(removeTempDirs)

describe('wellKnownCodexModuleCandidates', () => {
  it('lists HOME/.omp, HOME/.pi, and global package roots without host-specific paths', () => {
    const candidates = wellKnownCodexModuleCandidates('/home/user')

    expect(candidates).toEqual([
      join('/home/user', '.omp', 'plugins', CODEX_RELATIVE),
      join('/home/user', '.omp', 'plugins', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_RELATIVE),
      join('/home/user', '.pi', 'agent', 'npm', CODEX_RELATIVE),
      join(
        '/home/user',
        '.pi',
        'agent',
        'npm',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        CODEX_RELATIVE,
      ),
      join('/home/user', '.pi', 'runtime', CODEX_RELATIVE),
      join('/home/user', '.pi', 'runtime', CODEX_FLAT_RELATIVE),
      join('/home/user', '.pi', 'runtime', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_RELATIVE),
      join(
        '/home/user',
        '.pi',
        'runtime',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        CODEX_FLAT_RELATIVE,
      ),
      join('/home/user', '.bun', 'install', 'global', CODEX_RELATIVE),
      join(
        '/home/user',
        '.bun',
        'install',
        'global',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        CODEX_RELATIVE,
      ),
      join('/home/user', '.npm-global', CODEX_RELATIVE),
      join('/home/user', '.npm-global', 'lib', CODEX_RELATIVE),
      join('/home/user', '.npm-global', 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_RELATIVE),
      join('/home/user', 'Library', 'pnpm', 'global', '5', CODEX_RELATIVE),
      join(
        '/home/user',
        'Library',
        'pnpm',
        'global',
        '5',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        CODEX_RELATIVE,
      ),
      join('/home/user', '.local', 'share', 'pnpm', 'global', '5', CODEX_RELATIVE),
      join(
        '/home/user',
        '.local',
        'share',
        'pnpm',
        'global',
        '5',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        CODEX_RELATIVE,
      ),
      join('/usr', 'local', 'lib', CODEX_RELATIVE),
      join('/usr', 'local', 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_RELATIVE),
      join('/opt', 'homebrew', 'lib', CODEX_RELATIVE),
      join('/opt', 'homebrew', 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent', CODEX_RELATIVE),
    ])

    expect(candidates.join('\n')).not.toMatch(/\/Users\/|\/home\/(?!user\b)|Ravi|tailscale/i)
  })
})

describe('resolveOriginalCodexModulePath', () => {
  it('still resolves the installed package when import.meta.resolve works', () => {
    const resolved = resolveOriginalCodexModulePath()

    expect(resolved.path).toMatch(/openai-codex-responses\.js$/)
    expect(existsSync(resolved.path)).toBe(true)
    expect(resolved.dir).toBe(dirname(resolved.path))
  })

  it('prefers host nodeEntry over import.meta.resolve candidate to keep module identity aligned with host', () => {
    const hostRoot = tempDir('pi-cpa-host-root-')
    const cliEntry = join(hostRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')

    const hostCodex = join(
      hostRoot,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'api',
      'openai-codex-responses.js',
    )

    writeFile(cliEntry, '')
    writeFile(hostCodex, '')

    const otherDir = tempDir('pi-cpa-specifier-root-')
    const otherCodex = join(otherDir, 'openai-codex-responses.js')

    writeFile(otherCodex, '')

    const resolved = resolveOriginalCodexModulePath({
      nodeEntry: cliEntry,
      resolveSpecifier: () => pathToFileURL(otherCodex).href,
    })

    expect(resolved.path).toBe(hostCodex)
  })

  it('prefers import.meta.resolve over a HOME/.omp candidate when nodeEntry is not a Node host', () => {
    const home = tempDir('pi-cpa-home-shadow-')

    writeOmpPluginsCodexTree(home)

    const resolved = resolveOriginalCodexModulePath({ homeDirectory: home, nodeEntry: undefined })

    expect(resolved.path).not.toBe(join(home, '.omp', 'plugins', CODEX_RELATIVE))

    expect(resolved.path).toMatch(
      /[\\/]node_modules[\\/]@earendil-works[\\/]pi-ai[\\/]dist[\\/]api[\\/]openai-codex-responses\.js$/,
    )
  })

  it('resolves a HOME/.omp/plugins candidate when import.meta.resolve fails and argv is a Mach-O host', () => {
    const home = tempDir('pi-cpa-omp-home-')
    const hostDir = tempDir('pi-cpa-omp-host-')
    const { codexPath } = writeOmpPluginsCodexTree(home)
    const nodeEntry = writeMachOLikeHost(hostDir)

    const resolved = resolveOriginalCodexModulePath({
      resolveSpecifier: failingResolveSpecifier,
      nodeEntry,
      homeDirectory: home,
    })

    expect(resolved.path).toBe(codexPath)
    expect(resolved.dir).toBe(dirname(codexPath))
  })

  it('resolves a nested HOME/.pi/agent/npm candidate for the bundled pi host', () => {
    const home = tempDir('pi-cpa-pi-home-')
    const hostDir = tempDir('pi-cpa-pi-host-')

    const nested = join(
      home,
      '.pi',
      'agent',
      'npm',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      CODEX_RELATIVE,
    )

    writeFile(nested, 'export {}\n')

    const resolved = resolveOriginalCodexModulePath({
      resolveSpecifier: failingResolveSpecifier,
      nodeEntry: writeMachOLikeHost(hostDir),
      homeDirectory: home,
    })

    expect(resolved.path).toBe(nested)
  })

  it('resolves bundled host module through wrapper script importing target CLI entry', () => {
    const hostRoot = tempDir('pi-cpa-wrapper-root-')
    const targetCli = join(hostRoot, 'bundle', 'cli.js')

    const codexModule = join(
      hostRoot,
      'bundle',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'api',
      'openai-codex-responses.js',
    )

    const wrapper = join(hostRoot, 'bin', 'pi')

    writeFile(targetCli, 'export {}\n')
    writeFile(codexModule, 'export {}\n')

    writeFile(
      wrapper,
      `import { join } from "node:path";\nconst cliPath = ${JSON.stringify(targetCli)};\nawait import(cliPath);\n`,
    )

    expect(resolveCodexModuleFromNodeEntry(wrapper)).toBe(codexModule)
  })

  it('resolves HOME/.pi/runtime flat dist/openai-codex-responses.js when subagent starts outside runtime tree', () => {
    const home = tempDir('pi-cpa-runtime-home-')
    const subagentRunner = join(home, '.pi', 'agent', 'npm', 'node_modules', 'pi-subagents', 'dist', 'runner.js')

    const runtimeCodex = join(
      home,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'openai-codex-responses.js',
    )

    writeFile(subagentRunner, 'export {}\n')
    writeFile(runtimeCodex, 'export {}\n')

    const resolved = resolveOriginalCodexModulePath({
      resolveSpecifier: failingResolveSpecifier,
      nodeEntry: subagentRunner,
      homeDirectory: home,
    })

    expect(resolved.path).toBe(runtimeCodex)
    expect(resolved.dir).toBe(dirname(runtimeCodex))
  })

  it('resolves multi-argument join(homedir(), \'.pi\', \'runtime\', ...) and USERPROFILE wrapper scripts with flat dist layout', () => {
    const home = tempDir('pi-cpa-home-join-')
    const userProfile = tempDir('pi-cpa-userprofile-join-')

    const runtimeCli = join(
      home,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'cli.js',
    )

    const runtimeCodex = join(
      home,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'openai-codex-responses.js',
    )

    const profileCli = join(
      userProfile,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'cli.js',
    )

    const profileCodex = join(
      userProfile,
      '.pi',
      'runtime',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'openai-codex-responses.js',
    )

    const homedirWrapper = join(home, 'bin', 'pi-homedir')
    const envHomeWrapper = join(home, 'bin', 'pi-env-home')
    const userProfileWrapper = join(home, 'bin', 'pi-userprofile')

    writeFile(runtimeCli, 'export {}\n')
    writeFile(runtimeCodex, 'export {}\n')
    writeFile(profileCli, 'export {}\n')
    writeFile(profileCodex, 'export {}\n')

    writeFile(
      homedirWrapper,
      `import { homedir } from "node:os";\nimport { join } from "node:path";\nconst entry = join(homedir(), ".pi", "runtime", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");\nawait import(entry);\n`,
    )

    writeFile(
      envHomeWrapper,
      `import { join } from "node:path";\nconst entry = join(process.env.HOME, ".pi", "runtime", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");\nawait import(entry);\n`,
    )

    writeFile(
      userProfileWrapper,
      `import { join } from "node:path";\nconst entry = join(process.env.USERPROFILE, ".pi", "runtime", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");\nawait import(entry);\n`,
    )

    const prevHome = process.env.HOME
    const prevUserProfile = process.env.USERPROFILE

    try {
      process.env.HOME = home
      process.env.USERPROFILE = home
      expect(resolveCodexModuleFromNodeEntry(homedirWrapper)).toBe(runtimeCodex)

      process.env.HOME = home
      process.env.USERPROFILE = userProfile
      expect(resolveCodexModuleFromNodeEntry(envHomeWrapper)).toBe(runtimeCodex)
      expect(resolveCodexModuleFromNodeEntry(userProfileWrapper)).toBe(profileCodex)
    }
    finally {
      if (prevHome === undefined) {
        delete process.env.HOME
      }
      else {
        process.env.HOME = prevHome
      }
      if (prevUserProfile === undefined) {
        delete process.env.USERPROFILE
      }
      else {
        process.env.USERPROFILE = prevUserProfile
      }
    }
  })

  it('resolves physical pi-ai module when Pi >=1.5 aliases @earendil-works/pi-ai to pi-ai-extension-view.js', () => {
    const hostRoot = tempDir('pi-cpa-pi15-root-')
    const runnerRoot = tempDir('pi-cpa-pi15-runner-')

    const extensionView = join(
      hostRoot,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'core',
      'extensions',
      'pi-ai-extension-view.js',
    )

    const hostCodex = join(
      hostRoot,
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'api',
      'openai-codex-responses.js',
    )

    const subagentRunner = join(runnerRoot, 'subagent-runner', 'runner.js')

    writeFile(extensionView, 'export {}\n')
    writeFile(hostCodex, 'export {}\n')
    writeFile(subagentRunner, 'export {}\n')

    const resolvedSpecifiers: string[] = []

    const resolved = resolveOriginalCodexModulePath({
      nodeEntry: subagentRunner,
      homeDirectory: tempDir('pi-cpa-empty-home-'),
      resolveSpecifier: (specifier) => {
        resolvedSpecifiers.push(specifier)

        if (specifier === '@earendil-works/pi-ai') {
          return pathToFileURL(extensionView).href
        }

        throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: 'ERR_MODULE_NOT_FOUND' })
      },
    })

    expect(resolvedSpecifiers).toContain('@earendil-works/pi-ai')
    expect(resolved.path).toBe(hostCodex)
  })

  it('resolves managed Pi installation under HOME/.pi/agent/install/releases/<current-version> and launcher script', () => {
    const home = tempDir('pi-cpa-managed-home-')
    const runnerRoot = tempDir('pi-cpa-managed-runner-')
    const subagentRunner = join(runnerRoot, 'runner.js')
    const managedLauncher = join(home, '.pi', 'agent', 'bin', 'pi')
    const managedVersionFile = join(home, '.pi', 'agent', 'install', 'current-version')
    const managedPackageJson = join(home, '.pi', 'agent', 'install', 'releases', '1.5.0', 'package.json')

    const managedCodex = join(
      home,
      '.pi',
      'agent',
      'install',
      'releases',
      '1.5.0',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'api',
      'openai-codex-responses.js',
    )

    writeFile(subagentRunner, 'export {}\n')
    writeFile(managedLauncher, '#!/bin/sh\n')
    writeFile(managedVersionFile, '1.5.0\n')
    writeFile(managedPackageJson, '{}\n')
    writeFile(managedCodex, 'export {}\n')

    expect(resolveCodexModuleFromNodeEntry(managedLauncher)).toBe(managedCodex)

    const resolved = resolveOriginalCodexModulePath({
      resolveSpecifier: failingResolveSpecifier,
      nodeEntry: subagentRunner,
      homeDirectory: home,
    })

    expect(resolved.path).toBe(managedCodex)
  })
})

describe('codex protocol module resolution', () => {
  it('finds pi-ai nested beneath pi\'s bundled Node package', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-codex-resolution-test-')))
    const cliEntry = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')

    const codexModule = join(
      root,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'api',
      'openai-codex-responses.js',
    )

    try {
      mkdirSync(dirname(cliEntry), { recursive: true })
      mkdirSync(dirname(codexModule), { recursive: true })
      writeFileSync(cliEntry, '', 'utf8')
      writeFileSync(codexModule, '', 'utf8')

      expect(resolveCodexModuleFromNodeEntry(cliEntry)).toBe(codexModule)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
