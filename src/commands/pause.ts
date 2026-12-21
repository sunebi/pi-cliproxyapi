import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import type { PauseController } from '../pause.ts'
import { saveConfigFile } from '../config.ts'
import { waitForPauseToEnd } from '../pause.ts'
import { errorMessage } from '../utils.ts'

export function registerPauseCommands(options: {
  pi: ExtensionAPI
  agentDir: string
  pauseMode: PauseController
}): void {
  const { pi, agentDir, pauseMode } = options

  const setPause = async (
    enabled: boolean,
    commandName: string,
    args: string,
    ctx: ExtensionContext,
  ): Promise<void> => {
    if (args.trim()) {
      ctx.ui.notify(`Usage: /${commandName}`, 'error')
      return
    }

    try {
      saveConfigFile(agentDir, { pause: enabled })
    }
    catch (error) {
      const message = errorMessage(error)

      ctx.ui.notify(`Failed to save pause mode: ${message}`, 'error')

      return
    }

    pauseMode.setEnabled(enabled)
    ctx.ui.notify(enabled ? 'Requests are paused.' : 'Requests are continued.', 'info')
  }

  pi.registerCommand('pause', {
    description: 'Pause provider requests until /continue is used.',
    handler: async (args, ctx) => setPause(true, 'pause', args, ctx),
  })

  pi.registerCommand('continue', {
    description: 'Continue provider requests paused by /pause.',
    handler: async (args, ctx) => setPause(false, 'continue', args, ctx),
  })
}

export function registerPauseGuard(options: { pi: ExtensionAPI, agentDir: string, pauseMode: PauseController }): void {
  const { pi, agentDir, pauseMode } = options
  pi.on('before_provider_request', async () => {
    await waitForPauseToEnd(agentDir, pauseMode)
  })
}
