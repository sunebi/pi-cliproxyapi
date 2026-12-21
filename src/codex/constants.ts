import { join } from 'node:path'

export const CLIPROXYAPI_CODEX_API = 'cliproxyapi-codex-responses' as const

/** Request-level reasoning.effort pinned while configuration_update items carry the level. */
export const MID_CONVO_BASELINE_EFFORT = 'medium'

export const ASSISTANT_ITEM_TYPES = new Set([
  'reasoning',
  'message',
  'function_call',
  'custom_tool_call',
  'tool_search_call',
  'web_search_call',
  'programmatic_tool_calling',
])

export const IMPORT_FROM_SPECIFIER = /from\s+(["'])([^"']+)\1/g

export const CODEX_MODULE_RELATIVE = join(
  'node_modules',
  '@earendil-works',
  'pi-ai',
  'dist',
  'api',
  'openai-codex-responses.js',
)

export const CODEX_MODULE_FLAT_RELATIVE = join(
  'node_modules',
  '@earendil-works',
  'pi-ai',
  'dist',
  'openai-codex-responses.js',
)

export const CODEX_DIST_SUBPATHS = [
  join('dist', 'api', 'openai-codex-responses.js'),
  join('dist', 'openai-codex-responses.js'),
] as const
