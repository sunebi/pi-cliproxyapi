import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'

import type { CliproxyCodexStreamSimple } from './load.ts'

import { beforeAll, describe, expect, it } from 'vitest'

import {
  applyServiceTierPayloadHook,
  loadCliproxyCodexStreams,
  withServiceTier,
  wrapStreamForServiceTier,
} from './load.ts'
import { adaptContextForModule, adaptTranscriptContext } from './transcript.ts'

interface CapturedRequest {
  url: string
  body: Record<string, any>
}

function cannedSseFetch(captured: CapturedRequest[]): typeof fetch {
  return async (input, init) => {
    const rawBody = init?.body
    let text: string

    if (typeof rawBody === 'string') {
      text = rawBody
    }
    else if (rawBody instanceof Uint8Array) {
      const { zstdDecompressSync } = await import('node:zlib')
      text = zstdDecompressSync(rawBody).toString('utf8')
    }
    else {
      text = '{}'
    }

    captured.push({
      url: String(input),
      body: JSON.parse(text),
    })

    const messageItem = {
      type: 'message',
      id: `msg_turn_${captured.length}`,
      role: 'assistant',
      content: [
        { type: 'output_text', text: `reply ${captured.length}`, annotations: [] },
      ],
      status: 'completed',
    }

    const events = [
      { type: 'response.output_item.done', output_index: 0, item: messageItem },
      {
        type: 'response.completed',
        response: {
          id: `resp_turn_${captured.length}`,
          status: 'completed',
          output: [messageItem],
          usage: {
            input_tokens: 12,
            output_tokens: 3,
            total_tokens: 15,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 1 },
          },
        },
      },
    ]

    const payload = `${events.map(event => `data: ${JSON.stringify(event)}`).join('\n\n')}\n\n`

    return new Response(payload, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }
}

function midConvoModel(supportsMidConvoEffort: boolean): any {
  return {
    id: 'gpt-6-sol',
    name: 'GPT-6 Sol',
    api: 'cliproxyapi-codex-responses',
    provider: 'cliproxyapi',
    baseUrl: 'http://127.0.0.1:8317',
    reasoning: true,
    input: ['text'],
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: 272000,
    maxTokens: 128000,
    thinkingLevelMap: {
      off: 'none',
      low: 'low',
      medium: 'medium',
      high: 'high',
    },
    ...(supportsMidConvoEffort
      ? {
          compat: { supportsMidConvoEffort: true },
        }
      : {}),
  }
}

function systemMessage(): any {
  return { role: 'system', content: 'You are a test harness.', timestamp: 0 }
}

function userMessage(text: string): any {
  return {
    role: 'user',
    content: [
      { type: 'text', text },
    ],
    timestamp: Date.now(),
  }
}

function developerItem(text: string) {
  return {
    type: 'message',
    role: 'developer',
    content: [
      { type: 'input_text', text },
    ],
  }
}

function configurationUpdates(body: Record<string, any>): string[] {
  const input = Array.isArray(body.input)
    ? body.input
    : []
  return input.filter((item: any) => item?.type === 'configuration_update').map((item: any) => item.reasoning?.effort)
}

function configurationUpdateIndices(body: Record<string, any>): number[] {
  const input = Array.isArray(body.input)
    ? body.input
    : []
  return input.flatMap((item: any, index: number) => (item?.type === 'configuration_update'
    ? [index]
    : []))
}

function wireUserItemIndex(body: Record<string, any>, text: string): number {
  const input = Array.isArray(body.input)
    ? body.input
    : []
  return input.findIndex((item: any) => {
    if (item?.role === 'user')
      return JSON.stringify(item).includes(text)
    return (
      Array.isArray(item?.content)
      && item.content.some((c: any) => c?.type === 'input_text' && String(c.text ?? '').includes(text))
    )
  })
}

const model = {
  id: 'gpt-5.4',
  provider: 'cliproxyapi',
} as Model<Api>

describe('prompt caching for GPT Responses', () => {
  // The first load patches and imports pi-ai's Codex module, which takes over 5 s on a cold Windows runner.
  beforeAll(async () => {
    await loadCliproxyCodexStreams()
  }, 30_000)

  const systemPrompt = '  Follow the project\'s rules.\n\n'

  const sseOptions = (captured: CapturedRequest[]): SimpleStreamOptions => ({
    apiKey: 'sk-test',
    transport: 'sse',
    fetch: cannedSseFetch(captured),
    sessionId: 'gpt-prompt-test',
  })

  it.each([
    { id: '  GpT-6-sol  ', prompt: systemPrompt, developer: systemPrompt },
    { id: 'gpt-6-sol', prompt: ' \n\t', developer: 'You are a helpful assistant.' },
    { id: 'custom-gpt-6-sol', prompt: systemPrompt, developer: undefined },
  ])('serializes the base prompt for $id', async ({ id, prompt, developer }) => {
    const streams = await loadCliproxyCodexStreams()
    const captured: CapturedRequest[] = []

    const result = await streams
      .streamSimple(
        {
          ...midConvoModel(false),
          id,
        },
        {
          systemPrompt: prompt,
          messages: [
            userMessage('question'),
          ],
          tools: [
            {
              name: 'read',
              description: 'Read a file',
              parameters: { type: 'object', properties: {} },
            },
          ],
        },
        sseOptions(captured),
      )
      .result()

    expect(result.errorMessage).toBeUndefined()
    expect(captured).toHaveLength(1)
    const { body } = captured[0]!

    expect(body.model).toBe(id)
    expect(body.prompt_cache_key).toBe('gpt-prompt-test')

    expect(body.tools).toEqual([
      expect.objectContaining({ type: 'function', name: 'read' }),
    ])

    const user = {
      role: 'user',
      content: [
        { type: 'input_text', text: 'question' },
      ],
    }

    if (developer === undefined) {
      expect(body.instructions).toBe(prompt)
      expect(body.input).toEqual([user])
    }
    else {
      expect(body).not.toHaveProperty('instructions')
      expect(body.input).toEqual([
        developerItem(developer),
        user,
      ])
    }
  })

  it.each(['priority', 'ultrafast'] as const)('applies %s before the caller\'s SSE payload hook', async (tier) => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'], {
      resolveServiceTier: () => tier,
    })

    const captured: CapturedRequest[] = []

    const leading = [
      developerItem('first rule'),
      developerItem('second rule'),
    ]

    const update = developerItem('mid-session rule')

    const result = await streams
      .stream(
        {
          ...midConvoModel(false),
          id: 'other-model',
        },
        {
          messages: [
            userMessage('first'),
            userMessage('second'),
          ],
        },
        {
          ...sseOptions(captured),
          onPayload: async (payload) => {
            const body = payload as Record<string, any>

            expect(body.service_tier).toBe(tier)
            const [first, second] = body.input

            return {
              ...body,
              model: 'gpt-hook-model',
              instructions: systemPrompt,
              service_tier: 'default',
              input: [...leading, first, update, second],
            }
          },
        },
      )
      .result()

    expect(result.errorMessage).toBeUndefined()
    const { body } = captured[0]!

    expect(body.model).toBe('gpt-hook-model')
    expect(body.service_tier).toBe('default')
    expect(body).not.toHaveProperty('instructions')

    expect(body.input).toEqual([
      developerItem(systemPrompt),
      ...leading,
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'first' },
        ],
      },
      update,
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'second' },
        ],
      },
    ])
  })

  it('restores the base prompt before an existing transcript developer message when a hook deletes instructions', async () => {
    const streams = await loadCliproxyCodexStreams()
    const captured: CapturedRequest[] = []
    const extra = 'Keep answers concise.'

    const result = await streams
      .rawStreamSimple(
        {
          ...midConvoModel(false),
          compat: { supportsMidConvoSystemMessages: true },
        },
        {
          messages: [
            {
              ...systemMessage(),
              content: systemPrompt,
            },
            {
              ...systemMessage(),
              content: extra,
            },
            userMessage('question'),
          ],
        },
        {
          ...sseOptions(captured),
          onPayload: (payload) => {
            const body = payload as Record<string, any>

            delete body.instructions

            return {
              ...body,
              input: body.input.map((item: object) => ({ ...item })),
            }
          },
        },
      )
      .result()

    expect(result.errorMessage).toBeUndefined()
    const { body } = captured[0]!

    expect(body).not.toHaveProperty('instructions')

    expect(body.input).toEqual([
      developerItem(systemPrompt),
      { role: 'developer', content: extra },
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'question' },
        ],
      },
    ])
  })

  const additionalTools = { type: 'additional_tools', role: 'developer', tools: [] }
  const explicitDeveloper = developerItem(systemPrompt)
  const implicitDeveloper = { role: 'developer', content: systemPrompt }

  it.each([
    {
      name: 'instructions are deleted',
      remove: true,
      prefix: [],
      expected: [
        developerItem(systemPrompt),
      ],
    },
    {
      name: 'instructions are unset and a developer-role tool item leads',
      prefix: [additionalTools],
      expected: [
        developerItem(systemPrompt),
        additionalTools,
      ],
    },
    {
      name: 'the base is moved to a typed developer message',
      prefix: [explicitDeveloper],
      expected: [explicitDeveloper],
    },
    {
      name: 'the base is moved to an untyped developer message',
      prefix: [implicitDeveloper],
      expected: [implicitDeveloper],
    },
  ])('preserves a base prompt after an in-place hook when $name', async ({ remove, prefix, expected }) => {
    const streams = await loadCliproxyCodexStreams()
    const captured: CapturedRequest[] = []

    const result = await streams
      .rawStreamSimple(
        midConvoModel(false),
        {
          systemPrompt,
          messages: [
            userMessage('question'),
          ],
        },
        {
          ...sseOptions(captured),
          onPayload: (payload) => {
            const body = payload as Record<string, any>

            if (remove)
              delete body.instructions
            else body.instructions = undefined

            body.input.unshift(...prefix)
          },
        },
      )
      .result()

    expect(result.errorMessage).toBeUndefined()
    const { body } = captured[0]!

    expect(body).not.toHaveProperty('instructions')

    expect(body.input).toEqual([
      ...expected,
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'question' },
        ],
      },
    ])
  })

  it('keeps text input supplied by a raw stream payload hook', async () => {
    const streams = await loadCliproxyCodexStreams()
    const captured: CapturedRequest[] = []

    const result = await streams
      .rawStream(
        midConvoModel(false),
        { messages: [] },
        {
          ...sseOptions(captured),
          onPayload: payload => ({ ...(payload as object), instructions: systemPrompt, input: 'question' }),
        },
      )
      .result()

    expect(result.errorMessage).toBeUndefined()
    const { body } = captured[0]!

    expect(body).not.toHaveProperty('instructions')

    expect(body.input).toEqual([
      developerItem(systemPrompt),
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'question' },
        ],
      },
    ])
  })

  it('can recover verbatim legacy text without changing the classic adaptation', () => {
    const context = {
      messages: [
        {
          ...systemMessage(),
          content: [
            { type: 'text', text: systemPrompt },
          ],
          sections: { rule: ' rule ' },
        },
      ],
    }

    expect(adaptContextForModule(context, false).systemPrompt).toBe('Follow the project\'s rules.\n\nrule')
    expect(adaptTranscriptContext(context, true).systemPrompt).toBe(`${systemPrompt}\n\n rule `)
  })
})

describe('mid-convo effort streams', () => {
  it('promotes the first effort to the request level and keeps later changes before their user message', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    const captured: CapturedRequest[] = []
    const fetchImpl = cannedSseFetch(captured)
    const model = midConvoModel(true)

    const first = await streams
      .streamSimple(model, {
        messages: [
          systemMessage(),
          userMessage('first question'),
        ],
      }, {
        apiKey: 'sk-test',
        transport: 'sse',
        reasoning: 'low',
        fetch: fetchImpl,
        sessionId: 'mid-convo-test',
      } as any)
      .result()

    expect(first.errorMessage).toBeUndefined()
    expect(first.providerThinkingLevel).toBe('low')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning?.effort).toBe('low')
    expect(configurationUpdates(captured[0]!.body)).toEqual([])
    expect(captured[0]!.body.prompt_cache_key).toBe('mid-convo-test')

    const second = await streams
      .streamSimple(
        model,
        {
          messages: [
            systemMessage(),
            userMessage('first question'),
            first,
            userMessage('second question'),
          ],
        },
        {
          apiKey: 'sk-test',
          transport: 'sse',
          reasoning: 'high',
          fetch: fetchImpl,
          sessionId: 'mid-convo-test',
        } as any,
      )
      .result()

    expect(second.errorMessage).toBeUndefined()
    expect(second.providerThinkingLevel).toBe('high')
    expect(captured).toHaveLength(2)
    expect(captured[1]!.body.reasoning?.effort).toBe('low')
    expect(configurationUpdates(captured[1]!.body)).toEqual(['high'])
    const updateIndex = configurationUpdateIndices(captured[1]!.body)[0]!

    expect(wireUserItemIndex(captured[1]!.body, 'second question')).toBe(updateIndex + 1)
    expect(captured[1]!.body.prompt_cache_key).toBe('mid-convo-test')

    const third = await streams
      .streamSimple(
        model,
        {
          messages: [
            systemMessage(),
            userMessage('first question'),
            first,
            userMessage('second question'),
            second,
            userMessage('third question'),
          ],
        },
        {
          apiKey: 'sk-test',
          transport: 'sse',
          reasoning: 'high',
          fetch: fetchImpl,
          sessionId: 'mid-convo-test',
        } as any,
      )
      .result()

    expect(third.errorMessage).toBeUndefined()
    expect(captured).toHaveLength(3)
    expect(captured[2]!.body.reasoning?.effort).toBe('low')
    expect(configurationUpdates(captured[2]!.body)).toEqual(['high'])
    const replayedUpdateIndex = configurationUpdateIndices(captured[2]!.body)[0]!

    expect(wireUserItemIndex(captured[2]!.body, 'second question')).toBe(replayedUpdateIndex + 1)
  })

  it('keeps request-level effort for models without the compat flag', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    const captured: CapturedRequest[] = []

    const result = await streams
      .streamSimple(midConvoModel(false), {
        messages: [
          systemMessage(),
          userMessage('question'),
        ],
      }, {
        apiKey: 'sk-test',
        transport: 'sse',
        reasoning: 'high',
        fetch: cannedSseFetch(captured),
        sessionId: 'classic-test',
      } as any)
      .result()

    expect(result.errorMessage).toBeUndefined()
    expect(result.providerThinkingLevel).toBeUndefined()
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning?.effort).toBe('high')
    expect(configurationUpdates(captured[0]!.body)).toEqual([])
  })

  it('keeps request-level effort when thinking is off', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    const captured: CapturedRequest[] = []

    const result = await streams
      .streamSimple(midConvoModel(true), {
        messages: [
          systemMessage(),
          userMessage('question'),
        ],
      }, {
        apiKey: 'sk-test',
        transport: 'sse',
        reasoning: 'off',
        fetch: cannedSseFetch(captured),
        sessionId: 'off-test',
      } as any)
      .result()

    expect(result.errorMessage).toBeUndefined()
    expect(result.providerThinkingLevel).toBeUndefined()
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning?.effort).toBe('none')
    expect(configurationUpdates(captured[0]!.body)).toEqual([])
  })

  it('does not emit an update for a raw none effort when off is unsupported', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    const captured: CapturedRequest[] = []
    const model = midConvoModel(true)

    model.thinkingLevelMap = {
      off: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
    }

    const result = await streams
      .stream(model, {
        messages: [
          systemMessage(),
          userMessage('question'),
        ],
      }, {
        apiKey: 'sk-test',
        transport: 'sse',
        reasoningEffort: 'none',
        fetch: cannedSseFetch(captured),
        sessionId: 'none-test',
      } as any)
      .result()

    expect(result.errorMessage).toBeUndefined()
    expect(result.providerThinkingLevel).toBeUndefined()
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning).toBeUndefined()
    expect(configurationUpdates(captured[0]!.body)).toEqual([])
  })

  it('carries a raw none effort through a nonidentity off mapping', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])
    const captured: CapturedRequest[] = []
    const model = midConvoModel(true)

    model.thinkingLevelMap = {
      off: 'low',
      low: 'low',
      medium: 'medium',
      high: 'high',
    }

    const result = await streams
      .stream(model, {
        messages: [
          systemMessage(),
          userMessage('question'),
        ],
      }, {
        apiKey: 'sk-test',
        transport: 'sse',
        reasoningEffort: 'none',
        fetch: cannedSseFetch(captured),
        sessionId: 'none-mapped-test',
      } as any)
      .result()

    expect(result.errorMessage).toBeUndefined()
    expect(result.providerThinkingLevel).toBe('low')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning?.effort).toBe('low')
    expect(configurationUpdates(captured[0]!.body)).toEqual([])
  })

  it('continues websocket on reasoning changes but resends full input on a developer prompt or model change', async () => {
    const sentFrames: Array<Record<string, any>> = []
    let connections = 0

    class FakeWebSocket extends EventTarget {
      readyState = 0

      constructor(_url: string, _options?: unknown) {
        super()
        connections += 1

        queueMicrotask(() => {
          this.readyState = 1
          this.dispatchEvent(new Event('open'))
        })
      }

      send(data: string): void {
        const frame = JSON.parse(data) as Record<string, any>

        sentFrames.push(frame)
        const turn = sentFrames.length

        const messageItem = {
          type: 'message',
          id: `msg_ws_${turn}`,
          role: 'assistant',
          content: [
            { type: 'output_text', text: `ws reply ${turn}`, annotations: [] },
          ],
          status: 'completed',
        }

        const events = [
          { type: 'response.output_item.done', output_index: 0, item: messageItem },
          {
            type: 'response.completed',
            response: {
              id: `resp_ws_${turn}`,
              status: 'completed',
              output: [messageItem],
              usage: {
                input_tokens: 9,
                output_tokens: 2,
                total_tokens: 11,
                input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 1 },
              },
            },
          },
        ]

        queueMicrotask(() => {
          for (const event of events) {
            this.dispatchEvent(new MessageEvent('message', {
              data: JSON.stringify(event),
            }))
          }
        })
      }

      close(): void {
        this.readyState = 3
      }
    }

    const originalWebSocket = globalThis.WebSocket
    const originalTransport = process.env.CLIPROXYAPI_TRANSPORT;

    (globalThis as any).WebSocket = FakeWebSocket
    process.env.CLIPROXYAPI_TRANSPORT = 'websocket-cached'

    try {
      const streams = await loadCliproxyCodexStreams(['cliproxyapi'], {
        resolveServiceTier: () => 'ultrafast',
      })
      try {
        const model = midConvoModel(true)
        const sessionId = `ws-mid-convo-${Date.now()}`
        const history: Context['messages'] = []
        let prompt = 'You are a test harness.'

        const turn = async (question: string, reasoning: 'low' | 'high', turnModel = model) => {
          history.push(userMessage(question))
          const context = { systemPrompt: prompt, messages: history }

          const result = await streams
            .streamSimple(turnModel, context, { apiKey: 'sk-test', sessionId, reasoning })
            .result()

          expect(result.errorMessage).toBeUndefined()
          expect(result.providerThinkingLevel).toBe(reasoning)
          history.push(result)
          const frame = sentFrames.at(-1)!

          expect(frame).not.toHaveProperty('instructions')
          expect(frame.prompt_cache_key).toBe(sessionId)
          expect(frame.service_tier).toBe('ultrafast')

          return frame
        }

        const first = await turn('first question', 'low')

        expect(first.type).toBe('response.create')
        expect(first.reasoning?.effort).toBe('low')
        expect(configurationUpdates(first)).toEqual([])
        expect(first).not.toHaveProperty('previous_response_id')
        expect(first.input[0]).toEqual(developerItem(prompt))
        expect(wireUserItemIndex(first, 'first question')).toBe(1)

        const second = await turn('second question', 'high')

        expect(second.previous_response_id).toBe('resp_ws_1')
        expect(second.reasoning?.effort).toBe('low')
        expect(second.input).toHaveLength(2)
        expect(configurationUpdates(second)).toEqual(['high'])
        expect(wireUserItemIndex(second, 'second question')).toBe(1)

        prompt = 'A changed base prompt.'
        const third = await turn('third question', 'high')
        const fourth = await turn('fourth question', 'high', { ...model, id: 'gpt-other-model' })

        expect(fourth.model).toBe('gpt-other-model')

        for (const [frame, latestQuestion] of [
          [third, 'third question'],
          [fourth, 'fourth question'],
        ] as const) {
          expect(frame).not.toHaveProperty('previous_response_id')
          expect(frame.input[0]).toEqual(developerItem(prompt))
          expect(wireUserItemIndex(frame, 'first question')).toBe(1)
          expect(wireUserItemIndex(frame, latestQuestion)).toBe(frame.input.length - 1)
        }

        expect(sentFrames).toHaveLength(4)
        expect(connections).toBe(1)
      }
      finally {
        streams.closeOpenAICodexWebSocketSessions()
      }
    }
    finally {
      (globalThis as any).WebSocket = originalWebSocket
      if (originalTransport === undefined) {
        delete process.env.CLIPROXYAPI_TRANSPORT
      }
      else {
        process.env.CLIPROXYAPI_TRANSPORT = originalTransport
      }
    }
  })
})

describe('loadCliproxyCodexStreams', () => {
  it('emits OpenAI custom grammar tools when compat.supportsOpenAIGrammarTools is enabled', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])

    const grammarTool = {
      name: 'codemode',
      description: 'Run JavaScript in a sandbox.',
      parameters: {
        type: 'object',
        required: ['code'],
        properties: {
          code: { type: 'string', description: 'Raw JavaScript source.' },
        },
      },
      constrainedSampling: {
        type: 'grammar',
        variants: { openai_lark: 'start: SOURCE\nSOURCE: /[\\s\\S]+/' },
      },
    }

    const enabledCaptured: CapturedRequest[] = []
    const rawScript = 'const q = "hello\\nworld";\nreturn await tools.memory_search({ query: q });'
    let turn = 0

    const customToolSseFetch = async (input: unknown, init?: RequestInit) => {
      const rawBody = init?.body
      let text: string

      if (typeof rawBody === 'string') {
        text = rawBody
      }
      else if (rawBody instanceof Uint8Array) {
        const { zstdDecompressSync } = await import('node:zlib')
        text = zstdDecompressSync(rawBody).toString('utf8')
      }
      else {
        text = '{}'
      }

      enabledCaptured.push({
        url: String(input),
        body: JSON.parse(text),
      })

      turn += 1

      const events
        = turn === 1
          ? [
              {
                type: 'response.output_item.added',
                output_index: 0,
                item: {
                  type: 'custom_tool_call',
                  id: 'ctc_1',
                  call_id: 'call_1',
                  name: 'codemode',
                  input: '',
                },
              },
              {
                type: 'response.custom_tool_call_input.delta',
                output_index: 0,
                delta: rawScript.slice(0, 24),
              },
              {
                type: 'response.custom_tool_call_input.delta',
                output_index: 0,
                delta: rawScript.slice(24),
              },
              {
                type: 'response.custom_tool_call_input.done',
                output_index: 0,
                input: rawScript,
              },
              {
                type: 'response.output_item.done',
                output_index: 0,
                item: {
                  type: 'custom_tool_call',
                  id: 'ctc_1',
                  call_id: 'call_1',
                  name: 'codemode',
                  input: rawScript,
                  status: 'completed',
                },
              },
              {
                type: 'response.completed',
                response: {
                  id: 'resp_ctc_1',
                  status: 'completed',
                  output: [
                    {
                      type: 'custom_tool_call',
                      id: 'ctc_1',
                      call_id: 'call_1',
                      name: 'codemode',
                      input: rawScript,
                      status: 'completed',
                    },
                  ],
                  usage: {
                    input_tokens: 10,
                    output_tokens: 8,
                    total_tokens: 18,
                    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
                    output_tokens_details: { reasoning_tokens: 0 },
                  },
                },
              },
            ]
          : [
              {
                type: 'response.output_item.done',
                output_index: 0,
                item: {
                  type: 'message',
                  id: 'msg_ctc_2',
                  role: 'assistant',
                  content: [
                    { type: 'output_text', text: 'done', annotations: [] },
                  ],
                  status: 'completed',
                },
              },
              {
                type: 'response.completed',
                response: {
                  id: 'resp_ctc_2',
                  status: 'completed',
                  output: [
                    {
                      type: 'message',
                      id: 'msg_ctc_2',
                      role: 'assistant',
                      content: [
                        { type: 'output_text', text: 'done', annotations: [] },
                      ],
                      status: 'completed',
                    },
                  ],
                  usage: {
                    input_tokens: 12,
                    output_tokens: 2,
                    total_tokens: 14,
                    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
                    output_tokens_details: { reasoning_tokens: 0 },
                  },
                },
              },
            ]

      const payload = `${events.map(event => `data: ${JSON.stringify(event)}`).join('\n\n')}\n\n`

      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }

    const enabledModel = {
      ...midConvoModel(true),
      compat: { supportsMidConvoEffort: true, supportsOpenAIGrammarTools: true },
    } as any

    const firstTurn = await streams
      .streamSimple(
        enabledModel,
        {
          systemPrompt: 'You are a test harness.',
          tools: [grammarTool],
          messages: [
            userMessage('run script'),
          ],
        } as any,
        {
          apiKey: 'sk-test',
          transport: 'sse',
          reasoning: 'low',
          fetch: customToolSseFetch,
          sessionId: 'grammar-enabled-test',
        } as any,
      )
      .result()

    expect(firstTurn.errorMessage).toBeUndefined()
    expect(enabledCaptured).toHaveLength(1)

    expect(enabledCaptured[0]!.body.tools).toEqual([
      {
        type: 'custom',
        name: 'codemode',
        description: 'Run JavaScript in a sandbox.',
        format: {
          type: 'grammar',
          syntax: 'lark',
          definition: 'start: SOURCE\nSOURCE: /[\\s\\S]+/',
        },
      },
    ])

    const toolCallBlock = firstTurn.content.find((block: any) => block.type === 'toolCall') as any

    expect(toolCallBlock).toMatchObject({
      type: 'toolCall',
      name: 'codemode',
      arguments: { code: rawScript },
    })

    const secondTurn = await streams
      .streamSimple(
        enabledModel,
        {
          systemPrompt: 'You are a test harness.',
          tools: [grammarTool],
          messages: [
            userMessage('run script'),
            firstTurn,
            {
              role: 'toolResult',
              toolCallId: toolCallBlock.id,
              toolName: 'codemode',
              content: [
                { type: 'text', text: 'ok' },
              ],
              isError: false,
              timestamp: Date.now(),
            },
          ],
        } as any,
        {
          apiKey: 'sk-test',
          transport: 'sse',
          reasoning: 'high',
          fetch: customToolSseFetch,
          sessionId: 'grammar-enabled-test',
        } as any,
      )
      .result()

    expect(secondTurn.errorMessage).toBeUndefined()
    expect(enabledCaptured).toHaveLength(2)
    const replayedInput = enabledCaptured[1]!.body.input as Array<Record<string, any>>

    expect(replayedInput.find(item => item.type === 'custom_tool_call')).toMatchObject({
      type: 'custom_tool_call',
      call_id: 'call_1',
      name: 'codemode',
      input: rawScript,
    })

    expect(replayedInput.find(item => item.type === 'custom_tool_call_output')).toMatchObject({
      type: 'custom_tool_call_output',
      call_id: 'call_1',
      output: 'ok',
    })

    expect(enabledCaptured[1]!.body.reasoning?.effort).toBe('low')
    expect(configurationUpdates(enabledCaptured[1]!.body)).toEqual(['high'])

    const disabledCaptured: CapturedRequest[] = []

    const disabledResult = await streams
      .streamSimple(
        midConvoModel(true),
        {
          systemPrompt: 'You are a test harness.',
          tools: [grammarTool],
          messages: [
            userMessage('run script'),
          ],
        } as any,
        {
          apiKey: 'sk-test',
          transport: 'sse',
          reasoning: 'high',
          fetch: cannedSseFetch(disabledCaptured),
          sessionId: 'grammar-disabled-test',
        } as any,
      )
      .result()

    expect(disabledResult.errorMessage).toBeUndefined()
    expect(disabledCaptured).toHaveLength(1)
    expect(disabledCaptured[0]!.body.tools?.[0]?.type).toBe('function')
  })

  it('still loads the patched module from the installed package graph', async () => {
    const streams = await loadCliproxyCodexStreams(['cliproxyapi'])

    expect(typeof streams.streamSimple).toBe('function')
    expect(typeof streams.stream).toBe('function')
    expect(streams.api).toBe('cliproxyapi-codex-responses')
  })
})

describe('fast stream wrapper', () => {
  it('passes options through unchanged when Fast is not effective', () => {
    let captured: SimpleStreamOptions | undefined
    const streamResult = {} as ReturnType<CliproxyCodexStreamSimple>

    const baseStream: CliproxyCodexStreamSimple = (_model, _context, options) => {
      captured = options
      return streamResult
    }

    const wrapped = wrapStreamForServiceTier(baseStream, () => undefined)
    const options: SimpleStreamOptions = { timeoutMs: 1234 }

    expect(wrapped(model, { messages: [] }, options)).toBe(streamResult)
    expect(captured).toBe(options)
  })

  it('preserves stream options and composes the Fast payload hook when enabled', async () => {
    let captured: SimpleStreamOptions | undefined
    let observed: unknown
    const streamResult = {} as ReturnType<CliproxyCodexStreamSimple>

    const baseStream: CliproxyCodexStreamSimple = (_model, _context, options) => {
      captured = options
      return streamResult
    }

    const wrapped = wrapStreamForServiceTier(baseStream, () => 'priority')

    const options: SimpleStreamOptions = {
      timeoutMs: 1234,
      onPayload: (payload) => {
        observed = payload
        return undefined
      },
    }

    expect(wrapped(model, { messages: [] }, options)).toBe(streamResult)
    expect(captured?.timeoutMs).toBe(1234)
    expect(captured).not.toBe(options)
    const shaped = await captured?.onPayload?.({ model: 'gpt-5.4' }, model)

    expect(observed).toEqual({ model: 'gpt-5.4', service_tier: 'priority' })
    expect(shaped).toEqual({ model: 'gpt-5.4', service_tier: 'priority' })
  })
})

describe('fast payload shaping', () => {
  it('adds priority without mutating the original payload', () => {
    const original = { model: 'gpt-5.4', service_tier: 'default' }
    const shaped = withServiceTier(original, 'priority')

    expect(shaped).toEqual({ model: 'gpt-5.4', service_tier: 'priority' })
    expect(original).toEqual({ model: 'gpt-5.4', service_tier: 'default' })
  })

  it('leaves non-object payloads unchanged', () => {
    const arrayPayload: unknown[] = []

    expect(withServiceTier(null, 'priority')).toBeNull()
    expect(withServiceTier('payload', 'priority')).toBe('payload')
    expect(withServiceTier(arrayPayload, 'priority')).toBe(arrayPayload)
  })

  it('lets pi payload hooks inspect and override the injected tier', async () => {
    let observed: unknown

    const result = await applyServiceTierPayloadHook({ model: 'gpt-5.4' }, model, 'priority', (payload) => {
      observed = payload
      return { ...(payload as Record<string, unknown>), service_tier: 'default' }
    })

    expect(observed).toEqual({ model: 'gpt-5.4', service_tier: 'priority' })
    expect(result).toEqual({ model: 'gpt-5.4', service_tier: 'default' })
  })

  it('keeps priority when later payload hooks return undefined', async () => {
    const result = await applyServiceTierPayloadHook({ model: 'gpt-5.4' }, model, 'priority', () => undefined)
    expect(result).toEqual({ model: 'gpt-5.4', service_tier: 'priority' })
  })
})
