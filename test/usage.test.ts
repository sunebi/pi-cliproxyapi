import { stripVTControlCharacters } from 'node:util'

import { visibleWidth } from '@earendil-works/pi-tui'

import { describe, expect, it, vi } from 'vitest'

import {
  buildModel,
  createUsageOverlay,
  formatDuration,
  formatMultiplier,
  sanitizeUsageDocument,
} from '../extensions/usage.ts'

const NOW = Date.parse('2026-12-21T12:00:00Z')

const body = {
  schemaVersion: 1,
  generatedAt: '2026-12-21T11:59:00Z',
  cache: { updatedAt: '2026-12-21T11:59:00Z', stale: false, ttlMs: 120000 },
  accounts: [
    {
      provider: 'claude',
      label: 'out@example.com',
      status: 'error',
      unavailable: true,
      supported: true,
      groups: [
        { id: 'five-hour', label: '5h Session', remainingFraction: 1 },
        {
          id: 'seven-day',
          label: '7d Weekly',
          remainingFraction: 0,
          resetTime: '2026-12-23T16:00:00Z',
        },
      ],
    },
    {
      provider: 'claude',
      label: 'a@example.com\x1B[31m',
      status: 'active',
      supported: true,
      success: 1879,
      lastRequestAt: '2026-12-21T11:58:00Z',
      groups: [
        {
          id: 'five-hour',
          label: '5h Session',
          remainingFraction: 0.31,
          resetTime: '2026-12-21T16:40:00Z',
          pace: { multiplier: 2.1, burnPerHour: 0.2 },
        },
        {
          id: 'seven-day',
          label: '7d Weekly',
          remainingFraction: 0.81,
          resetTime: '2026-12-23T16:00:00Z',
        },
        {
          id: 'seven-day-fable',
          label: '7d Fable',
          remainingFraction: 0.97,
          resetTime: '2026-12-23T16:00:00Z',
        },
        { id: 'broken', remainingFraction: 'nope' },
      ],
    },
    {
      provider: 'codex',
      label: 'c',
      supported: true,
      error: 'Bearer sk-secret failed',
      groups: [],
    },
    {
      provider: 'kimi-ai',
      label: 'k',
      status: 'active',
      supported: false,
      groups: [],
    },
    { label: 'no provider' },
  ],
  unsupportedProviders: ['kimi-ai', 'gemini'],
}

const plain = {
  fg: (_: string, s: string) => s,
  bold: (s: string) => s,
}

describe('usage overlay', () => {
  it('sanitizes the bridge document', () => {
    expect(sanitizeUsageDocument({ schemaVersion: 2, accounts: [] })).toBeNull()
    const doc = sanitizeUsageDocument(body)!

    expect(doc.accounts.map(a => a.provider)).toEqual(['claude', 'claude', 'codex', 'kimi-ai'])
    expect(doc.accounts[1]!.label).toBe('a@example.com')
    expect(doc.accounts[1]!.groups!.map(g => g.id)).toEqual(['five-hour', 'seven-day', 'seven-day-fable'])
    expect(doc.updatedAt).toBe('2026-12-21T11:59:00Z')
  })

  it('derives account states, columns and when an empty account comes back', () => {
    const model = buildModel(sanitizeUsageDocument(body)!, 'codex')

    expect(model.map(p => p.provider)).toEqual(['codex', 'claude', 'kimi-ai'])
    const claude = model[1]!

    expect(claude.columns).toEqual(['5h', '7d', 'Fable'])
    expect(claude.accounts.map(a => a.state)).toEqual(['ready', 'out'])
    expect(claude.accounts[1]!.backAt).toBe(Date.parse('2026-12-23T16:00:00Z'))
    expect(model[0]!.accounts[0]!.state).toBe('unknown')
    expect(model[2]!.accounts[0]!.state).toBe('nodata')
  })

  it('draws the table inside the frame', async () => {
    vi.useFakeTimers({
      now: NOW,
      toFake: ['Date'],
    })
    try {
      const doc = sanitizeUsageDocument(body)!

      const overlay = createUsageOverlay({
        tui: {
          requestRender() {},
          terminal: { rows: 200 },
        },
        theme: plain,
        isCancel: () => false,
        done() {},
        load: async () => doc,
        firstProvider: 'claude',
      })

      await Promise.resolve()

      for (const width of [60, 90, 124]) {
        const lines = overlay.render(width)

        for (const line of lines) expect(visibleWidth(line)).toBe(width)
        const out = lines.map(l => stripVTControlCharacters(l)).join('\n')

        expect(out).toContain('/cliproxyapi fork by @sunebi')

        if (width === 124) {
          expect(out).toContain('2 accounts: 1 ready, 1 out of quota. Next account back in 2d4h.')
          expect(out).toContain('1 account: 1 with unknown quota.')
          expect(out).toContain('1 account. pi-bridge has no quota data for this provider.')
          expect(out).not.toContain('sk-secret')
          expect(out).toContain('pi-bridge has no quota data for gemini.')
          expect(out).toContain('31%')
        }
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('formats durations and multipliers', () => {
    expect(formatDuration(-1)).toBe('0:00')
    expect(formatDuration((4 * 60 + 40) * 60_000 + 59_000)).toBe('4:40')
    expect(formatDuration((2 * 24 + 4) * 3_600_000)).toBe('2d4h')
    expect(formatMultiplier(1.4999999)).toBe('1.4x')
  })
})
