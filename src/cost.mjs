// Estimated cost only: provider-reported tokens × published list price (data/prices.json, source and date inside).
import prices from '../data/prices.json' with { type: 'json' };

export const CREDITS_PER_USD = prices.credits_per_usd;

export function estimateUsd(model, usage) {
  const p = prices.models[model];
  if (!p) return 0;
  const cached = usage.cached ?? 0;
  const cachedPrice = p.usd_per_mtok_cached_in ?? p.usd_per_mtok_in;
  return ((usage.in - cached) * p.usd_per_mtok_in + cached * cachedPrice + usage.out * p.usd_per_mtok_out) / 1e6;
}

export const hasPrice = (model) => !!prices.models[model];
export const estimateCredits = (usd) => usd * CREDITS_PER_USD;
