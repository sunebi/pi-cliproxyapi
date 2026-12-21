import type { CodexClientModel, CodexClientModelsResponse } from './types.ts'
import { MODELS_REQUEST_TIMEOUT_MS } from './constants.ts'

/** HTTP error from /v1/models (used to detect 401). */
export class ModelsHttpError extends Error {
  readonly status: number
  readonly statusText: string

  constructor(status: number, statusText: string, body: string) {
    super(`models request failed: ${status} ${statusText}${body
      ? ` body=${body.slice(0, 200)}`
      : ''}`)

    this.name = 'ModelsHttpError'
    this.status = status
    this.statusText = statusText
  }
}

export function isUnauthorizedModelsError(error: unknown): boolean {
  return error instanceof ModelsHttpError && error.status === 401
}

export async function fetchCodexModels(
  modelsUrl: string,
  apiKey: string,
  timeoutMs = MODELS_REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CodexClientModel[]> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)

  const requestSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal

  const response = await fetch(modelsUrl, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
    signal: requestSignal,
  })

  // Login validation only requires HTTP 200; non-2xx means credentials/baseUrl failed.
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new ModelsHttpError(response.status, response.statusText, body)
  }

  // Status 200 is enough for success, even when the catalog is empty or non-JSON.
  let payload: unknown

  try {
    payload = await response.json()
  }
  catch {
    return []
  }

  if (Array.isArray(payload)) {
    return payload as CodexClientModel[]
  }

  if (payload && typeof payload === 'object') {
    const obj = payload as CodexClientModelsResponse

    if (Array.isArray(obj.models)) {
      return obj.models
    }

    if (Array.isArray(obj.data)) {
      return obj.data
    }
  }

  return []
}
