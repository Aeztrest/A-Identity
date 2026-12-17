/**
 * The one place the paid trust tools' per-call USD prices are READ from.
 *
 * The listed prices live in asp/payment.ts PRICES, the table the OKX.AI listings (#6271,
 * #8913) are registered against. That file is not edited here; every other rail (Circle
 * Gateway, Celo, the EIP-3009 rails on Base/Arbitrum/Robinhood, Stellar and Algorand) reads
 * the same numbers through this function instead of restating them, so one product has one
 * price list. `$0.001` -> 0.001.
 */
import { PRICES } from './asp/payment.js'

export function toolPriceUsd(tool: string): number {
  const raw = PRICES[`POST /tools/${tool}`]
  if (!raw) throw new Error(`no price listed for ${tool} in asp/payment.ts`)
  const n = Number(raw.replace(/^\$/, ''))
  if (!Number.isFinite(n) || n <= 0) throw new Error(`unparseable price '${raw}' for ${tool}`)
  return n
}

/** A tool -> USD price map for a rail's tool list, built from the listed prices. */
export function toolPricesUsd<T extends string>(tools: readonly T[]): Record<T, number> {
  return Object.fromEntries(tools.map((t) => [t, toolPriceUsd(t)])) as Record<T, number>
}
