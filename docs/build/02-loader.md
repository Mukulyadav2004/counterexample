# Step 02-loader

Built by Tirion with chatgpt gpt-6.2-sol, session sess_c076fc141859256f, try 2. Prompt: docs/build/prompts/02-loader.md

Fixed `targets` so `TARGET=sample` uses the bundled sample repo even when `BASE_REPO` is set. Previously, the inherited `BASE_REPO` could silently produce an empty listing.

Added a regression test without weakening any existing tests. `npm run typecheck` and all 15 tests passed. The CLI check also confirmed `findLink src/links.ts limits=40`.

Changed `src/cli.ts` and `test/cli.test.ts`.
