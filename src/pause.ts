/** Shared pause state for request gating and elapsed-time accounting. */

import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import { resolvePauseDefault, saveConfigFile } from './config.ts'
import { errorMessage } from './utils.ts'

export const PAUSE_POLL_INTERVAL_MS = 200

export class PauseController {
  private enabled = false
  private pauseStartedAtMs: number | undefined
  private pausedDurationMs = 0

  constructor(enabled = false) {
    this.setEnabled(enabled)
  }

  setEnabled(enabled: boolean, now = Date.now()): void {
    if (enabled === this.enabled)
      return

    if (enabled) {
      this.pauseStartedAtMs = now
    }
    else if (this.pauseStartedAtMs !== undefined) {
      this.pausedDurationMs += Math.max(0, now - this.pauseStartedAtMs)
      this.pauseStartedAtMs = undefined
    }

    this.enabled = enabled
  }

  isEnabled(): boolean {
    return this.enabled
  }

  getPausedDurationMs(now = Date.now()): number {
    if (this.pauseStartedAtMs === undefined)
      return this.pausedDurationMs
    return this.pausedDurationMs + Math.max(0, now - this.pauseStartedAtMs)
  }

  getElapsedMs(startMs: number, pausedDurationAtStartMs: number, now = Date.now()): number {
    const pausedSinceStartMs = Math.max(0, this.getPausedDurationMs(now) - pausedDurationAtStartMs)
    return Math.max(0, now - startMs - pausedSinceStartMs)
  }
}

export const pauseController = new PauseController()

function readPauseSetting(agentDir: string, fallback = false): boolean {
  try {
    return resolvePauseDefault(agentDir)
  }
  catch {
    // Keep the current in-memory state when the setting cannot be read.
    return fallback
  }
}

export async function waitForPauseToEnd(
  agentDir: string,
  controller: PauseController = pauseController,
): Promise<void> {
  while (true) {
    const enabled = readPauseSetting(agentDir, controller.isEnabled())

    controller.setEnabled(enabled)

    if (!enabled)
      return

    await new Promise<void>(resolve => setTimeout(resolve, PAUSE_POLL_INTERVAL_MS))
  }
}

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
