import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import type { CliproxyCodexStreamSimple } from '../codex-stream.ts'
import type { ResolvedConnection, ResolvedIdentity } from '../config.ts'
import type { FastModeController } from '../fast.ts'
import type { MappedModels, PiProviderModel } from '../models/types.ts'
import type { RefreshResult } from './types.ts'
import { isModelReferencedAsDefault, loadConfiguredDefaultSettings, resolveConnection } from '../config.ts'
import { resolveMappedModels } from '../models/load.ts'
import { errorMessage } from '../utils.ts'
import { DEFAULT_AUTO_RECOVERY_DELAY_MS, STALE_CONTEXT_ERROR } from './constants.ts'
import { ModelRefreshCoordinator } from './refresh-coordinator.ts'
import { hasLoginCredential, registerProvider } from './register.ts'

export interface ModelSyncOptions {
  pi: ExtensionAPI
  agentDir: string
  identity: ResolvedIdentity
  defaultBaseUrl: string
  streamSimple: CliproxyCodexStreamSimple
  fastMode: FastModeController
}

type Connection = Pick<ResolvedConnection, 'baseUrlInput' | 'apiKey'>

/** Keeps the registered models in sync with CLIProxyAPI and warns when a model in use goes missing upstream. */
export class ModelSyncController {
  private readonly coordinator = new ModelRefreshCoordinator()
  private activeContext: ExtensionContext | undefined
  private staleModelIds: string[] = []
  private notifiedStaleModelId: string | undefined

  constructor(private readonly options: ModelSyncOptions) {}

  register(): void {
    // Always register OAuth, so the provider shows up in /login right after install.
    this.registerProvider({ baseUrlInput: this.options.defaultBaseUrl })

    this.options.pi.on('session_start', (_event, ctx) => {
      this.activeContext = ctx
      this.notifyStaleModel(ctx)
    })

    this.options.pi.on('session_shutdown', () => {
      this.activeContext = undefined
      this.staleModelIds = []
      this.notifiedStaleModelId = undefined
      this.coordinator.stop()
    })
  }

  /** Loads the models and registers the provider with them; `undefined` when a newer refresh won. */
  async refresh(
    connection: Connection,
    options: { forceRefresh?: boolean, replaceCache?: boolean } = {},
  ): Promise<RefreshResult | undefined> {
    const { agentDir, identity, fastMode } = this.options
    const refresh = this.coordinator.begin()

    try {
      const { loaded, fromCache } = await resolveMappedModels(agentDir, connection.baseUrlInput, connection.apiKey, {
        forceRefresh: options.forceRefresh,
        replaceCache: options.replaceCache,
        fastMode: fastMode.isEnabled(),
        signal: refresh.signal,
        shouldCommit: () => this.coordinator.isCurrent(refresh.generation),
      })

      if (!this.coordinator.isCurrent(refresh.generation))
        return undefined

      fastMode.setSupportedModelIds(loaded.fastModelIds)

      // Prefer OAuth-only registration when /login already stored credentials so
      // `/login <provider>` jumps straight into the multi-field flow. Fall back to
      // ambient apiKey only for config-file / env setups without auth.json.
      const hasStoredLogin = hasLoginCredential(agentDir, identity.providerId)

      this.registerProvider({
        baseUrlInput: connection.baseUrlInput,
        apiKey: hasStoredLogin ? undefined : connection.apiKey,
      }, loaded.models)

      if (fromCache) {
        const cachedStaleModels = loaded.models.filter(model => model.stale)

        if (cachedStaleModels.length > 0) {
          this.staleModelIds = cachedStaleModels.map(model => model.id)

          if (this.activeContext)
            this.notifyStaleModel(this.activeContext)
        }

        if (!options.forceRefresh) {
          void this.refresh(connection, { forceRefresh: true }).catch(() => {
            // Suppressed: logging this into the TUI corrupts the display.
            // The refresh path already reschedules the next attempt.
          })
        }
      }
      else {
        this.handleRefreshOutcome(loaded)
      }

      return {
        modelCount: loaded.models.length,
        modelsUrl: loaded.modelsUrl,
        staleCount: loaded.models.filter(model => model.stale).length,
      }
    }
    catch (error) {
      if (!this.coordinator.isCurrent(refresh.generation))
        return undefined

      if (errorMessage(error).includes(STALE_CONTEXT_ERROR)) {
        this.coordinator.clearRecovery()
        return undefined
      }

      if (options.forceRefresh)
        this.scheduleRecovery()

      throw error
    }
  }

  /** Reloads the models after a Fast mode change, so the current model gets the new prices. */
  async refreshForFast(ctx: ExtensionContext): Promise<void> {
    const { pi, agentDir, identity } = this.options
    const connection = resolveConnection(agentDir, identity.providerId)

    if (!connection)
      return

    const refreshed = await this.refresh(connection, { forceRefresh: true })

    if (!refreshed)
      return

    const currentModel = ctx.model

    if (!currentModel || currentModel.provider !== identity.providerId)
      return

    const refreshedModel = ctx.modelRegistry.find(identity.providerId, currentModel.id)

    if (!refreshedModel)
      throw new Error(`Refreshed model ${identity.providerId}/${currentModel.id} is unavailable`)

    if (JSON.stringify(refreshedModel.cost) === JSON.stringify(currentModel.cost))
      return

    if (!(await pi.setModel(refreshedModel)))
      throw new Error(`Unable to activate refreshed model ${identity.providerId}/${currentModel.id}`)
  }

  private registerProvider(connection: { baseUrlInput: string, apiKey?: string }, models?: PiProviderModel[]): void {
    const { pi, agentDir, identity, defaultBaseUrl, streamSimple, fastMode } = this.options

    registerProvider(pi, {
      providerId: identity.providerId,
      providerName: identity.providerName,
      baseUrlInput: connection.baseUrlInput,
      apiKey: connection.apiKey,
      models,
      defaultBaseUrl,
      agentDir,
      streamSimple,
      fastMode,
      refreshCoordinator: this.coordinator,
      onRefreshOutcome: loaded => this.handleRefreshOutcome(loaded),
    })
  }

  private handleRefreshOutcome(loaded: MappedModels): void {
    const staleModels = loaded.models.filter(model => model.stale)

    this.staleModelIds = staleModels.map(model => model.id)

    if (staleModels.length === 0) {
      this.notifiedStaleModelId = undefined
      this.coordinator.clearRecovery()

      return
    }

    if (this.activeContext)
      this.notifyStaleModel(this.activeContext)

    this.scheduleRecovery()
  }

  private scheduleRecovery(): void {
    const { agentDir, identity } = this.options

    this.coordinator.scheduleRecovery(async () => {
      const connection = resolveConnection(agentDir, identity.providerId)

      if (!connection) {
        this.coordinator.clearRecovery()
        return
      }

      await this.refresh(connection, { forceRefresh: true })
    }, DEFAULT_AUTO_RECOVERY_DELAY_MS)
  }

  /** Warns once when the current or the default model is only kept from the cache. */
  private notifyStaleModel(ctx: ExtensionContext): void {
    const { agentDir, identity } = this.options

    try {
      const currentModel = ctx.model
      const configured = loadConfiguredDefaultSettings(agentDir)

      const affectedStaleId = this.staleModelIds.find(
        staleId =>
          (currentModel?.provider === identity.providerId && currentModel.id === staleId)
          || isModelReferencedAsDefault(configured, staleId, identity.providerId),
      )

      if (!affectedStaleId) {
        this.notifiedStaleModelId = undefined
        return
      }

      if (this.notifiedStaleModelId === affectedStaleId)
        return

      this.notifiedStaleModelId = affectedStaleId

      ctx.ui.notify(
        `Model '${affectedStaleId}' is temporarily unavailable from upstream (retaining cached entry).`,
        'warning',
      )
    }
    catch (error) {
      if (!errorMessage(error).includes(STALE_CONTEXT_ERROR))
        throw error

      this.activeContext = undefined
    }
  }
}
