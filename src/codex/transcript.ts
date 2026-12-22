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
  if (!context || !Array.isArray(context.messages)) {
    return context as Context
  }

  const rawMessages = context.messages as TranscriptMessage[]
  const hasSystemMessage = rawMessages.some(m => m && m.role === 'system')

  if (!hasSystemMessage) {
    return context as Context
  }

  let leadingText = ''
  const sections = new Map<string, string>()
  const toolsMap = new Map<string, unknown>()

  if (Array.isArray(context.tools)) {
    for (const tool of context.tools) {
      if (tool && typeof tool === 'object' && 'name' in tool && typeof tool.name === 'string') {
        toolsMap.set(tool.name, tool)
      }
    }
  }

  const nonSystemMessages: unknown[] = []

  for (const msg of rawMessages) {
    if (!msg || typeof msg !== 'object')
      continue

    if (msg.role === 'system') {
      const text = extractContentText(msg.content, preserveSystemWhitespace)

      if (text) {
        leadingText = leadingText
          ? `${leadingText}\n\n${text}`
          : text
      }

      if (msg.sections && typeof msg.sections === 'object') {
        for (const [name, sectionText] of Object.entries(msg.sections)) {
          if (sectionText === null || sectionText === undefined) {
            sections.delete(name)
          }
          else if (typeof sectionText === 'string') {
            const section = preserveSystemWhitespace
              ? sectionText
              : sectionText.trim()
            if (section)
              sections.set(name, section)
          }
        }
      }

      if (Array.isArray(msg.toolsRemoved)) {
        for (const tool of msg.toolsRemoved) {
          if (tool && typeof tool.name === 'string') {
            toolsMap.delete(tool.name)
          }
        }
      }

      if (Array.isArray(msg.toolsAdded)) {
        for (const tool of msg.toolsAdded) {
          if (tool && typeof tool === 'object' && 'name' in tool && typeof tool.name === 'string') {
            toolsMap.set(tool.name, tool)
          }
        }
      }
    }
    else {
      nonSystemMessages.push(msg)
    }
  }

  const sectionParts = [
    ...sections.values(),
  ]

  const extractedSystemPrompt = [leadingText, ...sectionParts].filter(Boolean).join('\n\n')

  const finalSystemPrompt
    = extractedSystemPrompt || (typeof context.systemPrompt === 'string'
      ? context.systemPrompt
      : undefined)

  const finalTools
    = toolsMap.size > 0
      ? [
          ...toolsMap.values(),
        ]
      : Array.isArray(context.tools) && context.tools.length > 0
        ? context.tools
        : undefined

  return {
    ...(context as Record<string, unknown>),
    systemPrompt: finalSystemPrompt,
    tools: finalTools as Context['tools'],
    messages: nonSystemMessages as Context['messages'],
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
