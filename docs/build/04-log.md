# Step 04-log

Built by Tirion with chatgpt gpt-6.2-sol, session sess_9034204e72661f06, try 1. Prompt: docs/build/prompts/04-log.md

Implemented durable JSONL and readable logging, byte-accurate recovery of a torn JSONL tail, and `verify-log <path>`. Added `once()` to reuse saved results across sequential processes, and a run lock that refuses live owners and reports dead-PID takeovers.

`npm run typecheck` passed. `npm test` passed all 28 tests.

Changed `src/{cli,durable-file,log,steps,lock}.ts` and `test/{log,steps,lock}.test.ts`. No network was used.

The hash chain detects an edited entry through the next entry’s `prev` field. Without a separate trusted digest, it cannot detect edits to the final entry.
