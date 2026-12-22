import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

const MINUTE_MS = 60_000
const MINUTES_PER_DAY = 24 * 60

/** Pace above which a window runs out before it resets, and from which it turns red. */
export const PACE_WARNING = 1
export const PACE_CRITICAL = 1.5

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** Local `14:20`. */
export function formatTime(time: number): string {
  return TIME_FORMAT.format(time)
}

/** `h:mm` under a day, `NdNh` from a day. Rounds down, so a reset never comes before the time shown. */
export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS))

  if (minutes < MINUTES_PER_DAY)
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`

  return `${Math.floor(minutes / MINUTES_PER_DAY)}d${Math.floor((minutes % MINUTES_PER_DAY) / 60)}h`
}

/** `2.1x`. Rounds down, so a yellow pace never reads as the red threshold. */
export function formatMultiplier(multiplier: number): string {
  // The epsilon keeps 2.3 from flooring to 2.2 through binary representation.
  const rounded = Math.floor(multiplier * 10 + 1e-9) / 10

  if (multiplier < PACE_CRITICAL)
    return `${Math.min(rounded, PACE_CRITICAL - 0.1).toFixed(1)}x`

  return `${rounded.toFixed(1)}x`
}

export function formatAgo(time: number | undefined, now: number): string {
  if (time === undefined)
    return 'never'

  const minutes = Math.floor((now - time) / MINUTE_MS)

  if (minutes < 1)
    return 'now'

  if (minutes < 60)
    return `${minutes}m ago`

  if (minutes < MINUTES_PER_DAY)
    return `${Math.floor(minutes / 60)}h ago`

  return `${Math.floor(minutes / MINUTES_PER_DAY)}d ago`
}

export function plural(count: number, word: string): string {
  if (count === 1)
    return `1 ${word}`

  return `${count} ${word}s`
}

/** Widths count terminal cells, which colors and wide characters throw off for String#padEnd. */
export function padEnd(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleWidth(text)))
}

export function padStart(text: string, width: number): string {
  return ' '.repeat(Math.max(0, width - visibleWidth(text))) + text
}

export function clip(text: string, width: number): string {
  return truncateToWidth(text, Math.max(1, width), '…')
}
