import { describe, expect, it } from 'vitest'

import { formatAgo, formatDuration, formatMultiplier, padEnd } from '../../extensions/usage/format.ts'
import { HOUR, NOW } from './fixtures.ts'

const MINUTE = 60_000

describe('formatDuration', () => {
  it.each([
    [4 * HOUR + 40 * MINUTE, '4:40'],
    [5 * MINUTE, '0:05'],
  ])('shows hours and minutes under a day: %i ms is %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text)
  })

  it.each([
    [24 * HOUR, '1d0h'],
    [52 * HOUR + 59 * MINUTE, '2d4h'],
  ])('shows days and hours from a day: %i ms is %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text)
  })

  it('rounds down to whole minutes', () => {
    expect(formatDuration(4 * HOUR + 40 * MINUTE + 59_000)).toBe('4:40')
  })

  it('shows 0:00 for a time that has passed', () => {
    expect(formatDuration(-MINUTE)).toBe('0:00')
  })
})

describe('formatMultiplier', () => {
  it.each([
    [2.19, '2.1x'],
    [2.3, '2.3x'],
  ])('rounds %d down to one decimal', (multiplier, text) => {
    expect(formatMultiplier(multiplier)).toBe(text)
  })

  it('shows 1.4x until the pace reaches the red threshold', () => {
    expect(formatMultiplier(1.4999999999)).toBe('1.4x')
    expect(formatMultiplier(1.5)).toBe('1.5x')
  })
})

describe('formatAgo', () => {
  it.each([
    [undefined, 'never'],
    [NOW - 30_000, 'now'],
    [NOW - 5 * MINUTE, '5m ago'],
    [NOW - 3 * HOUR, '3h ago'],
    [NOW - 50 * HOUR, '2d ago'],
  ])('describes %s as %s', (time, text) => {
    expect(formatAgo(time, NOW)).toBe(text)
  })
})

describe('padEnd', () => {
  it('pads by terminal cells, so wide characters line up', () => {
    expect(padEnd('名前', 6)).toBe('名前  ')
  })
})
