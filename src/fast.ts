import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import { saveConfigFile } from './config.ts'
import { errorMessage } from './utils.ts'

export type FastPreference = boolean | 'ultrafast'
export type FastServiceTier = 'priority' | 'ultrafast'

/** Global speed preference plus the capability set advertised by CPA. */
export class FastModeController {
  private supportedModelIds = new Set<string>()

  constructor(private preference: FastPreference) {}

  getPreference(): FastPreference {
    return this.preference
  }

  setPreference(preference: FastPreference): void {
    this.preference = preference
  }

  setSupportedModelIds(modelIds: Iterable<string>): void {
    this.supportedModelIds = new Set(
      Array.from(modelIds, modelId => modelId.trim()).filter(modelId => modelId.length > 0),
    )
  }

  isEnabled(): boolean {
    return this.preference !== false
  }

  isModelSupported(modelId: string): boolean {
    return this.supportedModelIds.has(modelId.trim())
  }

  getServiceTierFor(modelId: string): FastServiceTier | undefined {
    if (!this.isEnabled() || !this.isModelSupported(modelId))
      return undefined
    return this.preference === 'ultrafast'
      ? 'ultrafast'
      : 'priority'
  }
}

export function registerFastCommands(options: {
  pi: ExtensionAPI
  agentDir: string
  providerId: string
  fastMode: FastModeController
  onStatusChange?: (ctx: ExtensionContext) => void
  onModeChange?: (ctx: ExtensionContext) => Promise<void>
}): void {
  const { pi, agentDir, providerId, fastMode, onStatusChange, onModeChange } = options
  let modeChangeInProgress = false

  const createCommand = (name: string, label: string, selected: Exclude<FastPreference, false>) => ({
    description: `Toggle CLIProxyAPI ${label} mode globally.`,
    handler: async (args: string, ctx: ExtensionContext) => {
      if (args.trim()) {
        ctx.ui.notify(`Usage: /${name}`, 'error')
        return
      }

      if (modeChangeInProgress) {
        ctx.ui.notify('Fast mode is already being refreshed. Try again when it finishes.', 'warning')
        return
      }

      modeChangeInProgress = true

      try {
        const previousPreference = fastMode.getPreference()

        const preference = previousPreference === selected
          ? false
          : selected

        let previousSavedPreference: FastPreference | undefined

        try {
          previousSavedPreference = saveConfigFile(agentDir, { fast: preference }).fast
        }
        catch (error) {
          const message = errorMessage(error)

          ctx.ui.notify(`Failed to save ${label} mode: ${message}`, 'error')

          return
        }

        fastMode.setPreference(preference)

        try {
          await onModeChange?.(ctx)
        }
        catch (error) {
          // Restore all three views of the mode after a partial refresh:
          // in-memory request behavior, persisted preference, and model metadata.
          fastMode.setPreference(previousPreference)
          const rollbackErrors: string[] = []

          try {
            saveConfigFile(agentDir, { fast: previousSavedPreference })
          }
          catch (rollbackError) {
            rollbackErrors.push(
              `config rollback failed: ${rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError)}`,
            )
          }

          try {
            await onModeChange?.(ctx)
          }
          catch (rollbackError) {
            rollbackErrors.push(
              `pricing rollback failed: ${rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError)}`,
            )
          }

          const message = errorMessage(error)

          const rollbackSuffix = rollbackErrors.length > 0
            ? ` (${rollbackErrors.join('; ')})`
            : ''

          ctx.ui.notify(`Failed to refresh model pricing: ${message}${rollbackSuffix}`, 'warning')
          onStatusChange?.(ctx)

          return
        }

        onStatusChange?.(ctx)

        const currentModel = ctx.model

        if (!currentModel || currentModel.provider !== providerId || !fastMode.isModelSupported(currentModel.id)) {
          if (preference === false) {
            ctx.ui.notify(`${label} mode is disabled globally.`, 'info')
          }
          else {
            ctx.ui.notify(
              `${label} mode is enabled globally, but the current model does not support it.`,
              'warning',
            )
          }
        }
      }
      finally {
        modeChangeInProgress = false
      }
    },
  })

  pi.registerCommand('fast', createCommand('fast', 'Fast', true))
  pi.registerCommand('ultrafast', createCommand('ultrafast', 'Ultra Fast', 'ultrafast'))
}
