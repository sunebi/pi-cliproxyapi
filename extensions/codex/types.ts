import type { Api, AssistantMessageEventStream, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'

import type { FastServiceTier } from '../fast.ts'
import type { CLIPROXYAPI_CODEX_API } from './constants.ts'

export type CliproxyCodexStreamSimple = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream

export type CloseCodexWebSocketSessions = (sessionId?: string) => void

export interface CliproxyCodexStreams {
  streamSimple: CliproxyCodexStreamSimple
  stream: CliproxyCodexStreamSimple
  rawStreamSimple: CliproxyCodexStreamSimple
  rawStream: CliproxyCodexStreamSimple
  api: typeof CLIPROXYAPI_CODEX_API
  closeOpenAICodexWebSocketSessions: CloseCodexWebSocketSessions
}

export interface CliproxyCodexStreamOptions {
  resolveServiceTier?: (model: Model<Api>) => FastServiceTier | undefined
}

export type PayloadHook = NonNullable<SimpleStreamOptions['onPayload']>

export interface TranscriptMessage {
  role?: string
  content?: unknown
  sections?: Record<string, string | null | undefined>
  toolsAdded?: unknown[]
  toolsRemoved?: Array<{ name: string }>
  [key: string]: unknown
}

export interface MidConvoModelLike {
  compat?: { supportsMidConvoEffort?: boolean }
  thinkingLevelMap?: Record<string, string | null | undefined>
}

export interface WireInputItemLike {
  type?: string
  role?: string
  reasoning?: { effort?: unknown }
}

export interface PatchCodexSourceOptions {
  /** Whether the shared converter honors configurationUpdateEffort (pi >=1.3.0). */
  supportsConfigurationUpdate?: boolean
}

export interface ResolveOriginalCodexModulePathOptions {
  /** Override `import.meta.resolve`. Throw to simulate a bundled host with no package graph. */
  resolveSpecifier?: (specifier: string) => string
  /** Override `process.argv[1]`. Pass a non-Node host path to skip createRequire success. */
  nodeEntry?: string | undefined
  /** Override `HOME` / `USERPROFILE` for well-known filesystem fallbacks. */
  homeDirectory?: string | undefined
}
