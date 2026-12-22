import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import type { CliproxyCodexStreamSimple } from '../codex/load.ts'
import type { ResolvedConnection, ResolvedIdentity } from '../config.ts'
import type { FastModeController } from '../fast.ts'
import type { PiProviderModel } from '../models/catalog.ts'
import type { MappedModels } from '../models/load.ts'
import { isModelReferencedAsDefault, loadConfiguredDefaultSettings, resolveConnection } from '../config.ts'
import { resolveMappedModels } from '../models/load.ts'
import { errorMessage } from '../utils.ts'
import { hasLoginCredential, registerProvider } from './register.ts'

export interface RefreshResult {
  modelCount: number
  modelsUrl: string
  staleCount?: number
}

const DEFAULT_AUTO_RECOVERY_DELAY_MS = 60_000
const MAX_AUTO_RECOVERY_DELAY_MS = 300_000

/** pi throws this from the context of a session that was replaced or reloaded. */
const STALE_CONTEXT_ERROR = 'is stale after session replacement or reload'

interface RecoverySnapshot {
  action: () => Promise<unknown>
  attempt: number
  delayMs: number
}

export class ModelRefreshCoordinator {
  private generation = 0
  private activeController: AbortController | undefined
  private recoveryTimer: NodeJS.Timeout | undefined
  private recoveryAttempt = 0
  private activeRecovery: RecoverySnapshot | undefined
  private stopped = false

  begin(): { generation: number, signal: AbortSignal } {
    this.clearRecoveryTimer()
    this.activeController?.abort()
    const controller = new AbortController()

    this.activeController = controller
    this.generation += 1

    return { generation: this.generation, signal: controller.signal }
  }

  isCurrent(generation: number): boolean {
    return !this.stopped && this.generation === generation
  }

  scheduleRecovery(
    action: () => Promise<unknown>,
    baseDelayMs = DEFAULT_AUTO_RECOVERY_DELAY_MS,
    maxDelayMs = MAX_AUTO_RECOVERY_DELAY_MS,
  ): void {
    const delayMs = Math.min(baseDelayMs * 1.5 ** this.recoveryAttempt, maxDelayMs)

    this.restoreRecovery({ action, attempt: this.recoveryAttempt + 1, delayMs })
  }

  snapshotRecovery(): RecoverySnapshot | undefined {
    if (!this.stopped && this.activeRecovery) {
      return { ...this.activeRecovery }
    }
    return undefined
  }

  restoreRecovery(snapshot: RecoverySnapshot): void {
    if (this.stopped)
      return

    this.clearRecoveryTimer()
    this.recoveryAttempt = snapshot.attempt
    this.activeRecovery = snapshot

    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined

      if (this.stopped)
        return

      void snapshot.action().catch((error) => {
        const message = errorMessage(error)
        if (message.includes(STALE_CONTEXT_ERROR)) {
          this.clearRecovery()
        }
        // Suppressed: logging this into the TUI corrupts the display.
        // The refresh path already reschedules the next attempt.
      })
    }, snapshot.delayMs)

    this.recoveryTimer.unref?.()
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = undefined
    }
  }

  clearRecovery(): void {
    this.clearRecoveryTimer()
    this.recoveryAttempt = 0
    this.activeRecovery = undefined
  }

  stop(): void {
    this.stopped = true
    this.clearRecovery()
    this.activeController?.abort()
    this.activeController = undefined
    this.generation += 1
  }
}

interface ModelSyncOptions {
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
    this.registerRefreshCommand()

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

      if (fromCache)
        this.handleCachedModels(connection, loaded, options.forceRefresh)
      else
        this.handleRefreshOutcome(loaded)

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

  private registerRefreshCommand(): void {
    const { pi, agentDir, identity } = this.options

    pi.registerCommand('cliproxyapi-refresh', {
      description: 'Force refresh CLIProxyAPI models from the remote catalog.',
      handler: async (args, ctx) => {
        if (args.trim()) {
          ctx.ui.notify('Usage: /cliproxyapi-refresh', 'error')
          return
        }

        const connection = resolveConnection(agentDir, identity.providerId)

        if (!connection) {
          ctx.ui.notify(
            `CLIProxyAPI is not configured. Use /login ${identity.providerName} or /login ${identity.providerId}.`,
            'error',
          )
          return
        }

        try {
          const result = await this.refresh(connection, { forceRefresh: true, replaceCache: true })

          // A newer refresh took over, which needs no message.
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

  /** Cached models go out first; unless this was a forced refresh, a fresh catalog follows in the background. */
  private handleCachedModels(connection: Connection, loaded: MappedModels, forced?: boolean): void {
    const staleModels = loaded.models.filter(model => model.stale)

    if (staleModels.length > 0) {
      this.staleModelIds = staleModels.map(model => model.id)

      if (this.activeContext)
        this.notifyStaleModel(this.activeContext)
    }

    if (forced)
      return

    void this.refresh(connection, { forceRefresh: true }).catch(() => {
      // Suppressed: logging this into the TUI corrupts the display.
      // The refresh path already reschedules the next attempt.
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
