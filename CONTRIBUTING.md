 # Contributing and team split

Two tracks, one repo.

| Track | Owner | Scope |
| --- | --- | --- |
| **Backend / networks** | Meric | `apps/api/` end to end: Arc + Circle (done, extend), then Stellar. Contract calls, wallet management, on-chain reads/writes, REST endpoints. |
| **Product / GTM** | Aybars | `apps/web/src/` frontend, `docs/`, pitch, BD, marketing, distribution, content, applications. |

Keep PRs small and scoped to one track where possible. `main` stays deployable.

## Repository layout

Each top-level folder is one deployable, one published package or one chain's toolchain.
Hosts and registries read some of these paths from their own settings, so moving a
top-level folder is a planned change made together with those settings, not a tidy-up.

| Path | What it is | How it ships |
| --- | --- | --- |
| `apps/web/src/`, `apps/web/public/`, `apps/web/index.html`, `apps/web/prerendered/`, `apps/web/scripts/` | The site and the `/app` console (React + Vite). Map: [`apps/web/src/README.md`](apps/web/src/README.md) | Vercel, root directory `apps/web` |
| `apps/api/` | The backend: REST API, MCP server, chain registry, and the Solidity sources with their Foundry tests (`apps/api/contracts`, `apps/api/test-sol`). Map: the Module map in [`apps/api/README.md`](apps/api/README.md) | Render, root directory `apps/api` |
| `docs/` | The docs site (`docs/docs.json`) | Mintlify |
| `trust-guard/`, `trust-mcp/` | The npm packages `@a-identity/trust-guard` and `@a-identity/trust-mcp` | npm |
| `soroban/` | The Stellar contract, a Cargo workspace | Deployed by hand, see its README |
| `algorand/` | The Algorand spend-policy contract source and its compiled artifacts | Deployed by hand |
| `audit/` | The security review archive | Not shipped |
| `.github/` | CI workflows and Dependabot | GitHub Actions |

The generated files, with the command that regenerates each, are listed under Structure
in [`CLAUDE.md`](CLAUDE.md). Edit their source and rerun the generator, never the file
itself.

### Host settings that go with this layout

The site and the backend moved from the repository root and `mcp/` into `apps/`. The hosts keep
their own root directory setting, so these change together with the merge that deploys the move:

- Vercel: root directory `apps/web`, with "Include source files outside of the Root Directory" on.
- Render, `a-identity-backend`: root directory `apps/api`, set in the dashboard.
- Render, `a-identity-asp`: root directory `apps/api`, from `render.yaml` if the Blueprint is
  synced, otherwise in the dashboard.

Local files git does not carry stay where they were: move `mcp/.env` and `mcp/data/` to
`apps/api/`, and a root `.env.local` to `apps/web/`. GitHub links to old paths on `main` that we do
not control stop working after the merge.

## Where the backend lives

Everything is in `apps/api/src`. The two entry points (`index.ts` stdio, `http.ts`
REST + MCP) share the same modules:

- `arc/arc.ts` - live Arc testnet status (JSON-RPC block reads).
- `arc/arc-contracts.ts` - the real ERC-8004 and ERC-8183 contracts. Verbatim
  addresses, minimal ABIs, live reads (no key) and env-gated writes
  (`ARC_SIGNER_KEY`). **This is the reference for how a network integrates.**
- `circle/circle.ts` - Circle developer platform link (env-gated ping, `CIRCLE_API_KEY`).
- `platform.ts` - the write side: agents, wallets, instructions (policy engine),
  marketplace. JSON-persisted to `apps/api/data/` (gitignored).
- `identity/erc8004.ts` - multi-chain identity provider interface (mock + rpc).

Run `cd apps/api && npm run build && npm run smoke` after any change.

## Adding a network

**Do not copy `arc/arc-contracts.ts`.** That was the pre-registry recipe and it does not
scale; Arc is now just the first descriptor served by a generic engine. Config is data,
logic is chain-agnostic. The single source of truth is
`apps/api/src/chains/registry.ts`, and everything public is derived from it: the
`GET /api/chains` payload, the `get_chain_status` MCP tool (both via `CHAIN_CONFIG` in
`data.ts`), and the frontend's `apps/web/src/lib/chains.ts`, which is a GENERATED file.

**Adding an EVM chain (Base, Arbitrum One, Celo) is a data edit:**

1. Add one **descriptor** to `apps/api/src/chains/registry.ts` (CAIP-2 as the primary key,
   `evmChainId`, `cctpDomain`, RPC list, explorer, `shortName`/`color`/`role` for the
   UI, `confirmations`, `status: 'planned'`).
2. Deploy the contracts with the same salt via a deterministic factory (so the address
   matches the other chains), paste the addresses into the descriptor `contracts` block.
3. Run `cd apps/api && npm run gen:chains` to regenerate the frontend module, then
   `npm test`. There is **no new adapter and no new product code**: the chain gets
   identity register, ERC-8183 escrow, USDC settlement, the AgentSpendPolicy vault and
   ERC-8004 attestation from `chains/evm/adapter.ts` for free.
4. Flip `status`: `planned` -> `beta` (team-only) -> `live`, regenerate, ship.

If adding an EVM chain requires touching anything other than the registry plus a deploy,
the abstraction is leaking. Fix the leak instead of special-casing the chain.

**Adding a non-EVM chain (Stellar) additionally needs one adapter:**

1. Descriptor with `ecosystem: 'stellar'`, the correct CAIP-2 reference (Stellar = a
   network label) and `evmChainId: null`.
2. A new adapter under `apps/api/src/chains/<ecosystem>/` behind the same interface, using
   the native SDK (`@stellar/stellar-sdk`), never viem. It owns exactly
   three things: address resolution/validation, balance + account reads, and
   transaction build/sign/submit.
3. Reimplement the contract in the native language (Soroban Rust / Anchor Rust) against
   a VM-neutral interface spec, and prove equivalence with shared test vectors run
   against both it and the Solidity reference.
4. Identity is the native registry (Soroban registry + SEP-10 on Stellar); the ERC-8004
   passport is bridged, not native. See `docs/chains` for the framing.
5. Document the RPC and signer env vars in `.env.example`.

`apps/web/src/lib/chains.ts` is generated. Never hand-edit it: `npm test` fails if it drifts
from the registry (`apps/api/src/chains/frontend-sync.test.ts`). Change the registry and
regenerate.

Golden rules that must hold for every network:

- **No autonomous key custody.** Keys are user-held; the server holds addresses,
  not secrets. Writes are env-gated and human-approved.
- **Honest status.** Live reads are labeled live; simulations are labeled
  simulated; anything unbuilt is labeled `planned`. Never fake traction.
- **Prepared-or-executed.** Every write function returns the exact call it would
  make when no signer is configured, and broadcasts only when one is.

## Env and secrets

Never commit `.env`. `.gitignore` already excludes `.env*` (except
`.env.example`), `apps/api/data/`, `node_modules`, and `dist`. If a key ever lands in
a commit, rotate it immediately.

## Style

- Content rules for anything user-facing: plain ASCII punctuation only (no em
  dash, curly quotes, arrows, ellipsis, middle dot). Title Case for eyebrows,
  sentence case for body. Real stablecoins only.
- Backend: keep functions pure where possible; degrade gracefully when an RPC is
  unreachable (return a status object, do not throw into the request handler).
