import { stripVTControlCharacters } from 'node:util'

import { asRecord, finiteNumber } from '../utils.ts'

const USAGE_PATH = '/v0/resource/plugins/pi-bridge/usage'
/** pi-bridge response contract this client reads. */
const BRIDGE_CONTRACT = '2'
const REQUEST_TIMEOUT_MS = 15_000

/** A pi-bridge usage document after validation. */
export interface UsageDocument {
  accounts: UsageAccount[]
  /** Providers pi-bridge cannot read quota for. */
  unsupportedProviders: string[]
  /** When pi-bridge last polled the providers. */
  updatedAt?: number
  stale: boolean
}

export interface UsageAccount {
  provider: string
  label: string
  status: string
  disabled: boolean
  unavailable: boolean
  /** pi-bridge can read quota for this provider. */
  supported: boolean
  /** Why pi-bridge could not read the quota, with credentials redacted. */
  error?: string
  lastUsedAt?: number
  windows: QuotaWindow[]
}

/** One quota window, such as 5h or 7d. pi-bridge calls it a group. */
export interface QuotaWindow {
  label: string
  remainingFraction: number
  resetAt?: number
  /** Burn rate divided by the rate that lasts until the reset. */
  paceMultiplier?: number
}

// pi-bridge text ends up in the terminal, so control characters go here, once.
function asText(value: unknown): string | undefined {
  if (typeof value === 'string')
    return stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ')

  return undefined
}

function asTime(value: unknown): number | undefined {
  if (typeof value === 'string')
    return finiteNumber(Date.parse(value))

  return undefined
}

// pi-bridge passes upstream errors through, and they can contain credentials.
function redactSecrets(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 [redacted]')
    .replace(/([\w-]*(?:key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,;&"']+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
}

function parseWindow(value: unknown): QuotaWindow | undefined {
  const group = asRecord(value)
  const id = asText(group?.id)
  const remainingFraction = finiteNumber(group?.remainingFraction)

  if (!group || !id || remainingFraction === undefined)
    return undefined

  return {
    label: asText(group.label) || id,
    remainingFraction,
    resetAt: asTime(group.resetTime),
    paceMultiplier: finiteNumber(asRecord(group.pace)?.multiplier),
  }
}

function parseAccount(value: unknown): UsageAccount | undefined {
  const entry = asRecord(value)
  const provider = asText(entry?.provider)

  if (!entry || !provider)
    return undefined

  const error = asText(entry.error)

  return {
    provider,
    // An empty name falls through to the next one.
    label: asText(entry.label) || asText(entry.account) || asText(entry.authIndex) || provider,
    status: asText(entry.status) ?? '',
    disabled: entry.disabled === true,
    unavailable: entry.unavailable === true,
    supported: entry.supported === true,
    error: error && redactSecrets(error),
    lastUsedAt: asTime(entry.lastRequestAt),
    windows: Array.isArray(entry.groups)
      ? entry.groups.flatMap(group => parseWindow(group) ?? [])
      : [],
  }
}

/** A validated usage document, or `undefined` when pi-bridge sent something else. */
export function parseUsageDocument(body: unknown): UsageDocument | undefined {
  const payload = asRecord(body)

  if (payload?.schemaVersion !== 1 || !Array.isArray(payload.accounts))
    return undefined

  const cache = asRecord(payload.cache)

  return {
    accounts: payload.accounts.flatMap(account => parseAccount(account) ?? []),
    unsupportedProviders: Array.isArray(payload.unsupportedProviders)
      ? payload.unsupportedProviders.flatMap(name => asText(name) ?? [])
      : [],
    updatedAt: asTime(cache?.updatedAt) ?? asTime(payload.generatedAt),
    stale: cache?.stale === true,
  }
}

export async function fetchUsage(origin: string, apiKey: string, signal: AbortSignal): Promise<UsageDocument> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)

  const response = await fetch(new URL(USAGE_PATH, origin), {
    headers: { 'Authorization': `Bearer ${apiKey}`, 'X-Pi-Contract': BRIDGE_CONTRACT, 'Accept': 'application/json' },
    signal: AbortSignal.any([signal, timeout]),
  })

  if (!response.ok)
    throw new Error(`pi-bridge usage returned ${response.status}`)

  const usage = parseUsageDocument(await response.json())

  if (!usage)
    throw new Error('pi-bridge usage returned unexpected payload shape')

  return usage
}

// fetch puts the reason, such as ECONNREFUSED, into `cause`.
function errorText(error: unknown): string {
  if (!(error instanceof Error))
    return ''

  return `${error.name} ${error.message} ${errorText(error.cause)}`
}

/** Why loading failed, from known causes only: a message can contain the endpoint, the key or a server response. */
export function describeFailure(error: unknown): string {
  const text = errorText(error)
  const status = /\breturned ([1-5]\d\d)\b/.exec(text)?.[1]

  if (status === '404')
    return 'HTTP 404. Is pi-bridge installed in CLIProxyAPI?'

  if (status)
    return `HTTP ${status}.`

  if (/timeout|timed out/i.test(text))
    return 'the request timed out.'

  if (text.includes('ECONNREFUSED'))
    return 'the connection was refused.'

  if (/unexpected payload|JSON/i.test(text))
    return 'pi-bridge sent a response this version cannot read.'

  return 'CLIProxyAPI did not answer.'
}
