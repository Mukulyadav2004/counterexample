# Counterexample prototype

Finds inputs on which TypeScript code gives a wrong answer. The scripts know no project: everything about one
project is in `targets/<name>/`.

Needs Node 22 (22.18 or later). Node 26 does not work: it removed the flag this uses to load TypeScript.
No install and no build. Checked with Node 22.24 on Linux. `sweep.mjs` also ran on macOS.

```bash
node selftest.mjs               # the sample project, nothing to download
node selftest.mjs ~/ce/omega    # the sample and Omega, about 30 seconds
node sweep.mjs  <project>       # rule 1: junk text in front of a payload must not change the answer
node chunks.mjs <project>       # rule 2: a stream split anywhere must give the same events
```

On Omega commit `7a8d395b` it reports extractJsonFromReply, extractStructuredOutput and SseDecoder.

`start.sh` is for macOS: it stores an NVIDIA key in the keychain, writes Tirion settings to `~/ce/tirion-home`, and
tests whether the model can fix one real bug in `~/ce/omega-fix`.

## Use it on another project

`sweep.mjs` works at once if the code is in `packages/*/src` or `src`. For other folders, and for `chunks.mjs`:

1. Copy `targets/sample` to `targets/<name>` and delete its `repo` folder.
2. In `counterexample.config.json` set `packageName` to the `name` in the project's root `package.json`, then set
   `sources` and, for a monorepo, `workspaces`. Remove `strict` and empty the two `expected` lists.
3. In `adapters.mjs` describe each stream parser: its file, example input, and how to run it.

## Limits

- TypeScript with written types only. Plain JavaScript files are not read.
- `sweep.mjs` tests exported functions whose only required parameter is a string.
- `tsconfig` path aliases are not resolved. Files that do not load are counted as "not tested", never as clean.
- Tried on Omega, on small samples and on vercel/ai. In vercel/ai 51 of 83 functions ran without its packages
  installed, rule 1 applied to only 2 of them, and it found nothing.

Written by Claude. If you use it, list Claude among the AI tools in your README.
