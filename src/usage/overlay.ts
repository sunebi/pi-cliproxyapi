import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import type { OverlayOptions } from '@earendil-works/pi-tui'

import type { UsageDocument } from './bridge.ts'
import type { UsageTheme } from './table.ts'

import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

import { resolveConnection, resolveEndpoints } from '../config.ts'
import { describeFailure, fetchUsage } from './bridge.ts'
import { formatTime } from './format.ts'
import { groupByProvider, renderTable } from './table.ts'

const OVERLAY_OPTIONS: OverlayOptions = { width: 124, maxHeight: '94%', margin: 1 }
/** Share of the terminal height for the overlay body, borders aside. */
const BODY_HEIGHT_SHARE = 0.9

export interface UsageOverlayOptions {
  tui: { requestRender: () => void, terminal: { rows: number } }
  theme: UsageTheme
  isCancel: (data: string) => boolean
  done: () => void
  load: (signal: AbortSignal) => Promise<UsageDocument>
  /** Usage provider of the current model, listed first. */
  firstProvider?: string
}

interface UsageOverlay {
  render: (width: number) => string[]
  handleInput: (data: string) => void
  invalidate: () => void
  dispose: () => void
}

/** Every model here sits under one pi provider, so the model id tells which accounts serve it. */
function quotaProviderOf(modelId = ''): string | undefined {
  if (/claude/i.test(modelId))
    return 'claude'

  if (/gpt|codex/i.test(modelId))
    return 'codex'

  return undefined
}

// pi's theme colors empty text too, so emptiness is a matter of visible width.
function spaced(text: string): string {
  if (visibleWidth(text) === 0)
    return ''

  return ` ${text} `
}

export function createUsageOverlay(options: UsageOverlayOptions): UsageOverlay {
  const { tui, theme } = options

  let latest: UsageDocument | undefined
  let failure = ''
  let request: AbortController | undefined

  let offset = 0
  let visibleRows = 10

  async function load(): Promise<void> {
    request?.abort()
    const controller = new AbortController()

    request = controller

    try {
      const result = await options.load(controller.signal)

      if (controller.signal.aborted)
        return

      latest = result
      failure = ''
    }
    catch (error) {
      if (controller.signal.aborted)
        return

      failure = describeFailure(error)
    }

    request = undefined
    tui.requestRender()
  }

  function renderUsage(usage: UsageDocument, width: number, now: number): string[] {
    if (usage.accounts.length === 0) {
      const empty = theme.fg('dim', 'pi-bridge returned no accounts.')
      return [empty]
    }

    const lines = renderTable(groupByProvider(usage, options.firstProvider), theme, width, now)
    const listed = new Set(usage.accounts.map(account => account.provider))
    const unlisted = usage.unsupportedProviders.filter(name => !listed.has(name))

    if (unlisted.length > 0)
      lines.push('', theme.fg('dim', `pi-bridge has no quota data for ${unlisted.join(', ')}.`))

    return lines
  }

  // A failed refresh keeps the last table under the error.
  function renderBody(width: number, now: number): string[] {
    const loading = theme.fg('dim', 'Loading quota from pi-bridge.')

    const content = latest
      ? renderUsage(latest, width, now)
      : [loading]

    if (!failure)
      return content

    const error = `${theme.fg('error', `Could not load quota: ${failure}`)}${theme.fg('dim', ' Press r to retry.')}`

    if (!latest)
      return [error]

    return [error, '', ...content]
  }

  function statusText(): string {
    if (request)
      return 'updating'

    if (latest?.updatedAt === undefined)
      return ''

    return `updated ${formatTime(latest.updatedAt)}${latest.stale ? ', stale' : ''}`
  }

  function borderLine(left: string, right: string, width: number, [start, end]: [string, string]): string {
    const room = Math.max(0, width - 4)
    let leftText = spaced(left)
    let rightText = spaced(right)

    if (visibleWidth(leftText) + visibleWidth(rightText) > room)
      rightText = ''

    leftText = truncateToWidth(leftText, room, '')

    const fill = '─'.repeat(Math.max(0, room - visibleWidth(leftText) - visibleWidth(rightText)))
    const border = (text: string): string => theme.fg('borderAccent', text)

    return `${border(`${start}─`)}${leftText}${border(fill)}${rightText}${border(`─${end}`)}`
  }

  function hint(key: string, label: string): string {
    return `${theme.fg('accent', key)} ${theme.fg('dim', label)}`
  }

  function hintsText(scrollable: boolean): string {
    const hints = `${hint('r', 'refresh')}  ${hint('q', 'close')}`

    if (!scrollable)
      return hints

    return `${hint('↑↓', 'scroll')}  ${hints}`
  }

  void load()

  return {
    render(width: number): string[] {
      const inner = Math.max(1, width - 2)
      const body = renderBody(Math.max(1, inner - 2), Date.now()).map(line => ` ${line}`)
      const lines = ['', ...body, '']

      visibleRows = Math.min(lines.length, Math.max(3, Math.floor(tui.terminal.rows * BODY_HEIGHT_SHARE) - 2))
      offset = Math.max(0, Math.min(offset, lines.length - visibleRows))
      const scrollable = lines.length > visibleRows

      const position = scrollable
        ? `${offset + visibleRows}/${lines.length}`
        : ''

      const title = `${theme.bold(theme.fg('accent', '/cliproxyapi'))} ${theme.fg('dim', 'fork by @sunebi')}`
      const side = theme.fg('borderAccent', '│')
      const top = borderLine(title, theme.fg('dim', statusText()), width, ['╭', '╮'])
      const visible = lines.slice(offset, offset + visibleRows).map(line => `${side}${truncateToWidth(line, inner, '', true)}${side}`)
      const bottom = borderLine(hintsText(scrollable), theme.fg('dim', position), width, ['╰', '╯'])

      return [top, ...visible, bottom]
    },

    handleInput(data: string): void {
      if (matchesKey(data, 'q') || options.isCancel(data)) {
        options.done()
        return
      }

      const page = Math.max(1, visibleRows - 2)

      if (matchesKey(data, 'r'))
        void load()
      else if (matchesKey(data, 'up') || matchesKey(data, 'k'))
        offset--
      else if (matchesKey(data, 'down') || matchesKey(data, 'j'))
        offset++
      else if (matchesKey(data, 'pageUp') || matchesKey(data, 'b'))
        offset -= page
      else if (matchesKey(data, 'pageDown') || matchesKey(data, 'space'))
        offset += page
      else if (matchesKey(data, 'home') || matchesKey(data, 'g'))
        offset = 0
      else if (matchesKey(data, 'end') || matchesKey(data, 'shift+g'))
        offset = Number.MAX_SAFE_INTEGER
      else return

      tui.requestRender()
    },

    invalidate() {},

    dispose() {
      request?.abort()
    },
  }
}

export function registerUsageCommand(pi: ExtensionAPI, agentDir: string, providerId: string): void {
  pi.registerCommand('cliproxyapi', {
    description: 'Show the quota of CLIProxyAPI accounts from pi-bridge',
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify('Usage: /cliproxyapi', 'error')
        return
      }

      if (!ctx.hasUI || ctx.mode !== 'tui') {
        ctx.ui.notify('/cliproxyapi needs the interactive terminal UI.', 'error')
        return
      }

      const connection = resolveConnection(agentDir, providerId)

      if (!connection) {
        ctx.ui.notify(`CLIProxyAPI is not configured. Run /login ${providerId}.`, 'error')
        return
      }

      const origin = resolveEndpoints(connection.baseUrlInput).rootOrigin

      await ctx.ui.custom<void>(
        (tui, theme, keybindings, done) =>
          createUsageOverlay({
            tui,
            theme,
            isCancel: data => keybindings.matches(data, 'tui.select.cancel'),
            done: () => done(),
            load: signal => fetchUsage(origin, connection.apiKey, signal),
            firstProvider: quotaProviderOf(ctx.model?.id),
          }),
        { overlay: true, overlayOptions: OVERLAY_OPTIONS },
      )
    },
  })
}
