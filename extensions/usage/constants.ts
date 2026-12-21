import type { ThemeColor } from '@earendil-works/pi-coding-agent'
import type { OverlayOptions } from '@earendil-works/pi-tui'

import type { AccountState } from './types.ts'

export const USAGE_PATH = '/v0/resource/plugins/pi-bridge/usage'
/** pi-bridge response contract this client reads. */
export const BRIDGE_CONTRACT = '2'
export const REQUEST_TIMEOUT_MS = 15_000

export const MINUTE_MS = 60_000
export const MINUTES_PER_DAY = 24 * 60

/** Remaining quota below which a window turns yellow, and red. */
export const LOW_QUOTA = 0.4
export const CRITICAL_QUOTA = 0.15
/** Pace above which a window runs out before it resets, and from which it turns red. */
export const PACE_WARNING = 1
export const PACE_CRITICAL = 1.5

/** Order of accounts within a provider, usable first. */
export const STATE_ORDER: AccountState[] = [
  'ready',
  'out',
  'unavailable',
  'unknown',
  'nodata',
  'disabled',
]

export const STATE_ICONS: Record<AccountState, [icon: string, color: ThemeColor]> = {
  ready: ['●', 'success'],
  out: ['●', 'error'],
  unavailable: ['▲', 'warning'],
  unknown: ['?', 'warning'],
  nodata: ['·', 'dim'],
  disabled: ['○', 'dim'],
}

/** How the provider line counts accounts. Accounts without quota data are not counted. */
export const STATE_SUMMARIES: Array<[state: AccountState, label: string, color: ThemeColor]> = [
  ['ready', 'ready', 'muted'],
  ['out', 'out of quota', 'error'],
  ['unavailable', 'unavailable', 'warning'],
  ['unknown', 'with unknown quota', 'warning'],
  ['disabled', 'disabled', 'muted'],
]

/** Table widths in terminal cells. */
export const TABLE_LAYOUT = {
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

export const OVERLAY_OPTIONS: OverlayOptions = { width: 124, maxHeight: '94%', margin: 1 }
/** Share of the terminal height for the overlay body, borders aside. */
export const BODY_HEIGHT_SHARE = 0.9
