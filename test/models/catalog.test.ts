import type { CodexClientModel } from '../../extensions/models/types.ts'

import { describe, expect, it } from 'vitest'

import {
  buildInputModalities,
  buildThinkingLevelMap,
  extractReasoningEfforts,
  supportsFastServiceTier,
  supportsOpenAIGrammarTools,
  supportsReasoningEffortUpdates,
  toPiModel,
} from '../../extensions/models/catalog.ts'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, ZERO_COST } from '../../extensions/models/constants.ts'

describe('model mapping helpers', () => {
  it('extracts unique reasoning efforts from objects and strings', () => {
    expect(
      extractReasoningEfforts({
        supported_reasoning_levels: [
          { effort: 'High' },
          { effort: 'high' },
          { effort: '' },
        ],
      }),
    ).toEqual(['high'])
    expect(
      extractReasoningEfforts({
        supported_reasoning_levels: ['Low', 'low', ''],
      }),
    ).toEqual(['low'])
  })

  it('builds thinking level map with unsupported levels as null', () => {
    expect(buildThinkingLevelMap([])).toBeUndefined()
    expect(buildThinkingLevelMap(['none', 'medium', 'high'])).toMatchObject({
      off: 'none',
      minimal: null,
      low: null,
      medium: 'medium',
      high: 'high',
      xhigh: null,
    })
  })

  it('builds input modalities and always includes text', () => {
    expect(buildInputModalities({
      input_modalities: ['image', 'IMAGE', 'audio'],
    })).toEqual(['text', 'image'])
    expect(buildInputModalities({})).toEqual(['text'])
  })

  it('detects Fast support from any non-empty service_tiers array', () => {
    expect(supportsFastServiceTier({
      service_tiers: [
        { id: 'priority', name: 'Fast' },
      ],
    })).toBe(true)

    expect(supportsFastServiceTier({
      service_tiers: ['PRIORITY'],
    })).toBe(true)

    expect(supportsFastServiceTier({
      service_tiers: [
        { id: 'flex' },
      ],
    })).toBe(true)

    expect(supportsFastServiceTier({
      service_tiers: [null],
    } as unknown as CodexClientModel)).toBe(true)

    expect(supportsFastServiceTier({ service_tiers: [] })).toBe(false)
  })

  it('ignores additional_speed_tiers and malformed service_tiers values', () => {
    expect(supportsFastServiceTier({
      additional_speed_tiers: ['FAST'],
    })).toBe(false)

    expect(supportsFastServiceTier({
      service_tiers: [],
      additional_speed_tiers: ['FAST'],
    })).toBe(false)

    expect(supportsFastServiceTier({ service_tiers: {} } as unknown as CodexClientModel)).toBe(false)
  })

  it('maps codex catalog entries to pi models', () => {
    const model = toPiModel({
      slug: 'gpt-5',
      display_name: 'GPT-5',
      context_window: 200000,
      input_modalities: ['text', 'image'],
      supported_reasoning_levels: [
        { effort: 'high' },
        { effort: 'none' },
      ],
    })

    expect(model).toEqual({
      id: 'gpt-5',
      name: 'GPT-5',
      reasoning: true,
      input: ['text', 'image'],
      cost: { ...ZERO_COST },
      contextWindow: 200000,
      maxTokens: DEFAULT_MAX_TOKENS,
      thinkingLevelMap: buildThinkingLevelMap(['high', 'none']),
    })
  })

  it('maps supports_reasoning_effort_updates to compat.supportsMidConvoEffort', () => {
    expect(supportsReasoningEffortUpdates({ supports_reasoning_effort_updates: true })).toBe(true)
    expect(supportsReasoningEffortUpdates({ supports_reasoning_effort_updates: false })).toBe(false)
    expect(supportsReasoningEffortUpdates({})).toBe(false)

    const capable = toPiModel({
      slug: 'gpt-6-sol',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
      supports_reasoning_effort_updates: true,
    })

    expect(capable?.compat).toEqual({ supportsMidConvoEffort: true })

    const flagged = toPiModel({
      slug: 'gpt-5.6-sol',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
      supports_reasoning_effort_updates: false,
    })

    expect(flagged?.compat).toBeUndefined()

    const unflagged = toPiModel({
      slug: 'gpt-5.5',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
    })

    expect(unflagged?.compat).toBeUndefined()

    const nonReasoning = toPiModel({
      slug: 'plain-model',
      supports_reasoning_effort_updates: true,
    })

    expect(nonReasoning?.compat).toBeUndefined()
  })

  it('maps apply_patch_tool_type freeform to compat.supportsOpenAIGrammarTools', () => {
    expect(supportsOpenAIGrammarTools({ apply_patch_tool_type: 'freeform' })).toBe(true)
    expect(supportsOpenAIGrammarTools({ apply_patch_tool_type: ' Freeform ' })).toBe(true)
    expect(supportsOpenAIGrammarTools({ apply_patch_tool_type: 'function' })).toBe(false)
    expect(supportsOpenAIGrammarTools({ apply_patch_tool_type: null })).toBe(false)
    expect(supportsOpenAIGrammarTools({})).toBe(false)
    expect(supportsOpenAIGrammarTools({ apply_patch_tool_type: 'freeform', supports_decisions: true })).toBe(false)

    const gpt6 = toPiModel({
      slug: 'gpt-6.3-astra',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
      supports_reasoning_effort_updates: true,
      apply_patch_tool_type: 'freeform',
    })

    expect(gpt6?.compat).toEqual({
      supportsMidConvoEffort: true,
      supportsOpenAIGrammarTools: true,
    })

    const gpt56 = toPiModel({
      slug: 'gpt-5.6-sol',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
      supports_reasoning_effort_updates: false,
      apply_patch_tool_type: 'freeform',
    })

    expect(gpt56?.compat).toEqual({
      supportsOpenAIGrammarTools: true,
    })

    const nonCodex = toPiModel({
      slug: 'claude-opus-5-5',
      supported_reasoning_levels: [
        { effort: 'high' },
      ],
      apply_patch_tool_type: null,
    })

    expect(nonCodex?.compat).toBeUndefined()

    const decisionClassifier = toPiModel({
      slug: 'decision-model',
      supports_decisions: true,
      apply_patch_tool_type: 'freeform',
    })

    expect(decisionClassifier?.compat).toBeUndefined()
  })

  it('skips hide visibility and missing ids', () => {
    expect(toPiModel({ slug: 'x', visibility: 'hide' })).toBeNull()
    expect(toPiModel({ display_name: 'no-id' })).toBeNull()
  })

  it('falls back to default context window', () => {
    const model = toPiModel({ id: 'm1' })

    expect(model?.contextWindow).toBe(DEFAULT_CONTEXT_WINDOW)
    expect(model?.reasoning).toBe(false)
  })

  it('derives maxTokens from max_tokens, max_output_tokens, max_completion_tokens or defaults', () => {
    expect(toPiModel({ id: 'm-max-tokens', max_tokens: 128000 })?.maxTokens).toBe(128000)
    expect(toPiModel({ id: 'm-max-output', max_output_tokens: 64000 })?.maxTokens).toBe(64000)
    expect(toPiModel({ id: 'm-max-completion', max_completion_tokens: 32000 })?.maxTokens).toBe(32000)
    expect(toPiModel({ id: 'm-precedence', max_tokens: 128000, max_output_tokens: 64000 })?.maxTokens).toBe(128000)

    expect(
      toPiModel({ id: 'm-precedence-2', max_output_tokens: 64000, max_completion_tokens: 32000 })?.maxTokens,
    ).toBe(64000)

    expect(toPiModel({ id: 'm-fallback-from-invalid', max_tokens: 0, max_output_tokens: 64000 })?.maxTokens).toBe(
      64000,
    )

    expect(toPiModel({ id: 'm-invalid', max_tokens: 0 })?.maxTokens).toBe(DEFAULT_MAX_TOKENS)
    expect(toPiModel({ id: 'm-negative', max_tokens: -100 })?.maxTokens).toBe(DEFAULT_MAX_TOKENS)
    expect(toPiModel({ id: 'm-nan', max_tokens: Number.NaN })?.maxTokens).toBe(DEFAULT_MAX_TOKENS)
    expect(toPiModel({ id: 'm-infinity', max_tokens: Number.POSITIVE_INFINITY })?.maxTokens).toBe(DEFAULT_MAX_TOKENS)
    expect(toPiModel({ id: 'm-default' })?.maxTokens).toBe(DEFAULT_MAX_TOKENS)

    expect(
      toPiModel({
        slug: 'claude-sonnet-5',
        display_name: 'Claude Sonnet 5',
        context_window: 1000000,
        max_tokens: 128000,
      })?.maxTokens,
    ).toBe(128000)
  })
})
