# AGENTS.md

Where to look and what to run in this repository. Conventions for changing code are in
[CLAUDE.md](CLAUDE.md); they apply to any coding agent.

- The backend tests need the frontend install first: `npm ci --prefix apps/web`, then
  `npm ci --prefix apps/api && npm test --prefix apps/api`.
