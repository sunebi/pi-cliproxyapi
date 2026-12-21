import type { Api, Model, OAuthCredentials, OAuthLoginCallbacks } from '@earendil-works/pi-ai'
import type { ExtensionAPI, ProviderModelConfig } from '@earendil-works/pi-coding-agent'

import type { CliproxyCodexStreamSimple } from '../codex/types.ts'
import type { FastModeController } from '../fast.ts'
import type { MappedModels, PiProviderModel } from '../models/types.ts'
import type { RefreshResult } from './types.ts'

import process from 'node:process'

import { builtinProviders } from '@earendil-works/pi-ai/providers/all'

import { CLIPROXYAPI_CODEX_API } from '../codex/constants.ts'
import {
  CONFIG_FILE_NAME,
  CREDENTIAL_TTL_MS,
  decodeRefreshMeta,
  DEFAULT_BASE_URL,
  encodeRefreshMeta,
  loadAuthConnection,
  loadConfigFile,
  resolveEndpoints,
  saveConfigFile,
} from '../config.ts'
import { logInfo, logWarn } from '../log.ts'
import { resolveMappedModels } from '../models/load.ts'
import { errorMessage, firstNonEmpty } from '../utils.ts'
import { ModelRefreshCoordinator } from './refresh-coordinator.ts'

class ConfigPersistenceError extends Error {
  constructor(cause: unknown) {
    const message = cause instanceof Error
      ? cause.message
      : String(cause)

    super(`Failed to save ${CONFIG_FILE_NAME}: ${message}`, { cause })
    this.name = 'ConfigPersistenceError'
  }
}

export function hasLoginCredential(agentDir: string, providerId: string): boolean {
  try {
    return Boolean(loadAuthConnection(agentDir, providerId)?.apiKey)
  }
  catch {
    return false
  }
}

function buildOAuthCredentials(baseUrlInput: string, apiKey: string): OAuthCredentials {
  return {
    refresh: encodeRefreshMeta(baseUrlInput),
    access: apiKey,
    expires: Date.now() + CREDENTIAL_TTL_MS,
  }
}

export function resolveDefaultBaseUrl(agentDir: string, providerId: string): string {
  let fileBaseUrl: string | undefined

  try {
    fileBaseUrl = loadConfigFile(agentDir).baseUrl
  }
  catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code !== 'ENOENT') {
      logWarn(`failed to read ${CONFIG_FILE_NAME}: ${err.message}`)
    }
  }

  let authBaseUrl: string | undefined

  try {
    authBaseUrl = loadAuthConnection(agentDir, providerId)?.baseUrl
  }
  catch (error) {
    const err = error as Error
    logWarn(`failed to read auth.json: ${err.message}`)
  }

  return firstNonEmpty(process.env.CLIPROXYAPI_BASE_URL, fileBaseUrl, authBaseUrl, DEFAULT_BASE_URL)!
}

async function promptConnection(
  callbacks: OAuthLoginCallbacks,
  defaults: { baseUrl: string },
): Promise<{ baseUrlInput: string, apiKey: string }> {
  callbacks.onProgress?.('Configure CLIProxyAPI. Preferred baseUrl form: host:port (e.g. http://127.0.0.1:8317).')

  const baseUrlRaw = await callbacks.onPrompt({
    message: `CLIProxyAPI base URL [${defaults.baseUrl}]:`,
    placeholder: defaults.baseUrl,
    allowEmpty: true,
  })

  const baseUrlInput = firstNonEmpty(baseUrlRaw, defaults.baseUrl)!

  // Validate early so users get a clear error before typing the API key.
  resolveEndpoints(baseUrlInput)

  const apiKey = (
    await callbacks.onPrompt({
      message: 'CLIProxyAPI API key:',
      placeholder: 'sk-...',
      allowEmpty: false,
    })
  ).trim()

  if (!apiKey) {
    throw new Error('API key cannot be empty.')
  }

  return { baseUrlInput, apiKey }
}

async function configureAndRegister(options: {
  pi: ExtensionAPI
  agentDir: string
  providerId: string
  providerName: string
  baseUrlInput: string
  apiKey: string
  defaultBaseUrl: string
  streamSimple: CliproxyCodexStreamSimple
  fastMode: FastModeController
  refreshCoordinator: ModelRefreshCoordinator
  onRefreshOutcome?: (loaded: MappedModels) => void
}): Promise<RefreshResult> {
  const {
    pi,
    agentDir,
    providerId,
    providerName,
    baseUrlInput,
    apiKey,
    defaultBaseUrl,
    streamSimple,
    fastMode,
    refreshCoordinator,
    onRefreshOutcome,
  } = options

  const refresh = refreshCoordinator.begin()

  const { loaded } = await resolveMappedModels(agentDir, baseUrlInput, apiKey, {
    forceRefresh: true,
    fastMode: fastMode.isEnabled(),
    signal: refresh.signal,
    shouldCommit: () => refreshCoordinator.isCurrent(refresh.generation),
  })

  if (!refreshCoordinator.isCurrent(refresh.generation)) {
    throw new Error('Model refresh was superseded by a newer request.')
  }

  try {
    saveConfigFile(agentDir, {
      baseUrl: baseUrlInput,
      apiKey,
      providerId,
      providerName,
    })
  }
  catch (error) {
    throw new ConfigPersistenceError(error)
  }

  // /login stores oauth credentials itself; keep the provider OAuth-only so
  // `/login <provider>` skips the API-key vs account selector.
  registerProvider(pi, {
    providerId,
    providerName,
    baseUrlInput,
    models: loaded.models,
    defaultBaseUrl: baseUrlInput || defaultBaseUrl,
    agentDir,
    streamSimple,
    fastMode,
    refreshCoordinator,
    onRefreshOutcome,
  })

  fastMode.setSupportedModelIds(loaded.fastModelIds)

  onRefreshOutcome?.(loaded)
  const staleModels = loaded.models.filter(m => m.stale)

  return {
    modelCount: loaded.models.length,
    modelsUrl: loaded.modelsUrl,
    staleCount: staleModels.length,
  }
}

function createOAuthHandlers(options: {
  pi: ExtensionAPI
  agentDir: string
  providerId: string
  providerName: string
  defaultBaseUrl: string
  streamSimple: CliproxyCodexStreamSimple
  fastMode: FastModeController
  refreshCoordinator: ModelRefreshCoordinator
  onRefreshOutcome?: (loaded: MappedModels) => void
}) {
  const {
    pi,
    agentDir,
    providerId,
    providerName,
    defaultBaseUrl,
    streamSimple,
    fastMode,
    refreshCoordinator,
    onRefreshOutcome,
  } = options

  return {
    name: providerName,

    async login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
      let promptDefaultBaseUrl = resolveDefaultBaseUrl(agentDir, providerId) || defaultBaseUrl

      // Final login step: validate by calling /v1/models.
      // HTTP 200 (even with an empty catalog) means success; otherwise re-prompt.
      while (true) {
        const { baseUrlInput, apiKey } = await promptConnection(callbacks, {
          baseUrl: promptDefaultBaseUrl,
        })

        callbacks.onProgress?.('Validating credentials via models endpoint...')
        const previousRecovery = refreshCoordinator.snapshotRecovery()

        try {
          const result = await configureAndRegister({
            pi,
            agentDir,
            providerId,
            providerName,
            baseUrlInput,
            apiKey,
            defaultBaseUrl,
            streamSimple,
            fastMode,
            refreshCoordinator,
            onRefreshOutcome,
          })

          logInfo(`login ok: registered ${result.modelCount} models from ${result.modelsUrl}`)

          return buildOAuthCredentials(baseUrlInput, apiKey)
        }
        catch (error) {
          if (previousRecovery) {
            refreshCoordinator.restoreRecovery(previousRecovery)
          }

          const message = errorMessage(error)

          logWarn(`login validation failed: ${message}`)

          if (error instanceof ConfigPersistenceError) {
            callbacks.onProgress?.(message)
            throw error
          }

          callbacks.onProgress?.(`Login validation failed: ${message}\nPlease re-enter base URL and API key.`)
          // Keep last baseUrl as the next default so retyping is easier.
          promptDefaultBaseUrl = baseUrlInput || promptDefaultBaseUrl
        }
      }
    },

    async refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials> {
      // API keys do not expire; keep the stored payload as-is.
      return {
        ...credentials,
        expires: Date.now() + CREDENTIAL_TTL_MS,
      }
    },

    getApiKey(credentials: OAuthCredentials): string {
      return credentials.access
    },

    modifyModels(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[] {
      const meta = decodeRefreshMeta(credentials.refresh)

      if (!meta?.baseUrl) {
        return models
      }

      try {
        const { inferenceBaseUrl } = resolveEndpoints(meta.baseUrl)
        return models.map(model =>
          model.provider === providerId
            ? { ...model, baseUrl: inferenceBaseUrl }
            : model,
        )
      }
      catch {
        return models
      }
    },
  }
}

export function registerProvider(
  pi: ExtensionAPI,
  options: {
    providerId: string
    providerName: string
    baseUrlInput: string
    apiKey?: string
    models?: PiProviderModel[]
    defaultBaseUrl: string
    agentDir: string
    streamSimple: CliproxyCodexStreamSimple
    fastMode: FastModeController
    refreshCoordinator?: ModelRefreshCoordinator
    onRefreshOutcome?: (loaded: MappedModels) => void
  },
): void {
  const {
    providerId,
    providerName,
    baseUrlInput,
    apiKey,
    models,
    defaultBaseUrl,
    agentDir,
    streamSimple,
    fastMode,
    onRefreshOutcome,
  } = options

  const refreshCoordinator = options.refreshCoordinator ?? new ModelRefreshCoordinator()

  const endpoints = resolveEndpoints(baseUrlInput)

  const classify = models?.some(model => model.decisions === true)
    ? builtinProviders().find(provider => provider.id === 'openai')?.classify
    : undefined

  const registeredModels = models?.flatMap<ProviderModelConfig>((model) => {
    if (model.decisions !== true)
      return [model]

    if (!classify)
      return []

    return [
      {
        type: 'classifier',
        api: 'openai-decisions',
        id: model.id,
        name: model.name,
        baseUrl: new URL('.', endpoints.modelsUrl).href,
        input: model.input,
        cost: model.cost,
        contextWindow: model.contextWindow,
      },
    ]
  })

  const oauth = createOAuthHandlers({
    pi,
    agentDir,
    providerId,
    providerName,
    defaultBaseUrl,
    streamSimple,
    fastMode,
    refreshCoordinator,
    onRefreshOutcome,
  })

  // Replace any previous registration so an earlier ambient apiKey does not linger
  // via registerProvider merge semantics and reintroduce the auth-type selector.
  pi.unregisterProvider(providerId)

  pi.registerProvider(providerId, {
    name: providerName,
    baseUrl: endpoints.inferenceBaseUrl,
    api: CLIPROXYAPI_CODEX_API,
    streamSimple,
    // OAuth-only keeps `/login <provider>` on the multi-field account path.
    // Pass apiKey only for ambient request auth when no /login credential exists
    // (config file / env). Never pass both for /login flows.
    oauth,
    ...(apiKey
      ? { apiKey }
      : {}),
    ...(models?.length
      ? { models: registeredModels }
      : {}),
    ...(classify
      ? {
          classifiers: {
            'openai-decisions': { classify },
          },
        }
      : {}),
  })
}
