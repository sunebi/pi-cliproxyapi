import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { hasNativeMidConvoEffort, patchMidConvoEffort } from './reasoning-effort.ts'

export const CLIPROXYAPI_CODEX_API = 'cliproxyapi-codex-responses' as const

const IMPORT_FROM_SPECIFIER = /from\s+(["'])([^"']+)\1/g

interface PatchCodexSourceOptions {
  /** Whether the shared converter honors configurationUpdateEffort (pi >=1.3.0). */
  supportsConfigurationUpdate?: boolean
}

const EXTRACT_ACCOUNT_ID_PATCH = `function extractAccountId(token) {
    // CLIProxyAPI accepts plain API keys as well as ChatGPT JWTs.
    // Never throw: missing account id simply means no chatgpt-account-id header.
    try {
        const parts = token.split(".");
        if (parts.length !== 3)
            return "";
        const payload = JSON.parse(atob(parts[1]));
        const accountId = payload?.[JWT_CLAIM_PATH]?.chatgpt_account_id;
        return typeof accountId === "string" && accountId.trim() ? accountId : "";
    }
    catch {
        return "";
    }
}`

function stripSourceMappingUrl(source: string): string {
  return source.replace(/^\/\/# sourceMappingURL=.*$/gm, '')
}

/**
 * Rewrite one module so relative and bare imports become absolute file URLs
 * resolved from `originalPath`'s package graph.
 *
 * @param source - Module source containing `from "..."` specifiers
 * @param originalPath - Physical file used as the resolve base
 * @returns Source with resolvable file URL imports
 */
function rewritePatchedModuleImports(source: string, originalPath: string): string {
  const requireFromOriginal = createRequire(pathToFileURL(originalPath))
  const originalDir = dirname(originalPath)

  return stripSourceMappingUrl(
    source.replace(IMPORT_FROM_SPECIFIER, (full, _quote: string, specifier: string) => {
      if (specifier.startsWith('node:') || isBuiltin(specifier)) {
        return full
      }

      if (specifier.startsWith('.')) {
        return `from ${JSON.stringify(pathToFileURL(join(originalDir, specifier)).href)}`
      }

      const resolved = requireFromOriginal.resolve(specifier)

      return `from ${JSON.stringify(pathToFileURL(resolved).href)}`
    }),
  )
}

/**
 * Write a patched module so a cache file outside the original tree
 * can still resolve bare and relative dependencies.
 *
 * @param outputPath - Destination `.mjs` path, typically under tmpdir
 * @param source - Patched entry source
 * @param originalPath - Physical openai-codex-responses.js used for resolution
 */
export function writePatchedModuleCache(outputPath: string, source: string, originalPath: string): void {
  mkdirSync(dirname(outputPath), { recursive: true })
  const rewritten = rewritePatchedModuleImports(source, originalPath)

  writeFileSync(outputPath, rewritten, 'utf8')
}

function patchWebSocketTransport(source: string): string {
  const sessionIdExpression = String.raw`options\?\.sessionId|cacheSessionId`
  const retryVariables = /let retriedWebSocketConnectionLimit\s*=\s*false;/

  const connectionLimitRetry
    = /if \(!aborted && connectionLimitBeforeStart && !retriedWebSocketConnectionLimit\) \{\s*retriedWebSocketConnectionLimit = true;\s*continue;\s*\}/

  const websocketFailureHandling = new RegExp(
    String.raw`if \(aborted \|\| \(isCodexNonTransportError\(error\) && !connectionLimitBeforeStart\)\) \{[\s\S]*?recordWebSocketFailure\((${sessionIdExpression}), error\);[\s\S]*?recordWebSocketSseFallback\(\1\);\s*break;`,
  )

  const idleTtlDefinition = 'const SESSION_WEBSOCKET_CACHE_TTL_MS = 5 * 60 * 1000;'
  const transportDefinition = 'const transport = options?.transport || "auto";'

  if (!source.includes(idleTtlDefinition)) {
    throw new Error('openai-codex-responses source no longer defines SESSION_WEBSOCKET_CACHE_TTL_MS')
  }

  if (!source.includes(transportDefinition)) {
    throw new Error('openai-codex-responses source no longer defines transport')
  }

  for (const pattern of [retryVariables, connectionLimitRetry, websocketFailureHandling]) {
    if (!pattern.test(source)) {
      throw new Error('openai-codex-responses source no longer supports the WebSocket transport patch')
    }
  }

  return source
    .replace(
      transportDefinition,
      'const transport = (process.env.CLIPROXYAPI_TRANSPORT || options?.transport || "auto");\n            options = options ? { ...options, transport } : { transport };',
    )
    .replace(
      retryVariables,
      `let websocketRetries = 0;
                const maxWebSocketRetries = Number.isFinite(options?.maxRetries)
                    ? Math.min(Math.max(0, Math.floor(options.maxRetries)), 5)
                    : 3;`,
    )
    .replace(connectionLimitRetry, '')
    .replace(
      websocketFailureHandling,
      (
        _match,
        activeSessionId: string,
      ) => `if (aborted || (isCodexNonTransportError(error) && !connectionLimitBeforeStart)) {
                            throw error;
                        }
                        if (!websocketStarted && websocketRetries < maxWebSocketRetries) {
                            websocketRetries++;
                            continue;
                        }
                        appendAssistantMessageDiagnostic(output, createAssistantMessageDiagnostic("provider_transport_failure", error, {
                            configuredTransport: transport,
                            fallbackTransport: websocketStarted ? undefined : "sse",
                            eventsEmitted: websocketStarted,
                            phase: websocketStarted ? "after_message_stream_start" : "before_message_stream_start",
                            requestBytes: new TextEncoder().encode(bodyJson).byteLength,
                        }));
                        recordWebSocketFailure(${activeSessionId}, error);
                        if (websocketStarted) {
                            throw error;
                        }
                        recordWebSocketSseFallback(${activeSessionId});
                        break;`,
    )
    .replace(
      idleTtlDefinition,
      'const SESSION_WEBSOCKET_CACHE_TTL_MS = (() => { const raw = Number.parseInt(process.env.CLIPROXYAPI_WS_IDLE_TTL_MS || "", 10); return Number.isFinite(raw) && raw > 0 && raw <= 2147483647 ? raw : 30 * 60 * 1000; })();',
    )
}

export function patchCodexSource(source: string, providerIds: string[], options: PatchCodexSourceOptions = {}): string {
  let src = source

  if (!/function extractAccountId\(token\) \{/.test(src)) {
    throw new Error('openai-codex-responses source no longer contains extractAccountId(token)')
  }

  src = src.replace(/function extractAccountId\(token\) \{[\s\S]*?\n\}/, EXTRACT_ACCOUNT_ID_PATCH)

  if (!src.includes(`headers.set("chatgpt-account-id", accountId);`)) {
    throw new Error('openai-codex-responses source no longer sets chatgpt-account-id')
  }

  src = src.replace(
    `headers.set("chatgpt-account-id", accountId);`,
    `if (accountId) {\n        headers.set("chatgpt-account-id", accountId);\n    }`,
  )

  const providersMatch = src.match(/const CODEX_TOOL_CALL_PROVIDERS = new Set\(\[([^\]]*)\]\);/)

  if (!providersMatch) {
    throw new Error('openai-codex-responses source no longer defines CODEX_TOOL_CALL_PROVIDERS')
  }

  const existing = providersMatch[1]

  const extras = providerIds
    .filter(id => id.trim())
    .map(id => JSON.stringify(id.trim()))
    .join(', ')

  src = src.replace(
    /const CODEX_TOOL_CALL_PROVIDERS = new Set\(\[([^\]]*)\]\);/,
    `const CODEX_TOOL_CALL_PROVIDERS = new Set([${existing}${extras
      ? `, ${extras}`
      : ''}]);`,
  )

  // Keep assistant message api metadata aligned with the registered custom api id.
  src = src.replaceAll(`api: "openai-codex-responses"`, `api: ${JSON.stringify(CLIPROXYAPI_CODEX_API)}`)

  // CLIProxyAPI prefers a persistent WebSocket transport. Reconnect before the
  // response starts, and gracefully fall back to SSE if retries are exhausted.
  // Cache-preserving thinking level changes (pi 1.3.0 openai-responses parity).
  // Requires a shared converter that honors configurationUpdateEffort; skipped
  // when the source already implements the resolver with upstream wiring.
  if (options.supportsConfigurationUpdate === true && !hasNativeMidConvoEffort(source)) {
    src = patchMidConvoEffort(src)
  }

  src = patchWebSocketTransport(src)

  // The generated module lives outside the original source map directory.
  src = src.replace(/^\/\/# sourceMappingURL=.*$/gm, '')

  return src
}

export function computePatchedModuleCachePath(
  originalPath: string,
  patchedSource: string,
  cacheDir: string = join(tmpdir(), 'pi-cliproxyapi'),
): string {
  const hash = createHash('sha1')
    .update('resolved-imports-v2\n')
    .update(originalPath)
    .update('\n')
    .update(patchedSource)
    .digest('hex')
    .slice(0, 16)
  return join(cacheDir, `openai-codex-responses-cpa-${hash}.mjs`)
}
