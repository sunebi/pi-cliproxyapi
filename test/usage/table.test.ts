import type { QuotaWindow, UsageAccount } from '../../src/usage/bridge.ts'
import type { AccountRow, ProviderGroup } from '../../src/usage/table.ts'

import { stripVTControlCharacters } from 'node:util'

import { describe, expect, it } from 'vitest'

import { groupByProvider, renderTable } from '../../src/usage/table.ts'
import { HOUR, NOW, plainTheme, quotaWindow, usageAccount, usageDocument } from './fixtures.ts'

const halfLeft = quotaWindow('5h Session', 0.5)
const noneLeft = quotaWindow('5h Session', 0)

function providersOf(accounts: UsageAccount[], first?: string): ProviderGroup[] {
  return groupByProvider(usageDocument(accounts), first)
}

/** The row of an account that is alone in the document. */
function rowOf(windows: QuotaWindow[], extra: Partial<UsageAccount> = {}): AccountRow | undefined {
  const account = usageAccount(extra, windows)
  return providersOf([account])[0]?.accounts[0]
}

function table(accounts: UsageAccount[], width = 124): string[] {
  return renderTable(providersOf(accounts, 'claude'), plainTheme, width, NOW)
}

describe('groupByProvider', () => {
  it('puts the provider of the current model first and sorts the rest by name', () => {
    const accounts = ['kimi-ai', 'claude', 'codex', 'gemini'].map(provider => usageAccount({ provider }))

    const names = providersOf(accounts, 'codex').map(provider => provider.name)

    expect(names).toEqual(['codex', 'claude', 'gemini', 'kimi-ai'])
  })

  it('lists usable accounts first', () => {
    const disabled = usageAccount({ label: 'disabled', disabled: true })
    const out = usageAccount({ label: 'out' }, [noneLeft])
    const ready = usageAccount({ label: 'ready' }, [halfLeft])

    const labels = providersOf([disabled, out, ready])[0]?.accounts.map(account => account.label)

    expect(labels).toEqual(['ready', 'out', 'disabled'])
  })

  it('collects window columns in first-seen order', () => {
    const session = quotaWindow('5h Session', 1)
    const weekly = quotaWindow('7d Weekly', 1)
    const fable = quotaWindow('7d Fable', 1)
    const first = usageAccount({}, [session, weekly])
    const second = usageAccount({}, [fable, session])

    expect(providersOf([first, second])[0]?.columns).toEqual(['5h', '7d', 'Fable'])
  })

  it.each([
    ['5h Session', '5h'],
    ['7d Weekly', '7d'],
    ['5h Window', '5h'],
    ['7d Fable', 'Fable'],
    ['30d Monthly', 'Monthly'],
    ['Daily', 'Daily'],
  ])('names the column of %s %s', (label, column) => {
    const account = usageAccount({}, [
      quotaWindow(label, 1),
    ])

    expect(providersOf([account])[0]?.columns).toEqual([column])
  })

  it('marks a disabled account disabled, whatever its quota', () => {
    expect(rowOf([noneLeft], { disabled: true })?.state).toBe('disabled')
  })

  it('marks an account out of quota when a window shows 0%', () => {
    const almostEmpty = quotaWindow('5h Session', 0.004)

    expect(rowOf([almostEmpty])?.state).toBe('out')
  })

  it('marks an account out of quota even when CLIProxyAPI marks it unavailable', () => {
    expect(rowOf([noneLeft], { unavailable: true })?.state).toBe('out')
  })

  it('marks the quota unknown when pi-bridge could not read it', () => {
    expect(rowOf([noneLeft], { error: 'boom' })?.state).toBe('unknown')
  })

  it('marks an account unavailable when CLIProxyAPI says so', () => {
    expect(rowOf([halfLeft], { unavailable: true })?.state).toBe('unavailable')
  })

  it('marks an account unavailable with a status other than active', () => {
    expect(rowOf([halfLeft], { status: 'cooldown' })?.state).toBe('unavailable')
  })

  it('marks an account with quota left ready', () => {
    expect(rowOf([halfLeft])?.state).toBe('ready')
  })

  it('marks the quota unknown when pi-bridge sent no windows', () => {
    expect(rowOf([])?.state).toBe('unknown')
  })

  it('marks an account of a provider without quota support as having no data', () => {
    expect(rowOf([], { supported: false })?.state).toBe('nodata')
  })

  it('ignores the windows of an account whose quota pi-bridge could not read', () => {
    expect(rowOf([halfLeft], { error: 'boom' })?.windows.size).toBe(0)
  })

  it('tells when the last empty window resets', () => {
    const session = quotaWindow('5h Session', 0, { resetAt: NOW + HOUR })
    const weekly = quotaWindow('7d Weekly', 0, { resetAt: NOW + 3 * HOUR })
    const fable = quotaWindow('7d Fable', 0.5, { resetAt: NOW + 9 * HOUR })

    expect(rowOf([session, weekly, fable])?.backAt).toBe(NOW + 3 * HOUR)
  })

  it('leaves the return time open when an empty window has no reset time', () => {
    const session = quotaWindow('5h Session', 0, { resetAt: NOW + HOUR })

    expect(rowOf([session, noneLeft])?.backAt).toBeUndefined()
  })
})

describe('renderTable', () => {
  const ready = usageAccount({ label: 'ready@example.com', lastUsedAt: NOW - 2 * 60_000 }, [
    quotaWindow('5h Session', 0.31, { resetAt: NOW + 4.67 * HOUR, paceMultiplier: 2.1 }),
    quotaWindow('7d Weekly', 0.81, { resetAt: NOW + 52 * HOUR }),
    quotaWindow('7d Fable', 0.97, { resetAt: NOW + 52 * HOUR }),
  ])

  const out = usageAccount({ label: 'out@example.com', lastUsedAt: NOW - 3 * HOUR }, [
    quotaWindow('5h Session', 1),
    quotaWindow('7d Weekly', 0, { resetAt: NOW + 52.2 * HOUR }),
  ])

  const codexError = usageAccount({ provider: 'codex', label: 'error@example.com', error: 'boom' })

  const codexBusy = usageAccount({ provider: 'codex', label: 'busy@example.com' }, [
    quotaWindow('5h Window', 0.7, { resetAt: NOW + 2 * HOUR }),
  ])

  const kimi = usageAccount({ provider: 'kimi-ai', label: 'kimi', supported: false })

  const accounts = [
    ready,
    out,
    codexError,
    codexBusy,
    kimi,
  ]

  it('draws a row per account and a column per quota window', () => {
    expect(table(accounts).join('\n')).toMatchSnapshot()
  })

  it('summarizes the accounts of a provider and the next return', () => {
    expect(table(accounts)[0]).toBe('claude  2 accounts: 1 ready, 1 out of quota. Next account back in 2d4h.')
  })

  it('shows the pace when quota runs out before the reset', () => {
    const row = table(accounts).find(line => line.includes('ready@example.com'))

    expect(row).toContain('31% 4:40 2.1x')
  })

  it('hides the pace at a rate that lasts until the reset', () => {
    const sustainable = quotaWindow('5h Session', 0.5, { resetAt: NOW + HOUR, paceMultiplier: 1 })
    const account = usageAccount({}, [sustainable])

    expect(table([account])[2]).not.toMatch(/\dx/)
  })

  it('explains why an account has no quota bars', () => {
    expect(table(accounts)).toContain('  ? error@example.com   quota unknown, boom')
  })

  it('says when pi-bridge has no quota data for a provider', () => {
    expect(table(accounts).at(-1)).toBe('kimi-ai  1 account. pi-bridge has no quota data for this provider.')
  })

  it('leaves out the header when no account of a provider has quota windows', () => {
    const account = usageAccount({ error: 'boom' })

    expect(table([account])).toEqual(['claude  1 account: 1 with unknown quota.', '  ? a@example.com   quota unknown, boom'])
  })

  it('drops the last used column before the bars get too narrow', () => {
    const header = (width: number): string | undefined => table(accounts, width)[1]

    expect(header(124)).toContain('last used')
    expect(header(70)).not.toContain('last used')
  })

  it('lines up the last used column after a reset time longer than usual', () => {
    const monthly = quotaWindow('30d Monthly', 0.5, { resetAt: NOW + 719 * HOUR })
    const account = usageAccount({}, [monthly])

    const [, header, row] = table([account])

    expect(row).toContain('29d23h')
    expect(row?.indexOf('never')).toBe(header?.indexOf('last used'))
  })

  it('cuts account labels longer than the label column', () => {
    const label = 'a.very.long.account.label@example.com'
    const account = usageAccount({ label }, [halfLeft])

    const row = stripVTControlCharacters(table([account])[2]!)

    expect(row).toContain('a.very.long.account.label…')
    expect(row).not.toContain(label)
  })
})
