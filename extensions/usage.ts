/**
 * `/cliproxyapi` shows the quota of every CLIProxyAPI account.
 *
 * The numbers come from the pi-bridge plugin inside CLIProxyAPI, which uses the
 * same API key as model calls: https://github.com/abix5/pi-cliproxyapi-bridge
 */

import type { ExtensionAPI, Theme, ThemeColor } from '@earendil-works/pi-coding-agent'

import { stripVTControlCharacters } from 'node:util'

import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

import { resolveConnection, resolveEndpoints } from './lib.ts'

const USAGE_PATH = '/v0/resource/plugins/pi-bridge/usage'
const REQUEST_TIMEOUT_MS = 15_000

/** --------------------------------------------------------------------------- document */
export interface UsagePace {
  /** Burn rate divided by the rate that lasts until reset. */
  multiplier: number
  /** RFC 3339 time the window runs out at the current rate. */
  exhaustAt?: string
}

export interface UsageGroup {
  id: string
  label: string
  remainingFraction: number
  resetTime: string | null
  pace?: UsagePace
}

export interface UsageAccount {
  provider: string
  label: string
  status: string
  disabled: boolean
  unavailable: boolean
  success: number
  failed: number
  lastRequestAt: string | null
  supported: boolean
  error?: string
  groups?: UsageGroup[]
}

export interface UsageDocument {
  generatedAt: string
  /** When pi-bridge last polled the providers. */
  updatedAt?: string
  stale?: boolean
  accounts: UsageAccount[]
  unsupportedProviders: string[]
}

// The document comes from the network and is drawn in the terminal: the envelope
// is validated, invalid entries are skipped and text loses control characters.
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function finite(v: unknown) {
  return typeof v === 'number' && Number.isFinite(v)
    ? v
    : undefined
}

function str(v: unknown) {
  return typeof v === 'string'
    ? v
    : undefined
}

const clean = (s: string) => stripVTControlCharacters(s).replace(/\p{Cc}/gu, ' ')

function text(v: unknown) {
  return typeof v === 'string'
    ? clean(v)
    : undefined
}

function sanitizeGroup(v: unknown): UsageGroup | null {
  if (!isObj(v))
    return null

  const id = str(v.id)
  const remainingFraction = finite(v.remainingFraction)

  if (!id || remainingFraction === undefined)
    return null

  const g: UsageGroup = {
    id,
    label: text(v.label) || clean(id),
    remainingFraction,
    resetTime: str(v.resetTime) ?? null,
  }

  const multiplier = isObj(v.pace)
    ? finite(v.pace.multiplier)
    : undefined

  if (isObj(v.pace) && multiplier !== undefined) {
    g.pace = { multiplier }
    const exhaustAt = str(v.pace.exhaustAt)

    if (exhaustAt && Number.isFinite(Date.parse(exhaustAt)))
      g.pace.exhaustAt = exhaustAt
  }

  return g
}

function sanitizeAccount(v: unknown): UsageAccount | null {
  if (!isObj(v))
    return null

  const provider = text(v.provider)

  if (!provider)
    return null

  const a: UsageAccount = {
    provider,
    label: text(v.label) || text(v.account) || text(v.authIndex) || provider,
    status: str(v.status) ?? '',
    disabled: v.disabled === true,
    unavailable: v.unavailable === true,
    success: finite(v.success) ?? 0,
    failed: finite(v.failed) ?? 0,
    lastRequestAt: str(v.lastRequestAt) ?? null,
    supported: v.supported === true,
  }

  const error = str(v.error)

  if (error)
    a.error = error

  if (Array.isArray(v.groups))
    a.groups = v.groups.map(sanitizeGroup).filter((g): g is UsageGroup => g !== null)

  return a
}

/** A well-formed usage document from untrusted JSON, or null when the envelope is unusable. */
export function sanitizeUsageDocument(body: unknown): UsageDocument | null {
  if (!isObj(body) || body.schemaVersion !== 1 || !Array.isArray(body.accounts))
    return null

  const doc: UsageDocument = {
    generatedAt: str(body.generatedAt) ?? '',
    accounts: body.accounts.map(sanitizeAccount).filter((a): a is UsageAccount => a !== null),
    unsupportedProviders: Array.isArray(body.unsupportedProviders)
      ? body.unsupportedProviders.filter((p): p is string => typeof p === 'string').map(clean)
      : [],
  }

  if (isObj(body.cache) && typeof body.cache.updatedAt === 'string') {
    doc.updatedAt = body.cache.updatedAt
    doc.stale = body.cache.stale === true
  }

  return doc
}

export async function fetchUsage(origin: string, apiKey: string): Promise<UsageDocument> {
  const resp = await fetch(new URL(USAGE_PATH, origin), {
    headers: { 'Authorization': `Bearer ${apiKey}`, 'X-Pi-Contract': '2', 'Accept': 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  if (!resp.ok)
    throw new Error(`pi-bridge usage returned ${resp.status}`)

  const doc = sanitizeUsageDocument(await resp.json())

  if (!doc)
    throw new Error('pi-bridge usage returned unexpected payload shape')

  return doc
}

// A thrown message may contain the endpoint, the key or a server response: show only known causes.
function fetchFailure(e: unknown): string {
  const msg = e instanceof Error
    ? `${e.name} ${e.message}`
    : ''

  const http = msg.match(/\breturned ([1-5]\d\d)\b/)

  if (http) {
    return http[1] === '404'
      ? 'HTTP 404. Is pi-bridge installed in CLIProxyAPI?'
      : `HTTP ${http[1]}.`
  }

  if (/timeout|timed out/i.test(msg))
    return 'the request timed out.'

  if (/ECONNREFUSED/i.test(msg))
    return 'the connection was refused.'

  if (/unexpected payload|JSON/i.test(msg))
    return 'pi-bridge sent a response this version cannot read.'

  return 'CLIProxyAPI did not answer.'
}

// Upstream account errors can include credentials.
function safeError(error: string): string {
  return clean(error)
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 [redacted]')
    .replace(/([\w-]*(?:key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,;&"']+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
}

// --------------------------------------------------------------------------- formatting

const MINUTE_MS = 60_000
const MINUTES_PER_DAY = 24 * 60

/** `h:mm` under a day, `NdNh` from a day up; rounds down so a reset never comes earlier than shown. */
export function formatDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0
    ? Math.floor(ms / MINUTE_MS)
    : 0

  if (total < MINUTES_PER_DAY)
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`

  return `${Math.floor(total / MINUTES_PER_DAY)}d${Math.floor((total % MINUTES_PER_DAY) / 60)}h`
}

/** One decimal, truncated so the digits never disagree with the colour: 1.49 reads 1.4x. */
export function formatMultiplier(m: number): string {
  const x = Number.isFinite(m)
    ? Math.max(0, m)
    : 0

  let v = Math.floor(x * 10 + 1e-9) / 10

  if (x < 1.0)
    v = Math.min(v, 0.9)
  else if (x < 1.5)
    v = Math.min(v, 1.4)

  return `${v.toFixed(1)}x`
}

const WEEKDAYS = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
]

/** Local `14:20` within 24 hours, `Tue 14:20` further out. */
function formatClock(t: number, now: number): string {
  const d = new Date(t)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

  return t - now < MINUTES_PER_DAY * MINUTE_MS
    ? hm
    : `${WEEKDAYS[d.getDay()]} ${hm}`
}

function formatAgo(iso: string | null, now: number): string {
  const t = iso
    ? Date.parse(iso)
    : Number.NaN

  if (!Number.isFinite(t))
    return 'never'

  const m = Math.floor((now - t) / MINUTE_MS)

  if (m < 1)
    return 'now'

  if (m < 60)
    return `${m}m ago`

  if (m < MINUTES_PER_DAY)
    return `${Math.floor(m / 60)}h ago`

  return `${Math.floor(m / MINUTES_PER_DAY)}d ago`
}

const clamp = (f: number) => Math.max(0, Math.min(1, f))
const padEnd = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - visibleWidth(s)))
const padStart = (s: string, w: number) => ' '.repeat(Math.max(0, w - visibleWidth(s))) + s
const clip = (s: string, w: number) => truncateToWidth(s, Math.max(1, w), '…')

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1
    ? ''
    : 's'}`
}

// --------------------------------------------------------------------------- model

type Paint = Pick<Theme, 'fg' | 'bold'>
type State = 'ready' | 'out' | 'unavailable' | 'unknown' | 'nodata' | 'disabled'

const STATES: State[] = [
  'ready',
  'out',
  'unavailable',
  'unknown',
  'nodata',
  'disabled',
]

interface Window extends UsageGroup {
  /** Column name: `5h`, `7d`, or the model a window is scoped to, such as `Fable`. */
  short: string
  pct: number
  /** Reset time in ms, NaN when pi-bridge sent none (a 5h window nobody has started). */
  resetAt: number
}

interface AccountView {
  account: UsageAccount
  state: State
  windows: Window[]
  /** When every empty window has reset. */
  backAt?: number
}

export interface ProviderView {
  provider: string
  accounts: AccountView[]
  /** Window names in first-seen order. */
  columns: string[]
}

function shortLabel(label: string): string {
  const period = label.match(/^(\d+[hdw])\s+(session|weekly|window)$/i)
  return period
    ? period[1]!
    : label.replace(/^\d+[hdw]\s+/, '') || label
}

function describe(account: UsageAccount): AccountView {
  const windows = (account.supported && !account.error
    ? (account.groups ?? [])
    : []).map(g => ({
    ...g,
    short: shortLabel(g.label),
    pct: Math.round(clamp(g.remainingFraction) * 100),
    resetAt: g.resetTime
      ? Date.parse(g.resetTime)
      : Number.NaN,
  }))

  const empty = windows.filter(w => w.pct === 0)

  // CLIProxyAPI marks an account unavailable once it hits a limit, so an empty window explains it.
  // `error` means pi-bridge could not read the quota, not that the account is broken.
  const state: State = account.disabled
    ? 'disabled'
    : empty.length
      ? 'out'
      : account.error
        ? 'unknown'
        : account.unavailable || (account.status && account.status !== 'active')
          ? 'unavailable'
          : windows.length
            ? 'ready'
            : account.supported
              ? 'unknown'
              : 'nodata'

  const backAt = empty.length
    ? Math.max(...empty.map(w => w.resetAt))
    : Number.NaN

  return {
    account,
    state,
    windows,
    backAt: Number.isFinite(backAt)
      ? backAt
      : undefined,
  }
}

/** Accounts grouped by provider; `first` goes on top, the rest alphabetically. */
export function buildModel(doc: UsageDocument, first?: string | null): ProviderView[] {
  const byProvider = new Map<string, AccountView[]>()

  for (const a of doc.accounts) {
    byProvider.set(a.provider, [
      ...(byProvider.get(a.provider) ?? []),
      describe(a),
    ])
  }

  const names = [
    ...byProvider.keys(),
  ].sort((a, b) => Number(b === first) - Number(a === first) || a.localeCompare(b))

  return names.map((provider) => {
    const accounts = byProvider.get(provider)!.sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state))
    return {
      provider,
      accounts,
      columns: [
        ...new Set(accounts.flatMap(a => a.windows.map(w => w.short))),
      ],
    }
  })
}

// --------------------------------------------------------------------------- pieces

function tone(f: number): ThemeColor {
  if (Math.round(clamp(f) * 100) === 0 || f < 0.15)
    return 'error'
  return f < 0.4
    ? 'warning'
    : 'success'
}

const GLYPH: Record<State, [string, ThemeColor]> = {
  ready: ['●', 'success'],
  out: ['●', 'error'],
  unavailable: ['▲', 'warning'],
  unknown: ['?', 'warning'],
  nodata: ['·', 'dim'],
  disabled: ['○', 'dim'],
}

const glyph = (p: Paint, s: State) => p.fg(GLYPH[s][1], GLYPH[s][0])

function labelWidth(model: ProviderView[]) {
  return Math.min(26, Math.max(7, ...model.flatMap(pv => pv.accounts.map(a => visibleWidth(a.account.label)))))
}

function accountLabel(p: Paint, a: AccountView, w: number) {
  const label = padEnd(clip(a.account.label, w), w)
  return a.state === 'ready'
    ? p.fg('text', label)
    : p.fg('muted', label)
}

/** Thin line bar. */
function lineBar(p: Paint, f: number, width: number): string {
  const n = Math.round(clamp(f) * width)
  return p.fg(tone(f), '━'.repeat(n)) + p.fg('dim', '─'.repeat(width - n))
}

/** `2.1x`, coloured, when the current rate empties the window before it resets. */
function paceText(p: Paint, w: Window): string {
  const m = w.pace?.multiplier ?? 0
  return m > 1
    ? p.fg(m >= 1.5
        ? 'error'
        : 'warning', formatMultiplier(m))
    : ''
}

const noData = (pv: ProviderView) => pv.accounts.every(a => a.state === 'nodata')

function providerLine(p: Paint, pv: ProviderView, now: number): string {
  const name = p.bold(p.fg('accent', pv.provider))
  const total = plural(pv.accounts.length, 'account')

  if (noData(pv))
    return `${name}  ${p.fg('muted', `${total}. pi-bridge has no quota data for this provider.`)}`

  const count = (s: State) => pv.accounts.filter(a => a.state === s).length

  const parts = (
    [
      ['ready', 'muted', 'ready'],
      ['out', 'error', 'out of quota'],
      ['unavailable', 'warning', 'unavailable'],
      ['unknown', 'warning', 'with unknown quota'],
      ['disabled', 'muted', 'disabled'],
    ] as const
  )
    .filter(([s]) => count(s))
    .map(([s, color, label]) => p.fg(color, `${count(s)} ${label}`))

  const next = Math.min(...pv.accounts.map(a => a.backAt ?? Number.POSITIVE_INFINITY))

  const back = Number.isFinite(next)
    ? ` Next account back in ${formatDuration(next - now)}.`
    : ''

  return `${name}  ${p.fg('muted', `${total}: `)}${parts.join(p.fg('muted', ', '))}${p.fg('muted', `.${back}`)}`
}

/** Why an account has no quota bars. */
function problem(p: Paint, a: AccountView): string {
  if (a.state === 'nodata')
    return p.fg('dim', 'no quota data')

  if (a.state === 'disabled')
    return p.fg('dim', 'disabled')

  const why = a.account.error
    ? safeError(a.account.error)
    : 'no active quota windows'

  return `${p.fg('warning', 'quota unknown')}${p.fg('dim', `, ${why}`)}`
}

// --------------------------------------------------------------------------- table

/** One row per account, one column per window. */
export function renderTable(model: ProviderView[], p: Paint, width: number, now: number): string[] {
  const lines: string[] = []
  const labelW = labelWidth(model)

  for (const pv of model) {
    if (lines.length)
      lines.push('')

    lines.push(providerLine(p, pv, now))

    if (noData(pv))
      continue

    const used = pv.accounts.map(a => formatAgo(a.account.lastRequestAt, now))
    const usedW = Math.max(9, ...used.map(u => u.length))

    const paced = pv.columns.map(c =>
      pv.accounts.some(a => a.windows.some(w => w.short === c && paceText(p, w))),
    )

    const resetW = paced.map(has => (has ? 11 : 5))
    const fixed = 4 + labelW + pv.columns.length * 9 + resetW.reduce((s, n) => s + n, 0)
    const barFor = (tail: number) => Math.floor((width - fixed - tail) / Math.max(1, pv.columns.length))
    const showUsed = barFor(usedW + 3) >= 6

    const barW = Math.max(3, Math.min(16, barFor(showUsed
      ? usedW + 3
      : 0)))

    const cellW = resetW.map(r => barW + 6 + r)

    const header
      = padEnd('', 4 + labelW)
        + pv.columns.map((c, i) => `   ${padEnd(c, cellW[i]!)}`).join('')
        + (showUsed
          ? `   ${'last used'}`
          : '')

    lines.push(p.fg('dim', header))

    pv.accounts.forEach((a, row) => {
      let line = `  ${glyph(p, a.state)} ${accountLabel(p, a, labelW)}`

      if (!a.windows.length) {
        lines.push(`${line}   ${clip(problem(p, a), width - visibleWidth(line) - 3)}`)
        return
      }

      pv.columns.forEach((c, i) => {
        const w = a.windows.find(x => x.short === c)

        if (!w) {
          line += ' '.repeat(3 + cellW[i]!)
          return
        }

        const reset = Number.isFinite(w.resetAt)
          ? formatDuration(w.resetAt - now)
          : ''

        const pace = paceText(p, w)

        const tail = `${p.fg(w.pct === 0
          ? 'error'
          : 'dim', reset)}${pace
          ? ` ${pace}`
          : ''}`

        line += `   ${lineBar(p, w.remainingFraction, barW)} ${p.fg(tone(w.remainingFraction), padStart(`${w.pct}%`, 4))} ${padEnd(tail, resetW[i]!)}`
      })

      if (showUsed)
        line += `   ${p.fg('dim', used[row]!)}`

      lines.push(line)
    })
  }

  return lines
}

// --------------------------------------------------------------------------- overlay

/** Usage provider of a model id: every model sits under one Pi provider here. */
function usageProviderOf(modelId = '') {
  return /claude/i.test(modelId)
    ? 'claude'
    : /gpt|codex/i.test(modelId)
      ? 'codex'
      : null
}

interface OverlayDeps {
  tui: { requestRender: () => void, terminal: { rows: number } }
  theme: Paint
  isCancel: (data: string) => boolean
  done: () => void
  load: () => Promise<UsageDocument>
  firstProvider: string | null
}

export function createUsageOverlay(deps: OverlayDeps) {
  const { tui, theme: p } = deps
  let doc: UsageDocument | null = null
  let loading = false
  let error = ''
  let offset = 0
  let visible = 10
  let generation = 0

  function load(): void {
    const request = ++generation

    loading = true

    deps.load().then(
      (d) => {
        if (request !== generation)
          return

        doc = d
        error = ''
        loading = false
        tui.requestRender()
      },
      (e: unknown) => {
        if (request !== generation)
          return

        error = fetchFailure(e)
        loading = false
        tui.requestRender()
      },
    )
  }

  function body(width: number): string[] {
    const lines = error
      ? [p.fg('error', `Could not load quota: ${error}`) + p.fg('dim', ' Press r to retry.')]
      : []

    if (!doc) {
      return lines.length
        ? lines
        : [
            p.fg('dim', 'Loading quota from pi-bridge.'),
          ]
    }

    if (error)
      lines.push('')

    if (!doc.accounts.length) {
      return [
        ...lines,
        p.fg('dim', 'pi-bridge returned no accounts.'),
      ]
    }

    lines.push(...renderTable(buildModel(doc, deps.firstProvider), p, width, Date.now()))
    const known = new Set(doc.accounts.map(a => a.provider))
    const missing = doc.unsupportedProviders.filter(name => !known.has(name))

    if (missing.length)
      lines.push('', p.fg('dim', `pi-bridge has no quota data for ${missing.join(', ')}.`))

    return lines
  }

  /** A border line with text on the left and right. */
  function edge(left: string, right: string, width: number, [a, b]: [string, string]): string {
    let l = left
      ? ` ${left} `
      : ''

    let r = right
      ? ` ${right} `
      : ''

    if (4 + visibleWidth(l) + visibleWidth(r) > width)
      r = ''

    l = truncateToWidth(l, Math.max(0, width - 4), '')
    const fill = '─'.repeat(Math.max(0, width - 4 - visibleWidth(l) - visibleWidth(r)))

    return `${p.fg('borderAccent', `${a}─`)}${l}${p.fg('borderAccent', fill)}${r}${p.fg('borderAccent', `─${b}`)}`
  }

  load()

  return {
    render(width: number): string[] {
      const inner = Math.max(1, width - 2)

      const lines = [
        '',
        ...body(Math.max(1, inner - 2)).map(l => ` ${l}`),
        '',
      ]

      visible = Math.min(lines.length, Math.max(3, Math.floor(tui.terminal.rows * 0.9) - 2))
      offset = Math.max(0, Math.min(offset, lines.length - visible))
      const title = `${p.bold(p.fg('accent', '/cliproxyapi'))} ${p.fg('dim', 'fork by @sunebi')}`
      const stamp = doc?.updatedAt ?? doc?.generatedAt

      const at = stamp
        ? Date.parse(stamp)
        : Number.NaN

      const status = loading
        ? 'updating'
        : Number.isFinite(at)
          ? `updated ${formatClock(at, Date.now())}${doc?.stale ? ', stale' : ''}`
          : ''

      const key = (k: string, label: string) => `${p.fg('accent', k)} ${p.fg('dim', label)}`

      const hints = [
        ...(lines.length > visible
          ? [
              key('↑↓', 'scroll'),
            ]
          : []),
        key('r', 'refresh'),
        key('q', 'close'),
      ].join('  ')

      const position = lines.length > visible
        ? `${offset + visible}/${lines.length}`
        : ''

      const side = p.fg('borderAccent', '│')

      return [
        edge(title, p.fg('dim', status), width, ['╭', '╮']),
        ...lines.slice(offset, offset + visible).map(l => `${side}${truncateToWidth(l, inner, '', true)}${side}`),
        edge(hints, p.fg('dim', position), width, ['╰', '╯']),
      ]
    },
    handleInput(data: string): void {
      const page = Math.max(1, visible - 2)

      if (matchesKey(data, 'q') || deps.isCancel(data)) {
        deps.done()
        return
      }

      if (matchesKey(data, 'r'))
        load()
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
            load: () => fetchUsage(origin, connection.apiKey),
            firstProvider: usageProviderOf(ctx.model?.id),
          }),
        {
          overlay: true,
          overlayOptions: { width: 124, maxHeight: '94%', margin: 1 },
        },
      )
    },
  })
}
