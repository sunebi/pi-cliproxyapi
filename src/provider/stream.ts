import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import type { ProactiveCompactionController } from '../auto-compact.ts'
import type { CliproxyCodexStreamSimple } from '../codex/types.ts'
import type { FastModeController } from '../fast.ts'
import { CLIPROXYAPI_CODEX_API } from '../codex/constants.ts'
import { loadCliproxyCodexStreams } from '../codex/load.ts'
import { logWarn } from '../log.ts'
import { errorMessage, resolveSessionId } from '../utils.ts'
import { registerCompatApiProvider } from './compat.ts'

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
