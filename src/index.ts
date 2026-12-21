/**
 * CLIProxyAPI dynamic model provider for pi.
 *
 * Supports login-style setup via `/login`:
 * 1. Provider is registered as OAuth-only so `/login CLIProxyAPI` / `/login cliproxyapi`
 *    skip the API-key vs account selector and go straight to multi-field prompts
 *    (pi only supports multi-field prompts on the account/OAuth path).
 * 2. Preferred shortcuts: `/login CLIProxyAPI` or `/login cliproxyapi`.
 * 3. Setup prompts for baseUrl + apiKey.
 * 4. Final login step validates credentials via /v1/models?client_version=pi
 *    (HTTP 200 = success even if the catalog is empty; otherwise re-prompt).
 * 5. On success, models/credentials are saved and registered immediately.
 * 6. `/fast` and `/ultrafast` globally control catalog-driven service tier injection.
 *
 * Uses a patched openai-codex-responses implementation that does not require
 * extracting chatgpt_account_id from the API key (plain CPA keys work).
 *
 * Non-interactive setup still works via env vars or ~/.pi/agent/cliproxyapi.json.
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import type { FastPreference } from './fast.ts'

import { getAgentDir } from '@earendil-works/pi-coding-agent'

import { ProactiveCompactionController } from './auto-compact.ts'
import { registerFastCommands } from './commands/fast.ts'
import { registerPauseCommands, registerPauseGuard } from './commands/pause.ts'
import { registerRefreshCommand } from './commands/refresh.ts'
import {
  CONFIG_FILE_NAME,
  resolveConnection,
  resolveFastDefault,
  resolveIdentity,
  resolvePauseDefault,
} from './config.ts'
import { FastFooterController } from './fast-footer.ts'
import { FastModeController } from './fast.ts'
import { logInfo, logWarn } from './log.ts'
import { isUnauthorizedModelsError } from './models/fetch.ts'
import { pauseController } from './pause.ts'
import { ModelSyncController } from './provider/model-sync.ts'
import { resolveDefaultBaseUrl } from './provider/register.ts'
import { loadProviderStream } from './provider/stream.ts'
import { registerTransientNetworkErrorRetry } from './retry.ts'
import { registerUsageCommand } from './usage/overlay.ts'
import { errorMessage } from './utils.ts'

/** A setting from the config file, or the fallback when the stored value is invalid. */
function readSetting<T>(name: string, read: () => T, fallback: T): T {
  try {
    return read()
  }
  catch (error) {
    logWarn(`invalid ${name} configuration (${errorMessage(error)}); using ${name.toLowerCase()}=${fallback}`)
    return fallback
  }
}

export default async function (pi: ExtensionAPI): Promise<void> {
  const agentDir = getAgentDir()
  const identity = resolveIdentity(agentDir)
  const defaultBaseUrl = resolveDefaultBaseUrl(agentDir, identity.providerId)

  pauseController.setEnabled(readSetting('pause', () => resolvePauseDefault(agentDir), false))
  registerPauseCommands({ pi, agentDir, pauseMode: pauseController })
  registerPauseGuard({ pi, agentDir, pauseMode: pauseController })

  const proactiveCompaction = new ProactiveCompactionController(agentDir, identity.providerId)

  proactiveCompaction.register(pi)

  const fastPreference = readSetting<FastPreference>('Fast', () => resolveFastDefault(agentDir), false)
  const fastMode = new FastModeController(fastPreference)
  const streamSimple = await loadProviderStream(pi, identity.providerId, fastMode, proactiveCompaction)

  const modelSync = new ModelSyncController({
    pi,
    agentDir,
    identity,
    defaultBaseUrl,
    streamSimple,
    fastMode,
  })

  const fastFooter = new FastFooterController(identity.providerId, fastMode, () => proactiveCompaction.getCompactionSettings())

  registerFastCommands({
    pi,
    agentDir,
    providerId: identity.providerId,
    fastMode,
    onStatusChange: ctx => fastFooter.refresh(ctx),
    onModeChange: ctx => modelSync.refreshForFast(ctx),
  })

  fastFooter.register(pi)
  modelSync.register()
  registerTransientNetworkErrorRetry(pi, identity.providerId)

  registerRefreshCommand({
    pi,
    agentDir,
    providerId: identity.providerId,
    providerName: identity.providerName,
    onRefresh: connection => modelSync.refresh(connection, { forceRefresh: true, replaceCache: true }),
  })

  registerUsageCommand(pi, agentDir, identity.providerId)

  const connection = resolveConnection(agentDir, identity.providerId)

  if (!connection) {
    logInfo(
      `not configured yet. Use /login ${identity.providerName} or /login ${identity.providerId}. `
      + `Menu path: /login → Sign in with an account → ${identity.providerName}. `
      + `Or set ${CONFIG_FILE_NAME} / CLIPROXYAPI_API_KEY.`,
    )
    return
  }

  try {
    await modelSync.refresh(connection)
  }
  catch (error) {
    const message = errorMessage(error)

    if (isUnauthorizedModelsError(error)) {
      logWarn(`models request unauthorized (${message}). Use /login ${identity.providerName} to reconfigure.`)
    }
    else {
      logWarn(
        `failed to load models (${message}). Use /login ${identity.providerName} or check ${CONFIG_FILE_NAME} / CLIPROXYAPI_* env vars.`,
      )
    }
  }
}
