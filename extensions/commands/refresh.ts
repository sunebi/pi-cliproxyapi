import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import type { ResolvedConnection } from '../config.ts'
import type { RefreshResult } from '../provider/types.ts'
import { resolveConnection } from '../config.ts'
import { errorMessage } from '../utils.ts'

export function registerRefreshCommand(options: {
  pi: ExtensionAPI
  agentDir: string
  providerId: string
  providerName: string
  /** `undefined` when a newer refresh took over, which needs no message. */
  onRefresh: (connection: ResolvedConnection) => Promise<RefreshResult | undefined>
}): void {
  const { pi, agentDir, providerId, providerName, onRefresh } = options

  pi.registerCommand('cliproxyapi-refresh', {
    description: 'Force refresh CLIProxyAPI models from the remote catalog.',
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify('Usage: /cliproxyapi-refresh', 'error')
        return
      }

      const connection = resolveConnection(agentDir, providerId)

      if (!connection) {
        ctx.ui.notify(
          `CLIProxyAPI is not configured. Use /login ${providerName} or /login ${providerId}.`,
          'error',
        )
        return
      }

      try {
        const result = await onRefresh(connection)

        if (!result)
          return

        const staleSuffix = result.staleCount
          ? ` (${result.staleCount} retained from cache)`
          : ''

        ctx.ui.notify(
          `Refreshed ${result.modelCount} CLIProxyAPI models${staleSuffix} from ${result.modelsUrl}.`,
          'info',
        )
      }
      catch (error) {
        ctx.ui.notify(`Failed to refresh CLIProxyAPI models: ${errorMessage(error)}`, 'error')
      }
    },
  })
}
