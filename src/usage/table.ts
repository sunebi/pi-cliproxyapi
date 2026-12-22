import type { Theme, ThemeColor } from '@earendil-works/pi-coding-agent'

import type { QuotaWindow, UsageAccount, UsageDocument } from './bridge.ts'

import { visibleWidth } from '@earendil-works/pi-tui'

import {
  clip,
  formatAgo,
  formatDuration,
  formatMultiplier,
  PACE_CRITICAL,
  PACE_WARNING,
  padEnd,
  padStart,
  plural,
} from './format.ts'

/** Remaining quota below which a window turns yellow, and red. */
const LOW_QUOTA = 0.4
const CRITICAL_QUOTA = 0.15

/** Order of accounts within a provider, usable first. */
const STATE_ORDER: AccountState[] = [
  'ready',
  'out',
  'unavailable',
  'unknown',
  'nodata',
  'disabled',
]

const STATE_ICONS: Record<AccountState, [icon: string, color: ThemeColor]> = {
  ready: ['●', 'success'],
  out: ['●', 'error'],
  unavailable: ['▲', 'warning'],
  unknown: ['?', 'warning'],
  nodata: ['·', 'dim'],
  disabled: ['○', 'dim'],
}

/** How the provider line counts accounts. Accounts without quota data are not counted. */
const STATE_SUMMARIES: Array<[state: AccountState, label: string, color: ThemeColor]> = [
  ['ready', 'ready', 'muted'],
  ['out', 'out of quota', 'error'],
  ['unavailable', 'unavailable', 'warning'],
  ['unknown', 'with unknown quota', 'warning'],
  ['disabled', 'disabled', 'muted'],
]

/** Table widths in terminal cells. */
const TABLE_LAYOUT = {
  /** Two spaces, the state icon and a space before each account. */
  indent: 4,
  gap: '   ',
  label: { min: 7, max: 26 },
  bar: { min: 3, max: 16 },
  /** A space, `100%` and a space after each bar. */
  percent: 6,
  reset: 5,
  resetWithPace: 11,
  /** The last used column is dropped first when bars get narrower than this. */
  minBarWithLastUsed: 6,
}

const PERIOD_LABEL = /^(\d+[hdw])\s+(?:session|weekly|window)$/i
const PERIOD_PREFIX = /^\d+[hdw]\s+/
const LAST_USED = 'last used'

type AccountState = 'ready' | 'out' | 'unavailable' | 'unknown' | 'nodata' | 'disabled'

export interface AccountRow {
  label: string
  state: AccountState
  lastUsedAt?: number
  error?: string
  /** Windows by column: `5h`, `7d`, or a model such as `Fable`. */
  windows: Map<string, QuotaWindow>
  /** When the last empty window resets. */
  backAt?: number
}

export interface ProviderGroup {
  name: string
  /** Sorted by state, usable accounts first. */
  accounts: AccountRow[]
  /** Window columns in first-seen order. */
  columns: string[]
}

/** The part of pi's theme the overlay uses, so tests can pass a plain one. */
export type UsageTheme = Pick<Theme, 'fg' | 'bold'>

interface TableLayout {
  width: number
  now: number
  labelWidth: number
}

interface ColumnLayout {
  /** `width` is the whole cell, `tail` the reset time and pace part of it. */
  columns: Array<{ name: string, width: number, tail: number }>
  barWidth: number
  showLastUsed: boolean
}

// --------------------------------------------------------------------------- accounts

/** `5h Session` becomes `5h`, `7d Fable` becomes `Fable`. */
function columnName(label: string): string {
  const period = PERIOD_LABEL.exec(label)

  if (period)
    return period[1]!

  return label.replace(PERIOD_PREFIX, '') || label
}

function percentLeft(window: QuotaWindow): number {
  return Math.round(Math.min(1, Math.max(0, window.remainingFraction)) * 100)
}

/** When the last of the windows resets, if all of them have a reset time. */
function lastResetOf(windows: QuotaWindow[]): number | undefined {
  let last: number | undefined

  for (const window of windows) {
    if (window.resetAt === undefined)
      return undefined
    last = Math.max(last ?? window.resetAt, window.resetAt)
  }

  return last
}

// CLIProxyAPI marks an account unavailable once a window runs out, so an empty window explains it best.
// An error means pi-bridge could not read the quota, not that the account is broken.
function accountState(account: UsageAccount, windows: QuotaWindow[]): AccountState {
  if (account.disabled)
    return 'disabled'

  if (windows.some(window => percentLeft(window) === 0))
    return 'out'

  if (account.error)
    return 'unknown'

  if (account.unavailable || (account.status && account.status !== 'active'))
    return 'unavailable'

  if (windows.length > 0)
    return 'ready'

  return account.supported ? 'unknown' : 'nodata'
}

function windowsByColumn(windows: QuotaWindow[]): Map<string, QuotaWindow> {
  const byColumn = new Map<string, QuotaWindow>()

  for (const window of windows) {
    const column = columnName(window.label)
    if (!byColumn.has(column))
      byColumn.set(column, window)
  }

  return byColumn
}

function toAccountRow(account: UsageAccount): AccountRow {
  const windows = account.supported && !account.error
    ? account.windows
    : []

  return {
    label: account.label,
    state: accountState(account, windows),
    lastUsedAt: account.lastUsedAt,
    error: account.error,
    windows: windowsByColumn(windows),
    backAt: lastResetOf(windows.filter(window => percentLeft(window) === 0)),
  }
}

/** Accounts grouped by provider, the `first` provider on top and the rest by name. */
export function groupByProvider(usage: UsageDocument, first?: string): ProviderGroup[] {
  return Array.from(Map.groupBy(usage.accounts, account => account.provider))
    .toSorted(([a], [b]) => Number(b === first) - Number(a === first) || a.localeCompare(b))
    .map(([name, accounts]) => {
      const rows = accounts
        .map(toAccountRow)
        .toSorted((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state))

      const columns = Array.from(new Set(rows.flatMap(row => Array.from(row.windows.keys()))))

      return { name, accounts: rows, columns }
    })
}

// --------------------------------------------------------------------------- cells

function quotaColor(fraction: number): 'error' | 'warning' | 'success' {
  if (fraction < CRITICAL_QUOTA)
    return 'error'

  if (fraction < LOW_QUOTA)
    return 'warning'

  return 'success'
}

function quotaBar(fraction: number, width: number, theme: UsageTheme): string {
  const filled = Math.round(Math.min(1, Math.max(0, fraction)) * width)
  return theme.fg(quotaColor(fraction), '━'.repeat(filled)) + theme.fg('dim', '─'.repeat(width - filled))
}

/** The pace, when the window runs out before it resets. */
function paceWarning(window: QuotaWindow, theme: UsageTheme): string {
  const multiplier = window.paceMultiplier ?? 0

  if (multiplier <= PACE_WARNING)
    return ''

  const color = multiplier >= PACE_CRITICAL
    ? 'error'
    : 'warning'

  return theme.fg(color, formatMultiplier(multiplier))
}

function resetText(window: QuotaWindow, now: number): string {
  if (window.resetAt === undefined)
    return ''

  return formatDuration(window.resetAt - now)
}

/** The reset time and, when quota runs out first, the pace. */
function renderTail(window: QuotaWindow, theme: UsageTheme, now: number): string {
  const resetColor = percentLeft(window) === 0
    ? 'error'
    : 'dim'

  const pace = paceWarning(window, theme)

  return theme.fg(resetColor, resetText(window, now)) + (pace && ` ${pace}`)
}

function renderCell(window: QuotaWindow, barWidth: number, tailWidth: number, theme: UsageTheme, now: number): string {
  const percent = theme.fg(quotaColor(window.remainingFraction), padStart(`${percentLeft(window)}%`, 4))
  const tail = padEnd(renderTail(window, theme, now), tailWidth)

  return `${quotaBar(window.remainingFraction, barWidth, theme)} ${percent} ${tail}`
}

// The usual widths keep the columns in place when a refresh shortens the times.
function tailWidth(provider: ProviderGroup, column: string, theme: UsageTheme, now: number): number {
  const windows = provider.accounts.flatMap(account => account.windows.get(column) ?? [])
  const paced = windows.some(window => (window.paceMultiplier ?? 0) > PACE_WARNING)
  const usual = paced ? TABLE_LAYOUT.resetWithPace : TABLE_LAYOUT.reset

  return Math.max(usual, ...windows.map(window => visibleWidth(renderTail(window, theme, now))))
}

// --------------------------------------------------------------------------- rows

function stateIcon(state: AccountState, theme: UsageTheme): string {
  const [icon, color] = STATE_ICONS[state]
  return theme.fg(color, icon)
}

function accountLabel(account: AccountRow, width: number, theme: UsageTheme): string {
  const color = account.state === 'ready'
    ? 'text'
    : 'muted'

  return theme.fg(color, padEnd(clip(account.label, width), width))
}

function accountHead(account: AccountRow, labelWidth: number, theme: UsageTheme): string {
  return `  ${stateIcon(account.state, theme)} ${accountLabel(account, labelWidth, theme)}`
}

/** Why an account has no quota bars. */
function noQuotaReason(account: AccountRow, theme: UsageTheme): string {
  if (account.state === 'nodata')
    return theme.fg('dim', 'no quota data')

  if (account.state === 'disabled')
    return theme.fg('dim', 'disabled')

  return `${theme.fg('warning', 'quota unknown')}${theme.fg('dim', `, ${account.error || 'no active quota windows'}`)}`
}

function noQuotaRow(account: AccountRow, { width, labelWidth }: TableLayout, theme: UsageTheme): string {
  const head = accountHead(account, labelWidth, theme)
  const { gap } = TABLE_LAYOUT

  return `${head}${gap}${clip(noQuotaReason(account, theme), width - visibleWidth(head) - gap.length)}`
}

function renderAccount(account: AccountRow, columnsLayout: ColumnLayout, layout: TableLayout, theme: UsageTheme): string {
  if (account.windows.size === 0)
    return noQuotaRow(account, layout, theme)

  const { gap } = TABLE_LAYOUT

  const cells = columnsLayout.columns.map((column) => {
    const window = account.windows.get(column.name)

    if (!window)
      return gap + ' '.repeat(column.width)

    return gap + renderCell(window, columnsLayout.barWidth, column.tail, theme, layout.now)
  })

  const row = accountHead(account, layout.labelWidth, theme) + cells.join('')

  if (!columnsLayout.showLastUsed)
    return row

  return row + gap + theme.fg('dim', formatAgo(account.lastUsedAt, layout.now))
}

// --------------------------------------------------------------------------- providers

function nextBack(provider: ProviderGroup, now: number): string {
  const backAt = Math.min(...provider.accounts.map(account => account.backAt ?? Number.POSITIVE_INFINITY))

  if (!Number.isFinite(backAt))
    return ''

  return ` Next account back in ${formatDuration(backAt - now)}.`
}

function providerSummary(provider: ProviderGroup, theme: UsageTheme, now: number): string {
  const name = theme.bold(theme.fg('accent', provider.name))
  const total = plural(provider.accounts.length, 'account')

  if (provider.accounts.every(account => account.state === 'nodata'))
    return `${name}  ${theme.fg('muted', `${total}. pi-bridge has no quota data for this provider.`)}`

  const byState = Map.groupBy(provider.accounts, account => account.state)

  const counts = STATE_SUMMARIES
    .filter(([state]) => byState.has(state))
    .map(([state, label, color]) => theme.fg(color, `${byState.get(state)!.length} ${label}`))

  const ending = theme.fg('muted', `.${nextBack(provider, now)}`)

  return `${name}  ${theme.fg('muted', `${total}: `)}${counts.join(theme.fg('muted', ', '))}${ending}`
}

/** Widths that fit the table into `width`: bars shrink first, then the last used column goes. */
function columnLayout(provider: ProviderGroup, theme: UsageTheme, { width, now, labelWidth }: TableLayout): ColumnLayout {
  const { gap, percent } = TABLE_LAYOUT

  const tails = provider.columns.map(name => ({
    name,
    tail: tailWidth(provider, name, theme, now),
  }))

  const fixedWidth = tails.reduce(
    (sum, column) => sum + gap.length + percent + column.tail,
    TABLE_LAYOUT.indent + labelWidth,
  )

  const lastUsedTexts = provider.accounts.map(account => formatAgo(account.lastUsedAt, now))
  const lastUsedWidth = gap.length + Math.max(LAST_USED.length, ...lastUsedTexts.map(text => text.length))

  const barWidthFor = (reserved: number): number => Math.floor((width - fixedWidth - reserved) / tails.length)
  const showLastUsed = barWidthFor(lastUsedWidth) >= TABLE_LAYOUT.minBarWithLastUsed
  const reserved = showLastUsed ? lastUsedWidth : 0
  const barWidth = Math.min(TABLE_LAYOUT.bar.max, Math.max(TABLE_LAYOUT.bar.min, barWidthFor(reserved)))

  const columns = tails.map(column => ({ ...column, width: barWidth + percent + column.tail }))

  return { columns, barWidth, showLastUsed }
}

function renderHeader({ columns, showLastUsed }: ColumnLayout, labelWidth: number): string {
  const { gap } = TABLE_LAYOUT
  const names = columns.map(column => gap + padEnd(column.name, column.width)).join('')
  const header = ' '.repeat(TABLE_LAYOUT.indent + labelWidth) + names

  if (!showLastUsed)
    return header

  return header + gap + LAST_USED
}

function renderProvider(provider: ProviderGroup, theme: UsageTheme, layout: TableLayout): string[] {
  const summary = providerSummary(provider, theme, layout.now)

  if (provider.accounts.every(account => account.state === 'nodata'))
    return [summary]

  if (provider.columns.length === 0) {
    const reasons = provider.accounts.map(account => noQuotaRow(account, layout, theme))
    return [summary, ...reasons]
  }

  const columns = columnLayout(provider, theme, layout)
  const header = theme.fg('dim', renderHeader(columns, layout.labelWidth))
  const rows = provider.accounts.map(account => renderAccount(account, columns, layout, theme))

  return [summary, header, ...rows]
}

/** A table per provider: a row per account and a column per quota window. */
export function renderTable(providers: ProviderGroup[], theme: UsageTheme, width: number, now: number): string[] {
  const labelWidths = providers.flatMap(provider => provider.accounts.map(account => visibleWidth(account.label)))
  const labelWidth = Math.min(TABLE_LAYOUT.label.max, Math.max(TABLE_LAYOUT.label.min, ...labelWidths))

  const lines: string[] = []

  for (const provider of providers) {
    if (lines.length > 0)
      lines.push('')
    lines.push(...renderProvider(provider, theme, { width, now, labelWidth }))
  }

  return lines
}
