import type { Context } from '@earendil-works/pi-ai'

interface TranscriptMessage {
  role?: string
  content?: unknown
  sections?: Record<string, string | null | undefined>
  toolsAdded?: unknown[]
  toolsRemoved?: Array<{ name: string }>
  [key: string]: unknown
}

function isGptModelId(id: unknown): boolean {
  return typeof id === 'string' && id.trim().toLowerCase().startsWith('gpt-')
}

function extractContentText(content: unknown, preserveWhitespace: boolean): string {
  if (typeof content === 'string') {
    return preserveWhitespace
      ? content
      : content.trim()
  }

  if (Array.isArray(content)) {
    const parts = content
      .filter(b => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map(b => b.text as string)
    return (preserveWhitespace
      ? parts
      : parts.map(text => text.trim()).filter(Boolean)).join('\n')
  }

  return ''
}

/** Tool declarations by name; entries without a name are skipped. */
function namedTools(declarations: unknown): Map<string, unknown> {
  const tools = new Map<string, unknown>()

  if (!Array.isArray(declarations))
    return tools

  for (const tool of declarations) {
    if (tool && typeof tool === 'object' && 'name' in tool && typeof tool.name === 'string')
      tools.set(tool.name, tool)
  }

  return tools
}

/** Applies the section updates of one system message: `null` removes a section, text replaces it. */
function applySections(
  sections: Map<string, string>,
  updates: TranscriptMessage['sections'],
  preserveWhitespace: boolean,
): void {
  if (!updates || typeof updates !== 'object')
    return

  for (const [name, text] of Object.entries(updates)) {
    if (text === null || text === undefined) {
      sections.delete(name)
      continue
    }

    if (typeof text !== 'string')
      continue

    const section = preserveWhitespace
      ? text
      : text.trim()

    if (section)
      sections.set(name, section)
  }
}

/** The system prompt and tools that the system messages of a transcript add up to, in order. */
function collectSystem(
  systemMessages: TranscriptMessage[],
  initialTools: unknown,
  preserveWhitespace: boolean,
): { prompt: string, tools: unknown[] } {
  const texts: string[] = []
  const sections = new Map<string, string>()
  const tools = namedTools(initialTools)

  for (const message of systemMessages) {
    texts.push(extractContentText(message.content, preserveWhitespace))
    applySections(sections, message.sections, preserveWhitespace)

    for (const name of namedTools(message.toolsRemoved).keys())
      tools.delete(name)

    for (const [name, tool] of namedTools(message.toolsAdded))
      tools.set(name, tool)
  }

  return {
    prompt: [
      ...texts,
      ...sections.values(),
    ].filter(Boolean).join('\n\n'),
    tools: [
      ...tools.values(),
    ],
  }
}

/**
 * Adapt a pi >=0.86.0 TranscriptContext into a classic Context with top-level systemPrompt and tools.
 *
 * In pi >=0.86.0, custom provider stream handlers receive a normalized TranscriptContext where
 * system prompt sections and tool declarations are encoded into system messages inside context.messages.
 * Classic openai-codex-responses expects context.systemPrompt and context.tools, and fails when
 * encountering system messages inside context.messages during token estimation or payload generation.
 */
export function adaptTranscriptContext(
  context: Context | { messages?: unknown[], [key: string]: unknown },
  preserveSystemWhitespace = false,
): Context {
  if (!context || !Array.isArray(context.messages))
    return context as Context

  const messages = (context.messages as TranscriptMessage[]).filter(message => message && typeof message === 'object')
  const systemMessages = messages.filter(message => message.role === 'system')

  if (systemMessages.length === 0)
    return context as Context

  const system = collectSystem(systemMessages, context.tools, preserveSystemWhitespace)

  const fallbackPrompt = typeof context.systemPrompt === 'string'
    ? context.systemPrompt
    : undefined

  const fallbackTools = Array.isArray(context.tools) && context.tools.length > 0
    ? context.tools
    : undefined

  const tools = system.tools.length > 0
    ? system.tools
    : fallbackTools

  return {
    ...(context as Record<string, unknown>),
    systemPrompt: system.prompt || fallbackPrompt,
    tools: tools as Context['tools'],
    messages: messages.filter(message => message.role !== 'system') as Context['messages'],
  }
}

/**
 * Ensure a classic context with top-level systemPrompt/tools is represented as a TranscriptContext.
 * If the context already contains a system message in context.messages, it is returned untouched.
 */
export function ensureTranscriptContext(context: Context | { messages?: unknown[], [key: string]: unknown }): Context {
  if (!context || !Array.isArray(context.messages))
    return context as Context

  const hasSystemMessage = (context.messages as Array<{ role?: string }>).some(m => m && m.role === 'system')

  if (hasSystemMessage)
    return context as Context

  const hasSystemPrompt = typeof context.systemPrompt === 'string' && context.systemPrompt.length > 0
  const hasTools = Array.isArray(context.tools) && context.tools.length > 0

  if (!hasSystemPrompt && !hasTools)
    return context as Context

  return {
    ...(context as Record<string, unknown>),
    messages: [
      {
        role: 'system',
        content: context.systemPrompt ?? '',
        ...(hasTools
          ? { toolsAdded: context.tools }
          : {}),
        timestamp: 0,
      },
      ...context.messages,
    ] as Context['messages'],
  }
}

export function supportsTranscriptSource(source: string): boolean {
  return source.includes('resolveTranscriptTools') || source.includes('resolveTranscript')
}

export function adaptContextForModule(
  context: Context | { messages?: unknown[], [key: string]: unknown },
  supportsTranscript: boolean,
): Context {
  return supportsTranscript
    ? ensureTranscriptContext(context)
    : adaptTranscriptContext(context)
}

function matchesInputText(content: unknown, text: string): boolean {
  if (typeof content === 'string')
    return content === text
  return (
    Array.isArray(content)
    && content.every(part => part?.type === 'input_text' && typeof part.text === 'string')
    && content.map(part => part.text).join('') === text
  )
}

export function moveGptInstructionsToInput(
  body: Record<string, unknown>,
  builtInstructions: unknown,
  legacyContext?: Context,
): Record<string, unknown> {
  if (!isGptModelId(body.model))
    return body

  const { input, instructions, ...rest } = body

  if (input !== undefined && typeof input !== 'string' && !Array.isArray(input))
    return body

  const messages
    = typeof input === 'string'
      ? [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: input },
            ],
          },
        ]
      : (input ?? [])

  let prompt = instructions === undefined
    ? builtInstructions
    : instructions

  if (legacyContext && (instructions === undefined || instructions === builtInstructions)) {
    // Recover whitespace only for the outgoing GPT prompt, not the classic context or hook replacements.
    const legacyPrompt = adaptTranscriptContext(legacyContext, true).systemPrompt
    if (legacyPrompt?.trim())
      prompt = legacyPrompt
  }

  const text = typeof prompt === 'string' && prompt.trim()
    ? prompt
    : 'You are a helpful assistant.'

  // An unrelated leading developer message must not replace the base prompt.
  const first = messages[0]

  if (
    instructions === undefined
    && first?.role === 'developer'
    && (first.type === undefined || first.type === 'message')
    && (typeof first.content === 'string' || Array.isArray(first.content))
    && (builtInstructions === undefined || matchesInputText(first.content, text))
  ) {
    return body
  }

  return {
    ...rest,
    input: [
      {
        type: 'message',
        role: 'developer',
        content: [
          { type: 'input_text', text },
        ],
      },
      ...messages,
    ],
  }
}
