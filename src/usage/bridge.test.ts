import { afterEach, describe, expect, it, vi } from 'vitest'

import { describeFailure, fetchUsage, parseUsageDocument } from './bridge.ts'
import { HOUR, NOW } from './fixtures.ts'

const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString()

function bridgeAccount(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: 'claude',
    label: 'a@example.com',
    status: 'active',
    supported: true,
    groups: [],
    ...extra,
  }
}

function bridgeDocument(accounts: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    generatedAt: at(0),
    accounts,
    unsupportedProviders: [],
    ...extra,
  }
}

describe('parseUsageDocument', () => {
  it('reads accounts and quota windows from a pi-bridge document', () => {
    const body = bridgeDocument([
      bridgeAccount({
        lastRequestAt: at(-1),
        groups: [
          {
            id: 'five-hour',
            label: '5h Session',
            remainingFraction: 0.31,
            resetTime: at(4),
            pace: { multiplier: 2.1 },
          },
          { id: 'seven-day', label: '7d Weekly', remainingFraction: 0.81 },
        ],
      }),
    ], {
      unsupportedProviders: ['kimi-ai'],
    })

    expect(parseUsageDocument(body)).toEqual({
      accounts: [
        {
          provider: 'claude',
          label: 'a@example.com',
          status: 'active',
          disabled: false,
          unavailable: false,
          supported: true,
          lastUsedAt: NOW - HOUR,
          windows: [
            {
              label: '5h Session',
              remainingFraction: 0.31,
              resetAt: NOW + 4 * HOUR,
              paceMultiplier: 2.1,
            },
            { label: '7d Weekly', remainingFraction: 0.81 },
          ],
        },
      ],
      unsupportedProviders: ['kimi-ai'],
      updatedAt: NOW,
      stale: false,
    })
  })

  it('takes the update time from the pi-bridge cache', () => {
    const body = bridgeDocument([], {
      cache: {
        updatedAt: at(-2),
        stale: true,
      },
    })

    const usage = parseUsageDocument(body)

    expect(usage?.updatedAt).toBe(NOW - 2 * HOUR)
    expect(usage?.stale).toBe(true)
  })

  it.each([
    ['null', null],
    ['an array', []],
    [
      'another schema version',
      { schemaVersion: 2, accounts: [] },
    ],
    [
      'a document without accounts',
      { schemaVersion: 1 },
    ],
  ])('returns undefined for %s', (_name, body) => {
    expect(parseUsageDocument(body)).toBeUndefined()
  })

  it('skips accounts without a provider', () => {
    const body = bridgeDocument([
      bridgeAccount(),
      { label: 'no provider' },
      'not an object',
    ])

    expect(parseUsageDocument(body)?.accounts).toHaveLength(1)
  })

  it('skips windows without a numeric remaining fraction', () => {
    const groups = [
      { id: 'broken', remainingFraction: 'nope' },
      { id: 'five-hour', remainingFraction: 1 },
    ]

    const usage = parseUsageDocument(bridgeDocument([
      bridgeAccount({ groups }),
    ]))

    expect(usage?.accounts[0]?.windows).toEqual([
      { label: 'five-hour', remainingFraction: 1 },
    ])
  })

  it.each([
    [
      { label: '', account: 'account-name' },
      'account-name',
    ],
    [
      { label: undefined, authIndex: 'auth-index' },
      'auth-index',
    ],
    [
      { label: undefined },
      'claude',
    ],
  ])('labels an account by its first non-empty name: %o', (names, label) => {
    const usage = parseUsageDocument(bridgeDocument([
      bridgeAccount(names),
    ]))

    expect(usage?.accounts[0]?.label).toBe(label)
  })

  it('leaves out a reset time that is not a date', () => {
    const groups = [
      {
        id: 'five-hour',
        label: '5h Session',
        remainingFraction: 1,
        resetTime: 'soon',
      },
    ]

    const usage = parseUsageDocument(bridgeDocument([
      bridgeAccount({ groups }),
    ]))

    expect(usage?.accounts[0]?.windows[0]?.resetAt).toBeUndefined()
  })

  it('removes terminal control characters from text', () => {
    // Node versions disagree on a BEL right after an escape sequence, so the BEL comes first.
    const body = bridgeDocument([
      bridgeAccount({ label: 'a@example.com\u0007\u001B[31m' }),
    ])

    expect(parseUsageDocument(body)?.accounts[0]?.label).toBe('a@example.com ')
  })

  it.each([
    ['Authorization: Bearer sk-secret', 'Authorization: Bearer [redacted]'],
    ['api_key=sk-secret rejected', 'api_key=[redacted] rejected'],
    ['https://user:pass@proxy.example failed', 'https://[redacted]@proxy.example failed'],
  ])('redacts credentials in account errors: %s', (error, shown) => {
    const usage = parseUsageDocument(bridgeDocument([
      bridgeAccount({ error }),
    ]))

    expect(usage?.accounts[0]?.error).toBe(shown)
  })
})

describe('fetchUsage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('asks pi-bridge for usage with the API key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(bridgeDocument([])))

    await fetchUsage('https://proxy.example', 'key-123', new AbortController().signal)

    const [url, init] = fetchMock.mock.calls[0]!

    expect(String(url)).toBe('https://proxy.example/v0/resource/plugins/pi-bridge/usage')
    expect(init?.headers).toMatchObject({ 'Authorization': 'Bearer key-123', 'X-Pi-Contract': '2' })
  })

  it('returns the parsed document', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(bridgeDocument([
      bridgeAccount(),
    ])))

    const usage = await fetchUsage('https://proxy.example', 'key-123', new AbortController().signal)

    expect(usage.accounts.map(account => account.label)).toEqual(['a@example.com'])
  })

  it('passes cancellation on to the request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(bridgeDocument([])))
    const controller = new AbortController()

    controller.abort()

    await fetchUsage('https://proxy.example', 'key-123', controller.signal)

    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('rejects with the status when pi-bridge fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('not found', { status: 404 }))

    await expect(fetchUsage('https://proxy.example', 'key-123', new AbortController().signal))
      .rejects
      .toThrow('pi-bridge usage returned 404')
  })

  it('rejects a document it cannot read', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ schemaVersion: 2 }))

    await expect(fetchUsage('https://proxy.example', 'key-123', new AbortController().signal))
      .rejects
      .toThrow('unexpected payload shape')
  })
})

describe('describeFailure', () => {
  it.each([
    [
      'a missing pi-bridge',
      new Error('pi-bridge usage returned 404'),
      'HTTP 404. Is pi-bridge installed in CLIProxyAPI?',
    ],
    [
      'another HTTP status',
      new Error('pi-bridge usage returned 502'),
      'HTTP 502.',
    ],
    [
      'a timeout',
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      'the request timed out.',
    ],
    [
      'a refused connection',
      new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 127.0.0.1:8317'),
      }),
      'the connection was refused.',
    ],
    [
      'an unreadable body',
      new SyntaxError('Unexpected token < in JSON at position 0'),
      'pi-bridge sent a response this version cannot read.',
    ],
  ])('names %s', (_cause, error, description) => {
    expect(describeFailure(error)).toBe(description)
  })

  it('hides the text of an unknown error', () => {
    const error = new Error('POST https://user:sk-secret@proxy.example failed')

    expect(describeFailure(error)).toBe('CLIProxyAPI did not answer.')
  })
})
