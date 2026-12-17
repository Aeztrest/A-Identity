/**
 * Our own EVM wallets, written down once.
 *
 * Three rails label a payment from one of these as internal (real, on-chain, ours, never
 * counted as external demand): Celo (celo-x402.ts), the self-facilitated EIP-3009 rail
 * (x402-3009/rail.ts) and Circle Gateway (x402-gateway/rail.ts). Each wallet is listed here
 * once, with the rails that count it. The membership is exactly what each rail listed before
 * this file existed, so every proof page counts the same rows as before.
 *
 * The memberships differ on purpose or by history, and that is recorded rather than
 * unified: a union would move rows between "internal" and "external" on a public page.
 * Open question for the founders: should the co-founder's and the founder's wallets
 * (celo only today) and the founder's approval-test key (gateway only today) count on every
 * EVM rail?
 *
 * Stellar (x402-stellar/rail.ts) and Algorand (x402-algorand/rail.ts) keep their own lists:
 * those are StrKey and Algorand addresses, compared differently (case-significant for
 * Stellar), and no wallet appears on both.
 *
 * Lowercase on purpose, because payers are compared lowercased. Every rail still adds more
 * through its own *_INTERNAL_PAYERS env variable without a deploy.
 */
export type OwnWalletRail = 'celo' | 'x402-3009' | 'x402-gateway'

const OWN_EVM_WALLETS: { address: string; rails: OwnWalletRail[] }[] = [
  // Our buyer wallet until 2026-11-17 (X402_3009_BUYER_KEY and CELO_BUYER_KEY), replaced then as
  // a precaution and still ours: it is not compromised and not retired, and what it paid stays
  // internal. It paid the first MAINNET call through the Gateway rail on Arc Mainnet on
  // 2026-09-16 (transfer 5958b158).
  { address: '0x8c8d9cd12d8896a40cf2115ee731258bb4983349', rails: ['celo', 'x402-3009', 'x402-gateway'] },
  // A team member's own wallet, listed so a check it paid could never read as external: it funded
  // the operating wallet with 3 USDC on 2026-11-02 (tx
  // 0x437f31171291c797516d28bfea583cf6324285060c3f8b481deecf13156899cf), and the founder
  // confirmed whose it is on 2026-11-06. It has paid no check and owns no vault.
  { address: '0x432bd8bb5b9e199677e6a3fa72ac9739030953fd', rails: ['x402-3009', 'x402-gateway'] },
  // The agent key of the founder's own approval test on Arc Mainnet. It pays one check from a
  // deposit we fund, so that check is our own traffic and must never read as external demand.
  { address: '0x86dc9716eb00164183d43f8e1273888c7eba3cb4', rails: ['x402-gateway'] },
  // Our buyer wallet since 2026-11-17 (X402_3009_BUYER_KEY and CELO_BUYER_KEY), a random key made
  // for this role only. Listed before it paid anything, so no check of ours can read as external.
  { address: '0x312963475c508eff66951b77989ca459ca41268f', rails: ['celo', 'x402-3009', 'x402-gateway'] },
  // The co-founder's wallet: the Self Agent ID human address, the KarmaGAP owner and the Celo
  // grant payout address. Listed 2026-11-17 so a check it pays never reads as external demand.
  { address: '0x9ec344badf764ecc38518d48991961254584f8cc', rails: ['celo'] },
  // The founder's wallet that holds our Celo x402 facilitator account at x402.celo.org. Listed
  // 2026-11-17 for the same reason.
  { address: '0xe3130ca9061fc911b7f05e66d76ff44761fefb7e', rails: ['celo'] },
]

/** The wallets of ours one rail counts as internal, in a fixed order. */
export function ownEvmWallets(rail: OwnWalletRail): string[] {
  return OWN_EVM_WALLETS.filter((w) => w.rails.includes(rail)).map((w) => w.address)
}
