import type { SimpleStreamOptions, StreamFunction } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import type { ProactiveCompactionController } from '../auto-compact.ts'
import type { CliproxyCodexStreams, CliproxyCodexStreamSimple } from '../codex/load.ts'
import type { FastModeController } from '../fast.ts'
import { loadCliproxyCodexStreams, wrapStreamForServiceTier } from '../codex/load.ts'
import { CLIPROXYAPI_CODEX_API } from '../codex/patch.ts'
import { errorMessage, logWarn, resolveSessionId } from '../utils.ts'

const COMPAT_COORDINATOR_KEY = Symbol.for('@sunebi/pi-cliproxyapi/compat-coordinator')
export const COMPAT_SOURCE_ID = '@sunebi/pi-cliproxyapi'

interface CompatRegistrationEntry {
  instanceId: string
  providerId: string
  rawStream: CliproxyCodexStreamSimple
  rawStreamSimple: CliproxyCodexStreamSimple
}

interface CompatCoordinator {
  stack: CompatRegistrationEntry[]
}

function getCompatCoordinator(): CompatCoordinator {
  const globalState: typeof globalThis & { [COMPAT_COORDINATOR_KEY]?: CompatCoordinator } = globalThis

  globalState[COMPAT_COORDINATOR_KEY] ??= { stack: [] }

  return globalState[COMPAT_COORDINATOR_KEY]
}

export function resetCompatCoordinator(): void {
  const coordinator = getCompatCoordinator()
  coordinator.stack = []
}

function findActiveCompatEntry(
  stack: CompatRegistrationEntry[],
  providerId: string,
): CompatRegistrationEntry | undefined {
  return stack.findLast(entry => entry.providerId === providerId)
}

/**
 * Lets pi-ai's compat API reach this provider. Every loaded instance of the extension
 * pushes an entry, and calls go to the newest one of the requested provider.
 */
async function registerCompatApiProvider(pi: ExtensionAPI, providerId: string, streams: CliproxyCodexStreams): Promise<void> {
  try {
    const { registerApiProvider, unregisterApiProviders } = await import('@earendil-works/pi-ai/compat')

    const coordinator = getCompatCoordinator()
    const instanceId = `${providerId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    const entry: CompatRegistrationEntry = {
      instanceId,
      providerId,
      rawStream: streams.rawStream,
      rawStreamSimple: streams.rawStreamSimple,
    }

    coordinator.stack.push(entry)

    // Compat calls use only per-request options, never the foreground speed preference.
    const createCompatDispatch = (method: 'stream' | 'streamSimple') =>
      wrapStreamForServiceTier(
        (model, context, options) => {
          const active = findActiveCompatEntry(coordinator.stack, model.provider)

          if (!active) {
            throw new Error(
              `No active provider ${method} handler registered for provider: ${model.provider} (api: ${CLIPROXYAPI_CODEX_API})`,
            )
          }

          const handler = method === 'stream'
            ? 'rawStream'
            : 'rawStreamSimple'

          return active[handler](model, context, options)
        },
        (_model, options) => {
          const explicit = options as { serviceTier?: string, fast?: boolean } | undefined
          const tier = explicit?.serviceTier

          if (tier === 'ultrafast' || tier === 'priority')
            return tier

          return explicit?.fast === true
            ? 'priority'
            : undefined
        },
      )

    unregisterApiProviders(COMPAT_SOURCE_ID)

    registerApiProvider(
      {
        api: CLIPROXYAPI_CODEX_API,
        stream: createCompatDispatch('stream') as StreamFunction<typeof CLIPROXYAPI_CODEX_API>,
        streamSimple: createCompatDispatch('streamSimple') as StreamFunction<typeof CLIPROXYAPI_CODEX_API, SimpleStreamOptions>,
      },
      COMPAT_SOURCE_ID,
    )

    pi.on('session_shutdown', () => {
      const index = coordinator.stack.findIndex(item => item.instanceId === instanceId)

      if (index !== -1)
        coordinator.stack.splice(index, 1)

      if (coordinator.stack.length === 0)
        unregisterApiProviders(COMPAT_SOURCE_ID)
    })
  }
  catch (error) {
    logWarn(`failed to register compat API provider: ${errorMessage(error)}`)
  }
}

/** The patched Codex stream of the provider, or a stream that explains why it failed to load. */
export async function loadProviderStream(
  pi: ExtensionAPI,
  providerId: string,
  fastMode: FastModeController,
  compaction: ProactiveCompactionController,
): Promise<CliproxyCodexStreamSimple> {
  try {
    const streams = await loadCliproxyCodexStreams([providerId, 'cliproxyapi'], {
      resolveServiceTier: model =>
        model.provider === providerId
          ? fastMode.getServiceTierFor(model.id)
          : undefined,
    })

    compaction.setCloseWebSocketSessions(streams.closeOpenAICodexWebSocketSessions)
    const streamSimple = compaction.wrapStreamSimple(streams.streamSimple)

    pi.on('session_shutdown', (_event, ctx) => {
      try {
        const sessionId = resolveSessionId(ctx)

        if (sessionId)
          streams.closeOpenAICodexWebSocketSessions(sessionId)
      }
      catch (error) {
        logWarn(`failed to close Codex WebSocket sessions on shutdown: ${errorMessage(error)}`)
      }
    })

    await registerCompatApiProvider(pi, providerId, streams)

    return streamSimple
  }
  catch (error) {
    const message = errorMessage(error)

    logWarn(`failed to load patched codex protocol: ${message}`)

    return () => {
      throw new Error(`Codex protocol stream is unavailable for provider: ${providerId} (api: ${CLIPROXYAPI_CODEX_API}): ${message}`)
    }
  }
}
