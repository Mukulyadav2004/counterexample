# Step 09-prove

Started by Tirion with chatgpt gpt-6.2-sol. The provider's safety filter stopped the session after six minutes (false alarm on a test tool), so this step was finished with Claude.

- By Tirion: `src/proof-checks.ts`, `src/proof-compare.ts`, `src/proof-corpus.ts`, `src/proof-worker.ts` and the changes to the worker and the fix checkout.
- By Claude: `src/prove.ts`, `test/prove.test.ts`, the retry of fixes that got no verdict, generated stream tests that carry their adapter, and corrections in `src/proof-checks.ts`.

Checked on the two known Omega bugs. JSON reply: a proper fix is proven, raising the limit to 1000 is rejected, a fix that breaks the empty reply is rejected. SSE decoder: replacing `\r\n` in the whole buffer is rejected (input with `\r\r\n`), holding back a trailing `\r` is proven over 2,033,029 comparisons.
