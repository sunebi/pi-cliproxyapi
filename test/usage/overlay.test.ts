import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent'

import type { UsageOverlayOptions } from '../../extensions/usage/overlay.ts'
import type { UsageDocument } from '../../extensions/usage/types.ts'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { visibleWidth } from '@earendil-works/pi-tui'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { CONFIG_FILE_NAME } from '../../extensions/config.ts'
import { createUsageOverlay, registerUsageCommand } from '../../extensions/usage/overlay.ts'
import { NOW, plainTheme, quotaWindow, usageAccount, usageDocument } from './fixtures.ts'

const ESCAPE = '\u001B'

function setup(load: UsageOverlayOptions['load'], rows = 40) {
  const tui = {
    requestRender: vi.fn(),
    terminal: { rows },
  }

  const done = vi.fn()

  const overlay = createUsageOverlay({
    tui,
    theme: plainTheme,
    isCancel: data => data === ESCAPE,
    done,
    load,
  })

  return { overlay, tui, done }
}

/** Lets the overlay handle a settled request. */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve))
}

const readyWindow = quotaWindow('5h Session', 0.5, { resetAt: NOW + 3_600_000 })
const readyAccount = usageAccount({ label: 'ready@example.com' }, [readyWindow])
const usage = usageDocument([readyAccount], { updatedAt: NOW })

describe('createUsageOverlay', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a loading line until usage arrives', () => {
    const { overlay } = setup(() => new Promise(() => {}))

    expect(overlay.render(124).join('\n')).toContain('Loading quota from pi-bridge.')
  })

  it.each([60, 124])('draws every line exactly %i cells wide', async (width) => {
    const { overlay } = setup(async () => usage)

    await settle()

    const lines = overlay.render(width)

    expect(lines.map(line => visibleWidth(line))).toEqual(lines.map(() => width))
  })

  it('shows the fork title and when pi-bridge updated the quota', async () => {
    const { overlay } = setup(async () => usage)

    await settle()

    const [top] = overlay.render(124)

    expect(top).toContain('/cliproxyapi fork by @sunebi')
    expect(top).toMatch(/updated \d\d:\d\d ─╮$/)
  })

  it('leaves no gap in the border when its right side is empty', async () => {
    // Like pi's theme, this one colors empty text too.
    const theme = {
      fg: (_color: string, text: string): string => `\u001B[2m${text}\u001B[22m`,
      bold: (text: string): string => text,
    }

    const tui = {
      requestRender: vi.fn(),
      terminal: { rows: 40 },
    }

    const overlay = createUsageOverlay({
      tui,
      theme,
      isCancel: () => false,
      done: vi.fn(),
      load: async () => usage,
    })

    await settle()

    const bottom = stripVTControlCharacters(overlay.render(124).at(-1)!)

    expect(bottom).toMatch(/q close ─+╯$/)
  })

  it('marks quota that pi-bridge could not refresh', async () => {
    const { overlay } = setup(async () => ({ ...usage, stale: true }))

    await settle()

    expect(overlay.render(124)[0]).toMatch(/updated \d\d:\d\d, stale/)
  })

  it('shows why loading failed', async () => {
    const { overlay } = setup(async () => {
      throw new Error('pi-bridge usage returned 404')
    })

    await settle()

    expect(overlay.render(124).join('\n'))
      .toContain('Could not load quota: HTTP 404. Is pi-bridge installed in CLIProxyAPI? Press r to retry.')
  })

  it('keeps the last table when a refresh fails', async () => {
    const load = vi.fn<UsageOverlayOptions['load']>()
      .mockResolvedValueOnce(usage)
      .mockRejectedValueOnce(new Error('pi-bridge usage returned 502'))

    const { overlay } = setup(load)

    await settle()

    overlay.handleInput('r')
    await settle()

    const text = overlay.render(124).join('\n')

    expect(text).toContain('Could not load quota: HTTP 502.')
    expect(text).toContain('ready@example.com')
  })

  it('loads the usage again on r', async () => {
    const load = vi.fn(async () => usage)
    const { overlay } = setup(load)

    await settle()

    overlay.handleInput('r')

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('shows the newest response when refreshes overlap', async () => {
    const first = Promise.withResolvers<UsageDocument>()
    const staleAccount = usageAccount({ label: 'stale@example.com' })
    const newestAccount = usageAccount({ label: 'newest@example.com' })

    const load = vi.fn<UsageOverlayOptions['load']>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(usageDocument([newestAccount]))

    const { overlay } = setup(load)

    overlay.handleInput('r')
    await settle()
    first.resolve(usageDocument([staleAccount]))
    await settle()

    const text = overlay.render(124).join('\n')

    expect(text).toContain('newest@example.com')
    expect(text).not.toContain('stale@example.com')
  })

  it('cancels the request and stops redrawing once closed', async () => {
    const response = Promise.withResolvers<UsageDocument>()
    let signal: AbortSignal | undefined

    const { overlay, tui } = setup((requestSignal) => {
      signal = requestSignal
      return response.promise
    })

    overlay.dispose()
    response.resolve(usage)
    await settle()

    expect(signal?.aborted).toBe(true)
    expect(tui.requestRender).not.toHaveBeenCalled()
  })

  it.each([
    ['q', 'q'],
    ['the cancel key', ESCAPE],
  ])('closes on %s', (_key, data) => {
    const { overlay, done } = setup(async () => usage)

    overlay.handleInput(data)

    expect(done).toHaveBeenCalledOnce()
  })

  it('ignores keys it does not handle', async () => {
    const { overlay, tui, done } = setup(async () => usage)

    await settle()
    tui.requestRender.mockClear()

    overlay.handleInput('x')

    expect(tui.requestRender).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('scrolls a table taller than the terminal', async () => {
    const full = quotaWindow('5h Session', 1)
    const accounts = Array.from({ length: 12 }, (_, index) => usageAccount({ label: `account-${index}@example.com` }, [full]))
    const { overlay } = setup(async () => usageDocument(accounts), 12)

    await settle()
    const bottom = (): string => overlay.render(124).at(-1)!

    expect(bottom()).toContain('↑↓ scroll')
    expect(bottom()).toContain(' 8/16 ')

    overlay.handleInput('j')
    expect(bottom()).toContain(' 9/16 ')

    overlay.handleInput('G')
    overlay.handleInput('j')
    expect(bottom()).toContain(' 16/16 ')

    overlay.handleInput('g')
    overlay.handleInput('k')
    expect(bottom()).toContain(' 8/16 ')
  })
})

describe('registerUsageCommand', () => {
  const agentDirs: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()

    for (const dir of agentDirs.splice(0))
      rmSync(dir, { recursive: true, force: true })
  })

  function command(config?: Record<string, string>) {
    vi.stubEnv('CLIPROXYAPI_BASE_URL', undefined)
    vi.stubEnv('CLIPROXYAPI_API_KEY', undefined)
    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-usage-'))

    agentDirs.push(agentDir)

    if (config)
      writeFileSync(join(agentDir, CONFIG_FILE_NAME), JSON.stringify(config))

    const registerCommand = vi.fn()

    registerUsageCommand({ registerCommand } as unknown as ExtensionAPI, agentDir, 'cliproxyapi')

    const ui = {
      notify: vi.fn(),
      custom: vi.fn(),
    }

    const ctx = {
      hasUI: true,
      mode: 'tui',
      model: { id: 'claude-opus-5-5' },
      ui,
    } as unknown as ExtensionCommandContext

    const run = (args = ''): Promise<void> => registerCommand.mock.calls[0]![1].handler(args, ctx)

    return { run, ui, ctx }
  }

  it('rejects arguments', async () => {
    const { run, ui } = command()

    await run('extra')

    expect(ui.notify).toHaveBeenCalledWith('Usage: /cliproxyapi', 'error')
  })

  it('needs the interactive terminal', async () => {
    const { run, ui, ctx } = command()

    Object.assign(ctx, { hasUI: false })

    await run()

    expect(ui.notify).toHaveBeenCalledWith('/cliproxyapi needs the interactive terminal UI.', 'error')
    expect(ui.custom).not.toHaveBeenCalled()
  })

  it('asks to log in when CLIProxyAPI is not configured', async () => {
    const { run, ui } = command()

    await run()

    expect(ui.notify).toHaveBeenCalledWith('CLIProxyAPI is not configured. Run /login cliproxyapi.', 'error')
  })

  it('opens an overlay that loads usage from the configured proxy', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ schemaVersion: 1, accounts: [] }))
    const { run, ui } = command({ baseUrl: 'https://proxy.example/v1', apiKey: 'key-123' })

    await run()
    const [factory, options] = ui.custom.mock.calls[0]!

    const overlay = factory({
      requestRender: vi.fn(),
      terminal: { rows: 40 },
    }, plainTheme, {
      matches: () => false,
    }, vi.fn())

    overlay.dispose()

    expect(options).toMatchObject({ overlay: true })
    const [url, init] = fetchMock.mock.calls[0]!

    expect(String(url)).toBe('https://proxy.example/v0/resource/plugins/pi-bridge/usage')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer key-123' })
  })
})
