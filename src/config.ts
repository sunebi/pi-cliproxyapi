import type { FastPreference } from './fast.ts'

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'

import { readStoredCredential } from '@earendil-works/pi-coding-agent'

import { firstNonEmpty } from './utils.ts'

export const DEFAULT_PROVIDER_ID = 'cliproxyapi'
export const DEFAULT_PROVIDER_NAME = 'CLIProxyAPI'
export const DEFAULT_BASE_URL = 'http://127.0.0.1:8317'
export const CONFIG_FILE_NAME = 'cliproxyapi.json'
export const AUTH_FILE_NAME = 'auth.json'
const SETTINGS_FILE_NAME = 'settings.json'
const CLIENT_VERSION = 'pi'

/** Keep login credentials effectively permanent; reconfigure via /login. */
export const CREDENTIAL_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1000

interface CliproxyConfigFile {
  baseUrl?: string
  apiKey?: string
  providerId?: string
  providerName?: string
  fast?: FastPreference
  pause?: boolean
}

export interface ResolvedIdentity {
  providerId: string
  providerName: string
}

export interface ResolvedConnection {
  baseUrlInput: string
  apiKey: string
  inferenceBaseUrl: string
  modelsUrl: string
}

interface OAuthRefreshMeta {
  baseUrl: string
}

/**
 * Normalize user-provided base URL into inference + models endpoints.
 *
 * Preferred input: host:port (e.g. http://127.0.0.1:8317)
 * - /backend-api kept as-is for inference
 * - /v1 rewritten to /backend-api for inference
 * - models always at {root}/v1/models?client_version=pi
 */
export function resolveEndpoints(baseUrlInput: string): {
  inferenceBaseUrl: string
  modelsUrl: string
  rootOrigin: string
} {
  let raw = baseUrlInput.trim()

  if (!raw) {
    throw new Error('baseUrl is empty')
  }

  if (!/^https?:\/\//i.test(raw)) {
    raw = `http://${raw}`
  }

  const url = new URL(raw)
  let path = url.pathname.replace(/\/+$/, '')

  if (path === '/v1') {
    path = '/backend-api'
  }
  else if (path.endsWith('/v1')) {
    path = `${path.slice(0, -'/v1'.length)}/backend-api`
  }
  else if (path === '' || path === '/') {
    path = '/backend-api'
  }
  else if (!path.endsWith('/backend-api')) {
    path = `${path}/backend-api`
  }

  const rootPath = path.replace(/\/backend-api$/, '')
  const inferenceBaseUrl = `${url.origin}${path}/`
  const modelsPath = `${rootPath}/v1/models`.replace(/\/{2,}/g, '/')
  const modelsUrl = `${url.origin}${modelsPath}?client_version=${encodeURIComponent(CLIENT_VERSION)}`

  return {
    inferenceBaseUrl,
    modelsUrl,
    rootOrigin: url.origin,
  }
}

export function encodeRefreshMeta(baseUrl: string): string {
  const meta: OAuthRefreshMeta = { baseUrl }
  return JSON.stringify(meta)
}

export function decodeRefreshMeta(refresh: string | undefined): OAuthRefreshMeta | null {
  if (!refresh?.trim()) {
    return null
  }

  try {
    const parsed = JSON.parse(refresh) as OAuthRefreshMeta
    if (parsed && typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()) {
      return {
        baseUrl: parsed.baseUrl.trim(),
      }
    }
  }
  catch {
    // Older / non-JSON refresh tokens are ignored.
  }

  return null
}

export function loadConfigFile(agentDir: string): CliproxyConfigFile {
  const configPath = join(agentDir, CONFIG_FILE_NAME)
  try {
    const raw = readFileSync(configPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${CONFIG_FILE_NAME} must contain a JSON object`)
    }

    return parsed as CliproxyConfigFile
  }
  catch (error) {
    const err = error as NodeJS.ErrnoException

    if (err.code !== 'ENOENT') {
      throw error
    }

    return {}
  }
}

interface ConfiguredDefaultModelSettings {
  defaultProvider?: string
  defaultModel?: string
}

export function loadConfiguredDefaultSettings(agentDir: string): ConfiguredDefaultModelSettings {
  const settingsPath = join(agentDir, SETTINGS_FILE_NAME)
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    return {
      defaultProvider:
        typeof parsed.defaultProvider === 'string' && parsed.defaultProvider.trim()
          ? parsed.defaultProvider.trim()
          : undefined,
      defaultModel:
        typeof parsed.defaultModel === 'string' && parsed.defaultModel.trim()
          ? parsed.defaultModel.trim()
          : undefined,
    }
  }
  catch {
    return {}
  }
}

export function isModelReferencedAsDefault(
  configured: ConfiguredDefaultModelSettings | string | undefined,
  modelId: string,
  providerId: string,
): boolean {
  if (!configured)
    return false

  const settings: ConfiguredDefaultModelSettings
    = typeof configured === 'string'
      ? { defaultModel: configured }
      : configured

  if (!settings.defaultModel)
    return false

  const trimmed = settings.defaultModel.trim()

  if (trimmed === `${providerId}/${modelId}` || trimmed === `${providerId}:${modelId}`) {
    return true
  }

  if (trimmed === modelId) {
    return settings.defaultProvider === undefined || settings.defaultProvider === providerId
  }

  return false
}

/** Merge the config update and return the previous values for callers that need to roll back. */
export function saveConfigFile(agentDir: string, config: CliproxyConfigFile): CliproxyConfigFile {
  const configPath = join(agentDir, CONFIG_FILE_NAME)

  mkdirSync(dirname(configPath), { recursive: true })

  const existing = loadConfigFile(agentDir)

  const next: CliproxyConfigFile = {
    ...existing,
    ...config,
  }

  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')

  return existing
}

export function loadAuthConnection(agentDir: string, providerId: string): { baseUrl?: string, apiKey?: string } | null {
  const entry = readStoredCredential(providerId, join(agentDir, AUTH_FILE_NAME))

  if (entry?.type === 'oauth' && typeof entry.access === 'string' && entry.access.trim()) {
    const meta = decodeRefreshMeta(typeof entry.refresh === 'string'
      ? entry.refresh
      : undefined)
    return {
      apiKey: entry.access.trim(),
      baseUrl: meta?.baseUrl,
    }
  }

  if (entry?.type === 'api_key' && typeof entry.key === 'string' && entry.key.trim()) {
    return {
      apiKey: entry.key.trim(),
    }
  }

  return null
}

export function resolveIdentity(agentDir: string): ResolvedIdentity {
  let file: CliproxyConfigFile = {}

  try {
    file = loadConfigFile(agentDir)
  }
  catch {
    file = {}
  }

  return {
    providerId: firstNonEmpty(process.env.CLIPROXYAPI_PROVIDER_ID, file.providerId, DEFAULT_PROVIDER_ID)!,
    providerName: firstNonEmpty(process.env.CLIPROXYAPI_PROVIDER_NAME, file.providerName, DEFAULT_PROVIDER_NAME)!,
  }
}

export function parseBooleanSetting(value: string): boolean | undefined {
  switch (value.trim().toLowerCase()) {
    case '1':
    case 'true':
    case 'yes':
    case 'on':
      return true
    case '0':
    case 'false':
    case 'no':
    case 'off':
      return false
    default:
      return undefined
  }
}

/** Resolve the speed preference from the boolean env override, then config, then false. */
export function resolveFastDefault(agentDir: string): FastPreference {
  const envValue = firstNonEmpty(process.env.CLIPROXYAPI_FAST)

  if (envValue !== undefined) {
    const parsed = parseBooleanSetting(envValue)

    if (parsed === undefined) {
      throw new Error(`CLIPROXYAPI_FAST must be one of: true, false, 1, 0, yes, no, on, off`)
    }

    return parsed
  }

  const file = loadConfigFile(agentDir)

  if (file.fast === undefined) {
    return false
  }

  if (typeof file.fast !== 'boolean' && file.fast !== 'ultrafast') {
    throw new Error(`${CONFIG_FILE_NAME} field "fast" must be a boolean or "ultrafast"`)
  }

  return file.fast
}

/** Resolve the request pause preference from cliproxyapi.json, defaulting to false. */
export function resolvePauseDefault(agentDir: string): boolean {
  const file = loadConfigFile(agentDir)

  if (file.pause === undefined) {
    return false
  }

  if (typeof file.pause !== 'boolean') {
    throw new TypeError(`${CONFIG_FILE_NAME} field "pause" must be a boolean`)
  }

  return file.pause
}

/**
 * Resolve connection settings.
 * Priority: env > cliproxyapi.json > auth.json (/login) > default baseUrl
 */
export function resolveConnection(agentDir: string, providerId: string): ResolvedConnection | null {
  let file: CliproxyConfigFile = {}

  try {
    file = loadConfigFile(agentDir)
  }
  catch {
    file = {}
  }

  let auth: { baseUrl?: string, apiKey?: string } | null = null

  try {
    auth = loadAuthConnection(agentDir, providerId)
  }
  catch {
    auth = null
  }

  const baseUrlInput = firstNonEmpty(process.env.CLIPROXYAPI_BASE_URL, file.baseUrl, auth?.baseUrl, DEFAULT_BASE_URL)!
  const apiKey = firstNonEmpty(process.env.CLIPROXYAPI_API_KEY, file.apiKey, auth?.apiKey)

  if (!apiKey) {
    return null
  }

  const endpoints = resolveEndpoints(baseUrlInput)

  return {
    baseUrlInput,
    apiKey,
    inferenceBaseUrl: endpoints.inferenceBaseUrl,
    modelsUrl: endpoints.modelsUrl,
  }
}
