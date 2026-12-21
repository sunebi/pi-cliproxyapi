import type { CliproxyCodexStreamSimple } from '../codex-stream.ts'

export interface RefreshResult {
  modelCount: number
  modelsUrl: string
  staleCount?: number
}

export interface RecoverySnapshot {
  action: () => Promise<unknown>
  attempt: number
  delayMs: number
}

export interface CompatRegistrationEntry {
  instanceId: string
  providerId: string
  rawStream: CliproxyCodexStreamSimple
  rawStreamSimple: CliproxyCodexStreamSimple
}

export interface CompatCoordinator {
  stack: CompatRegistrationEntry[]
}
