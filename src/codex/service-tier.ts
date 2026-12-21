import type { Api, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'

import type { FastServiceTier } from '../fast.ts'
import type { CliproxyCodexStreamSimple, PayloadHook } from './types.ts'

export function withServiceTier(payload: unknown, tier: FastServiceTier): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload
  }
  return {
    ...(payload as Record<string, unknown>),
    service_tier: tier,
  }
}

/** Apply the tier before pi's shared payload hooks so later extensions retain final control. */
export async function applyServiceTierPayloadHook(
  payload: unknown,
  model: Model<Api>,
  tier: FastServiceTier,
  onPayload?: PayloadHook,
): Promise<unknown> {
  const tierPayload = withServiceTier(payload, tier)
  const nextPayload = await onPayload?.(tierPayload, model)

  return nextPayload === undefined
    ? tierPayload
    : nextPayload
}

export function wrapStreamForServiceTier(
  stream: CliproxyCodexStreamSimple,
  resolveServiceTier?: (model: Model<Api>, options?: SimpleStreamOptions) => FastServiceTier | undefined,
): CliproxyCodexStreamSimple {
  return (model, context, streamOptions) => {
    const tier = resolveServiceTier?.(model, streamOptions)

    if (!tier)
      return stream(model, context, streamOptions)

    return stream(model, context, {
      ...streamOptions,
      onPayload: (payload, payloadModel) =>
        applyServiceTierPayloadHook(payload, payloadModel, tier, streamOptions?.onPayload),
    })
  }
}
