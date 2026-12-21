/**
 * Load a patched openai-codex-responses implementation for CLIProxyAPI.
 *
 * Differences from stock pi-ai:
 * - extractAccountId never throws; plain API keys are allowed
 * - chatgpt-account-id header is omitted when account id is unavailable
 * - provider id(s) are added to CODEX_TOOL_CALL_PROVIDERS for tool-call id handling
 * - model/message api id uses cliproxyapi-codex-responses
 * - GPT base instructions become the first developer input item
 *
 * The patched module is derived at runtime from the installed
 * @earendil-works/pi-ai openai-codex-responses implementation so we track
 * upstream protocol fixes without vendoring 1200+ lines.
 */

import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'

import type {
  CliproxyCodexStreamOptions,
  CliproxyCodexStreams,
  CliproxyCodexStreamSimple,
  CloseCodexWebSocketSessions,
} from './types.ts'

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { CLIPROXYAPI_CODEX_API } from './constants.ts'
import { resolveOriginalCodexModulePath } from './module-path.ts'
import { computePatchedModuleCachePath, patchCodexSource, writePatchedModuleCache } from './patch.ts'
import {
  hasNativeMidConvoEffort,
  reshapeConfigurationUpdates,
  sharedSupportsConfigurationUpdate,
} from './reasoning-effort.ts'
import { wrapStreamForServiceTier } from './service-tier.ts'
import { adaptContextForModule, moveGptInstructionsToInput, supportsTranscriptSource } from './transcript.ts'

export async function loadCliproxyCodexStreams(
  providerIds: string[] = ['cliproxyapi'],
  options: CliproxyCodexStreamOptions = {},
): Promise<CliproxyCodexStreams> {
  const originalPath = resolveOriginalCodexModulePath().path
  const originalSource = readFileSync(originalPath, 'utf8')

  // The shared converter only honors configurationUpdateEffort on pi >=1.3.0.
  // Gate the optional patch (and the compat flag below) on that capability so
  // older hosts keep the classic request-level effort instead of pinning it
  // to the baseline without carrying the real level.
  const sharedSource = (() => {
    for (const candidate of [
      join(dirname(originalPath), 'openai-responses-shared.js'),
      join(dirname(originalPath), 'api', 'openai-responses-shared.js'),
    ]) {
      try {
        if (existsSync(candidate)) {
          return readFileSync(candidate, 'utf8')
        }
      }
      catch {
        // try next
      }
    }
    return ''
  })()

  const supportsConfigurationUpdate = sharedSupportsConfigurationUpdate(sharedSource)
  const patched = patchCodexSource(originalSource, providerIds, { supportsConfigurationUpdate })

  const outPath = computePatchedModuleCachePath(originalPath, patched)
  const cacheDir = dirname(outPath)

  mkdirSync(cacheDir, { recursive: true })

  if (!existsSync(outPath)) {
    writePatchedModuleCache(outPath, patched, originalPath)
  }

  const mod = (await import(pathToFileURL(outPath).href)) as {
    streamSimple: CliproxyCodexStreamSimple
    stream: CliproxyCodexStreamSimple
    closeOpenAICodexWebSocketSessions?: CloseCodexWebSocketSessions
  }

  if (typeof mod.streamSimple !== 'function' || typeof mod.stream !== 'function') {
    throw new TypeError('patched openai-codex-responses module missing streamSimple/stream exports')
  }

  // Must come from the patched module: its WebSocket cache is a separate Map
  // from the stock @earendil-works/pi-ai openai-codex-responses instance.
  const closeOpenAICodexWebSocketSessions
    = typeof mod.closeOpenAICodexWebSocketSessions === 'function'
      ? mod.closeOpenAICodexWebSocketSessions
      : () => {
          console.warn(
            '[pi-cliproxyapi-provider] patched openai-codex-responses module is missing closeOpenAICodexWebSocketSessions export',
          )
        }

  const supportsTranscript = supportsTranscriptSource(originalSource)
  const adaptContext = (context: Context): Context => adaptContextForModule(context, supportsTranscript)

  const adaptModel = (model: Model<Api>): Model<Api> => {
    const compat = model.compat as unknown as { supportsMidConvoEffort?: boolean } | undefined

    if (supportsConfigurationUpdate || compat?.supportsMidConvoEffort !== true) {
      return model
    }

    return {
      ...model,
      compat: { ...compat, supportsMidConvoEffort: false },
    } as Model<Api>
  }

  // When the host adapter implements mid-convo effort natively, its placement
  // follows pi's converter layout; reshape payloads to the documented layout
  // in the wrapper instead of inside the patched module.
  const nativeMidConvoEffort = hasNativeMidConvoEffort(originalSource)

  const adaptOptions = (context: Context, streamOptions?: SimpleStreamOptions): SimpleStreamOptions => ({
    ...streamOptions,
    onPayload: async (payload, payloadModel) => {
      const builtInstructions
        = payload && typeof payload === 'object' && 'instructions' in payload
          ? payload.instructions
          : undefined

      const nextPayload = await streamOptions?.onPayload?.(payload, payloadModel)

      const effective = nextPayload === undefined
        ? payload
        : nextPayload

      if (!effective || typeof effective !== 'object' || Array.isArray(effective))
        return effective

      const body = effective as Record<string, unknown>

      // Prefix the final full body before either transport, including WebSocket delta detection.
      return moveGptInstructionsToInput(
        nativeMidConvoEffort
          ? reshapeConfigurationUpdates(body)
          : body,
        builtInstructions,
        supportsTranscript ? undefined : context,
      )
    },
  })

  const adaptedStreamSimple: CliproxyCodexStreamSimple = (model, context, streamOptions) =>
    mod.streamSimple(adaptModel(model), adaptContext(context), adaptOptions(context, streamOptions))

  const adaptedStream: CliproxyCodexStreamSimple = (model, context, streamOptions) =>
    mod.stream(adaptModel(model), adaptContext(context), adaptOptions(context, streamOptions))

  const streamSimple = wrapStreamForServiceTier(adaptedStreamSimple, options.resolveServiceTier)
  const stream = wrapStreamForServiceTier(adaptedStream, options.resolveServiceTier)

  return {
    api: CLIPROXYAPI_CODEX_API,
    streamSimple,
    stream,
    rawStreamSimple: adaptedStreamSimple,
    rawStream: adaptedStream,
    closeOpenAICodexWebSocketSessions,
  }
}
