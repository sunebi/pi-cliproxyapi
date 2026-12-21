import type { Theme } from '@earendil-works/pi-coding-agent'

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

export type AccountState = 'ready' | 'out' | 'unavailable' | 'unknown' | 'nodata' | 'disabled'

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
