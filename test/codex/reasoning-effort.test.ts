import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { MID_CONVO_BASELINE_EFFORT } from '../../extensions/codex/constants.ts'
import { resolveOriginalCodexModulePath } from '../../extensions/codex/module-path.ts'
import { patchCodexSource } from '../../extensions/codex/patch.ts'
import {
  hasNativeMidConvoEffort,
  reshapeConfigurationUpdates,
  resolveConfigurationUpdateEffort,
  sharedSupportsConfigurationUpdate,
} from '../../extensions/codex/reasoning-effort.ts'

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

function userItemIndex(body: Record<string, any>, text: string): number {
  const input = Array.isArray(body.input)
    ? body.input
    : []
  return input.findIndex((item: any) => item?.role === 'user' && JSON.stringify(item).includes(text))
}

describe('resolveConfigurationUpdateEffort', () => {
  const model = {
    compat: { supportsMidConvoEffort: true },
    thinkingLevelMap: { off: 'none', high: 'high' },
  }

  it('returns the mapped effort only for capable models with a requested level', () => {
    expect(resolveConfigurationUpdateEffort(model, { reasoningEffort: 'high' })).toBe('high')
    expect(resolveConfigurationUpdateEffort(model, { reasoningEffort: 'off' })).toBe('none')
    expect(resolveConfigurationUpdateEffort(model, { reasoningEffort: 'xhigh' })).toBe('xhigh')
    expect(resolveConfigurationUpdateEffort(model, {})).toBeUndefined()
    expect(resolveConfigurationUpdateEffort(model, undefined)).toBeUndefined()
    expect(resolveConfigurationUpdateEffort({}, { reasoningEffort: 'high' })).toBeUndefined()

    expect(
      resolveConfigurationUpdateEffort({
        compat: { supportsMidConvoEffort: false },
      }, { reasoningEffort: 'high' }),
    ).toBeUndefined()
  })

  it('routes raw none efforts through the off mapping', () => {
    expect(resolveConfigurationUpdateEffort(model, { reasoningEffort: 'none' })).toBe('none')

    expect(
      resolveConfigurationUpdateEffort(
        {
          compat: { supportsMidConvoEffort: true },
          thinkingLevelMap: { off: 'low' },
        },
        { reasoningEffort: 'none' },
      ),
    ).toBe('low')

    expect(
      resolveConfigurationUpdateEffort(
        {
          compat: { supportsMidConvoEffort: true },
          thinkingLevelMap: { off: null },
        },
        { reasoningEffort: 'none' },
      ),
    ).toBeUndefined()

    expect(
      resolveConfigurationUpdateEffort({
        compat: { supportsMidConvoEffort: true },
      }, { reasoningEffort: 'none' }),
    ).toBe('none')
  })

  it('pins the request-level baseline effort', () => {
    expect(MID_CONVO_BASELINE_EFFORT).toBe('medium')
  })
})

describe('mid-convo capability detection', () => {
  it('detects shared-converter configuration_update support', () => {
    expect(sharedSupportsConfigurationUpdate('type: "configuration_update" options?.configurationUpdateEffort')).toBe(
      true,
    )

    expect(sharedSupportsConfigurationUpdate('type: "configuration_update"')).toBe(false)
    expect(sharedSupportsConfigurationUpdate('')).toBe(false)
  })

  it('only treats actual upstream wiring as native support', () => {
    expect(hasNativeMidConvoEffort('// ports getConfigurationUpdateEffort behavior')).toBe(false)
    expect(hasNativeMidConvoEffort('"cliproxyapi-getConfigurationUpdateEffort"')).toBe(false)
    expect(hasNativeMidConvoEffort('function getConfigurationUpdateEffort(model, options, compat) {}')).toBe(false)

    expect(
      hasNativeMidConvoEffort(
        'function getConfigurationUpdateEffort(model, options, compat) {}\nconst configurationUpdateEffort = getConfigurationUpdateEffort(model, options, compat);',
      ),
    ).toBe(true)
  })
})

describe('patchCodexSource mid-convo effort', () => {
  function installedSource(): string {
    const { path } = resolveOriginalCodexModulePath()
    return readFileSync(path, 'utf8')
  }

  it('injects the configuration_update machinery into the installed codex source', () => {
    const patched = patchCodexSource(installedSource(), ['cliproxyapi'], { supportsConfigurationUpdate: true })

    expect(patched).toContain('cpaGetConfigurationUpdateEffort')
    expect(patched).toContain('CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT')
    expect(patched).toContain('providerThinkingLevel: cpaConfigurationUpdateEffort')
    expect(patched).toContain('configurationUpdateEffort: cpaConfigurationUpdateEffort')
    expect(patched).toContain('grammarToolInputProperties, cpaConfigurationUpdateEffort)')
    expect(patched).toContain('cpaReshapeConfigurationUpdates(messages).input')
    expect(patched).toContain('cpaReshapeConfigurationUpdates(messages).firstEffort')
    // The WebSocket response replay must not emit configuration updates:
    // the stored full request already ends with the trailing update.
    expect(patched).not.toContain('configurationUpdateEffort: cpaGetConfigurationUpdateEffort')
  })

  it('skips the optional patch without shared-converter support', () => {
    const patched = patchCodexSource(installedSource(), ['cliproxyapi'])

    expect(patched).not.toContain('cpaGetConfigurationUpdateEffort')
    expect(patched).not.toContain('CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT')
  })

  it('loads a legacy-shaped source without the transcript anchors', () => {
    // Pre-1.3.0 hosts build the body from `context`, not normalizedContext.
    const legacy = installedSource().replace(
      'buildRequestBody(model, normalizedContext, options, codexSessionId, grammarToolInputProperties)',
      'buildRequestBody(model, context, options, codexSessionId, grammarToolInputProperties)',
    )

    expect(legacy).not.toBe(installedSource())
    expect(() => patchCodexSource(legacy, ['cliproxyapi'])).not.toThrow()
  })

  it('does not treat a provider id containing the resolver name as native support', () => {
    const patched = patchCodexSource(installedSource(), ['cliproxyapi-getConfigurationUpdateEffort'], {
      supportsConfigurationUpdate: true,
    })
    expect(patched).toContain('function cpaGetConfigurationUpdateEffort')
  })
})

describe('reshapeConfigurationUpdates', () => {
  const update = (effort: string) => ({
    type: 'configuration_update',
    reasoning: { effort },
  })

  const user = (text: string) => ({
    role: 'user',
    content: [
      { type: 'input_text', text },
    ],
  })

  const assistant = (text: string) => ({
    type: 'message',
    role: 'assistant',
    content: [
      { type: 'output_text', text },
    ],
  })

  it('promotes the first turn effort to the request level', () => {
    // OpenAI documentation example shape: first user turn runs at the
    // request-level effort, the follow-up switches via configuration_update.
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-astra',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT, summary: 'auto' },
      input: [
        user('Draft a database migration plan.'),
        update('low'),
        assistant('ok'),
        update('high'),
        user('Analyze failure modes'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low', summary: 'auto' })
    expect(configurationUpdates(body)).toEqual(['high'])
    expect(configurationUpdateIndices(body)).toEqual([2])
    expect(userItemIndex(body, 'Analyze failure modes')).toBe(3)
  })

  it('collapses repeated efforts and pulls the trailing change before its user message', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('high'),
        assistant('a1'),
        update('high'),
        user('two'),
        update('high'),
        assistant('a2'),
        update('xhigh'),
        user('three'),
        update('xhigh'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'high' })
    expect(configurationUpdates(body)).toEqual(['xhigh'])
    expect(configurationUpdateIndices(body)).toEqual([4])

    const trailingChange = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('high'),
        assistant('a1'),
        user('two'),
        update('xhigh'),
      ],
    })

    expect(configurationUpdates(trailingChange)).toEqual(['xhigh'])
    expect(configurationUpdateIndices(trailingChange)).toEqual([2])
    expect(userItemIndex(trailingChange, 'two')).toBe(3)
  })

  it('leaves bodies without configuration updates untouched', () => {
    const body = {
      model: 'm',
      reasoning: { effort: 'high' },
      input: [
        user('one'),
      ],
    }
    expect(reshapeConfigurationUpdates(body)).toBe(body)
  })

  it('reshapes the captured request log shape with a tool turn', () => {
    // Mirrors ~/Downloads/openai.json: converter layout for turns run at
    // high then xhigh, the second turn ending in tool output.
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT, summary: 'auto' },
      input: [
        user('hello'),
        update('high'),
        assistant('a1'),
        user('model?'),
        update('xhigh'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 'whoami',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'gpt' },
        update('xhigh'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'high', summary: 'auto' })
    expect(configurationUpdates(body)).toEqual(['xhigh'])
    // The surviving update sits immediately before the second user item.
    expect(configurationUpdateIndices(body)).toEqual([2])
    expect(userItemIndex(body, 'model?')).toBe(3)

    expect((body.input as any[]).map((item: any) => item.type ?? item.role)).toEqual([
      'user',
      'message',
      'configuration_update',
      'user',
      'function_call',
      'function_call_output',
    ])
  })

  it('keeps a bare function_call turn\'s update on its own user item', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('high'),
        assistant('a1'),
        user('two'),
        update('xhigh'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 't',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'o' },
        user('three'),
        update('xhigh'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'high' })
    expect(configurationUpdates(body)).toEqual(['xhigh'])
    const updateIndex = configurationUpdateIndices(body)[0]!

    expect(userItemIndex(body, 'two')).toBe(updateIndex + 1)
  })

  it('keeps a mid-tool-loop change at the end instead of rewriting history', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('low'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 't',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'o' },
        update('high'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high'])
    const items = body.input as any[]

    expect(items[items.length - 1].type).toBe('configuration_update')
    expect(userItemIndex(body, 'one')).toBe(0)
  })

  it('preserves a return to an earlier effort in docs-shaped input', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-astra',
      reasoning: { effort: 'low' },
      input: [
        user('one'),
        update('low'),
        assistant('a1'),
        update('high'),
        user('two'),
        assistant('a2'),
        user('three'),
        update('low'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high', 'low'])
    const indices = configurationUpdateIndices(body)

    expect(userItemIndex(body, 'two')).toBe(indices[0]! + 1)
    expect(userItemIndex(body, 'three')).toBe(indices[1]! + 1)
  })

  it('replays a tool-continuation update after its tool-output block', () => {
    // Request N+1 form of the mid-tool-loop change: the update must stay
    // after the tool outputs so the transmitted prefix never changes.
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('low'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 't',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'o' },
        update('high'),
        assistant('a1'),
        user('two'),
        update('high'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high'])

    expect((body.input as any[]).map((item: any) => item.type ?? item.role)).toEqual([
      'user',
      'function_call',
      'function_call_output',
      'configuration_update',
      'message',
      'user',
    ])
  })

  it('keeps tool-continuation updates after trailing metadata on replay', () => {
    const developer = {
      role: 'developer',
      content: [
        { type: 'input_text', text: 'meta' },
      ],
    }

    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('low'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 't',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'o' },
        developer,
        update('high'),
        assistant('a1'),
        user('two'),
        update('high'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high'])

    expect((body.input as any[]).map((item: any) => item.type ?? item.role)).toEqual([
      'user',
      'function_call',
      'function_call_output',
      'developer',
      'configuration_update',
      'message',
      'user',
    ])
  })

  it('keeps orphan updates at their chronological boundaries', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        update('low'),
        assistant('a0'),
        update('high'),
        assistant('a1'),
        user('one'),
        update('low'),
        assistant('a2'),
        update('low'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high', 'low'])

    // The orphan high update stays between the two leading assistant items.
    expect((body.input as any[]).map((item: any) => item.type ?? item.role)).toEqual([
      'message',
      'configuration_update',
      'message',
      'configuration_update',
      'user',
      'message',
    ])
  })

  it('does not treat typed user messages as assistant output', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        update('low'),
        assistant('a1'),
        update('high'),
        {
          type: 'message',
          role: 'user',
          content: [
            { type: 'output_text', text: 'two' },
          ],
        },
        update('high'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high'])
    const updateIndex = configurationUpdateIndices(body)[0]!

    expect(userItemIndex(body, 'two')).toBe(updateIndex + 1)
    // The update must not move before the first user item.
    expect(userItemIndex(body, 'one')).toBe(0)
  })

  it('seeds effort tracking from orphan updates', () => {
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        update('low'),
        assistant('a0'),
        update('high'),
        assistant('a1'),
        user('one'),
        update('low'),
        assistant('a2'),
        update('low'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(configurationUpdates(body)).toEqual(['high', 'low'])
    const updateIndex = configurationUpdateIndices(body)[1]!

    expect(userItemIndex(body, 'one')).toBe(updateIndex + 1)
  })

  it('promotes a lone trailing update to the request level', () => {
    // First request of a session whose first turn is still in a tool loop:
    // the only update is the first turn's effort, so it becomes the
    // request-level effort and no update item remains.
    const body = reshapeConfigurationUpdates({
      model: 'gpt-6-sol',
      reasoning: { effort: MID_CONVO_BASELINE_EFFORT },
      input: [
        user('one'),
        {
          type: 'function_call',
          call_id: 'c1',
          name: 't',
          arguments: '{}',
        },
        { type: 'function_call_output', call_id: 'c1', output: 'o' },
        update('high'),
      ],
    })

    expect(body.reasoning).toEqual({ effort: 'high' })
    expect(configurationUpdates(body)).toEqual([])
  })

  it('falls back to the baseline when the first effort is missing', () => {
    const body = reshapeConfigurationUpdates({
      model: 'm',
      input: [
        user('one'),
        { type: 'configuration_update', reasoning: {} },
        assistant('a1'),
      ],
    })

    expect((body as { reasoning?: unknown }).reasoning).toEqual({
      effort: MID_CONVO_BASELINE_EFFORT,
      summary: 'auto',
    })

    expect(configurationUpdates(body)).toEqual([])
  })
})
