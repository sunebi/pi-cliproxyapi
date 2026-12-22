import type { QuotaWindow, UsageAccount, UsageDocument } from '../../src/usage/bridge.ts'
import type { UsageTheme } from '../../src/usage/table.ts'

export const NOW = Date.parse('2026-12-21T12:00:00Z')
export const HOUR = 3_600_000

/** Leaves text uncolored, so tests can compare plain strings. */
export const plainTheme: UsageTheme = {
  fg: (_color, text) => text,
  bold: text => text,
}

export function quotaWindow(label: string, remainingFraction: number, extra: Partial<QuotaWindow> = {}): QuotaWindow {
  return { label, remainingFraction, ...extra }
}

export function usageAccount(extra: Partial<Omit<UsageAccount, 'windows'>> = {}, windows: QuotaWindow[] = []): UsageAccount {
  return {
    provider: 'claude',
    label: 'a@example.com',
    status: 'active',
    disabled: false,
    unavailable: false,
    supported: true,
    windows,
    ...extra,
  }
}

export function usageDocument(accounts: UsageAccount[], extra: Partial<UsageDocument> = {}): UsageDocument {
  return {
    accounts,
    unsupportedProviders: [],
    stale: false,
    ...extra,
  }
}
