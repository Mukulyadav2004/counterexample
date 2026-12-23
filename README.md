# Counterexample

A crew of agents that spends the night on a TypeScript project. It finds inputs on which a function gives a wrong answer, and it works off the issues that SonarQube reports. A coding agent writes every change. A change is merged only when it is proven right and SonarQube is green.

**A model never decides whether something is a bug, or whether a fix is correct.** Both are decided by running code.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) with [Tirion](https://www.tirioncode.com/), [Omega](https://github.com/future-agi/omega) and [SonarQube Cloud](https://sonarcloud.io/project/overview?id=Mukulyadav2004_counterexample).

## What it did

The crew ran on Omega itself, 3,026 functions, in a [fork](https://github.com/Mukulyadav2004/omega). In the first ten minutes of the run of 23 December it found, fixed, proved and merged two real bugs without anyone touching it:

| Bug | Smallest input that shows it | Fix | Proof |
| --- | --- | --- | --- |
| `extractJsonFromReply` misses the JSON in a model's reply | 64 brackets before it, for example citations like `[1]` | [PR 2](https://github.com/Mukulyadav2004/omega/pull/2) | 20,743 inputs, old against new |
| `SseDecoder` changes or loses an event | a chunk that ends between `\r` and `\n` | [PR 1](https://github.com/Mukulyadav2004/omega/pull/1) | 1,976,583 comparisons |

Both were still in Omega's `main` and `develop` on 23 December. I reported the first one by hand: [future-agi/omega issue 833](https://github.com/future-agi/omega/issues/833). A third finding, `extractStructuredOutput`, had the same cause and was closed by PR 2; the crew noticed that by itself.

It ran for more than six hours without me. Read the [morning report](runs/2026-12-23-official/MORNING.md) first, then the [full log](runs/2026-12-23-official/night.jsonl).

**After the run** I added a fourth rule, for line endings. On Omega it compared 446 of 3,026 functions and pointed at 10 ([report](runs/2026-12-23-line-endings/LINE-ENDINGS.md)). The most serious one is `parseContractVerificationVerdict`: it reads a checker's `FAIL` as `abstain` when the reply has Windows line endings and another line after the last counterexample, so a failed check is lost. Most of the others refuse `\r` on purpose or never get such a text. That is why this rule only reports.

## How it works

```mermaid
flowchart LR
  Scout --> Hunter --> Verifier --> Fixer --> Prover --> Gatekeeper --> Merge
  SonarQube --> Inspector --> Fixer
  Prover -- counterexample --> Fixer
  Gatekeeper -- new SonarQube issues --> Fixer
```

The crew has two duties. `DUTY=hunt` or `DUTY=clean-up` keeps it to one of them.

| | Hunt | Clean up |
| --- | --- | --- |
| Starts from | a rule that a function breaks | the open issues SonarQube lists on the fork |
| Tirion gets | the function, a failing test, the last counterexample | the function, its issues, a test that holds the answers of today |
| The change must | repair the wrong answers, keep the right ones | keep every answer |
| Merged when | proven, and the quality gate is green | proven, the gate is green, and SonarQube finds no new issue |

| Role | What it does | Who decides |
| --- | --- | --- |
| Scout | orders the functions: recently changed, with a numeric limit, many callers. A small local model may pick among the top ten | code, with a fallback |
| Hunter | runs each function on inputs where the right answer is known by a rule | code |
| Verifier | repeats a suspect in 3 fresh processes, shrinks it to the smallest input, writes a failing test | code |
| Inspector | has SonarQube read the fork, keeps the issues inside functions that can be compared before and after, and picks up to eight functions per round, one kind of issue after the other | code |
| Fixer | Tirion, in a separate checkout, may change one file | a model writes, nothing is trusted |
| Prover | compares the old and the new function | code |
| Gatekeeper | opens a pull request, has SonarQube read it, merges it or sends it back | SonarQube |

Every hand-over is a line in the log, with the role that did the work: `[prover/said] C-003, attempt 1: refused, an answer changed`.

**The rules.** They need no expected values, so they work on code nobody wrote tests for.

- *Text in front.* If `f` gives the same answer with 1, 3 and 7 pieces of noise before the payload, it must give that answer with 64 or 1,025 pieces too.
- *Chunks.* A stream parser must return the same events however the stream is cut.
- *Crash.* Ordinary text must not end in an engine error or a call that hangs.

- *Line endings.* A function that reads several lines must give the same kind of answer when they end in `\r\n`. The texts come from the project's own tests. This rule is a command of its own, `npm run line-endings -- <folder>`, outside the crew, and nothing is fixed because of it.

**The proof.** Where the old function was right, the new one must agree with it. Where the old one was wrong, the new one must be right. This is checked on the rule's own ladder, on 20,000 random inputs with a logged seed, and on the edges. A fix that only raises a limit from 64 to 1,000 is rejected with a counterexample, and the Fixer gets that counterexample for its next attempt.

**The proof of a clean-up** is stricter, because nothing may change. The old and the new function get every text from the project's own tests that mention it, and 20,000 random edits of those texts. One different answer sends the change back. So does a change outside the function, or a comment that silences SonarQube. At the next round SonarQube reads the fork again, and the report says for each function whether its issues are really gone.

`UNKNOWN` is a verdict of its own. A check that could not run is never counted as "no bug" or "proven".

## Pull the plug

Every job is an Omega workflow. After each step the checkpoint is written to disk and synced. Each step writes its result once, so a step that finished is never done again, also when the process dies between the work and the checkpoint. The log is a chain of hashes: a line that was changed later is found by `verify-log`.

**Try it yourself:** `npm ci && npm run plug`. It takes two minutes and needs no keys. It starts the crew on the sample project, kills it with `kill -9` in the middle of a job, starts it again with the same command, and checks that the finished step did not run twice.

The tests kill the crew with `SIGKILL` during every single step and check that each effect happened exactly once ([`test/crew-workflow.test.ts`](test/crew-workflow.test.ts), [`test/night.test.ts`](test/night.test.ts)).

## What SonarQube did

SonarQube Cloud works in three places.

- **At night, as a source of work.** The Inspector has it read [the fork](https://sonarcloud.io/project/overview?id=Mukulyadav2004_omega) and takes over the open issues that the crew can prove a change for.
- **At night, on every change.** The crew opens a pull request in the fork, waits for its quality gate, and merges only when it is green. When the gate is red, its issues go back to Tirion for the next attempt. In a file that SonarQube has already read on main, one new issue is enough to send a change back. (Until the evening of 23 December this way back was broken: the crew asked for the issues with a parameter that the API no longer takes. Both gates of the long run were green the first time, so nobody saw it. It came to light when the clean-up duty was built.)
- **On this repo, on every push.** It found real points in the crew's own code, and Tirion fixed them. Commands were started by name, so the first match in `PATH` decided which program ran: that is now [`src/executable.ts`](src/executable.ts) ([step 12](docs/build/prompts/12-sonar.md)). Lists were sorted without a compare function, and the temporary folder came straight from the environment ([step 13](docs/build/prompts/13-sorting.md)). Today there are [no open issues](https://sonarcloud.io/project/issues?id=Mukulyadav2004_counterexample&issueStatuses=OPEN%2CCONFIRMED).

## Try it

Node 22.18 or later, not 23 or higher. No keys are needed for the sample, a small project with two bugs in it.

```bash
npm ci
npm run selftest -- --sample-only          # finds both bugs, reports nothing on the clean functions
TARGET=sample HOURS=0.02 npm run night     # a night of 72 seconds. Kill it, start it again: it goes on
npm run plug                               # the pull-the-plug test
npm test
```

A full night needs a built checkout of the target, a second one for the fixes, a fork you can push to, SonarQube Cloud, and Tirion signed in to a model provider:

```bash
export TARGET=omega BASE_REPO=~/ce/omega FIX_REPO=~/ce/omega-fix
export FIXER_TIRION_HOME=~/.tirion SONAR_TOKEN=... SONAR_ORG=... HOURS=6.3
npm run doctor     # says what is missing and how to fix it
npm run night      # DUTY=clean-up npm run night only works off SonarQube issues
```

**Another project** needs one folder in [`targets/`](targets/): its commands, its fork and, for stream parsers, a few lines per parser. Nothing in `src/` knows a project. That does not mean it finds something everywhere: I tried the prototype on `vercel/ai`, where 51 of 83 functions ran, the first rule applied to only 2 of them, and it found nothing.

## Safety

- It pushes only to the fork. It refuses to start a pull request when the fork is the upstream repo or when pushing to upstream is not disabled.
- Functions run in a separate process with Node's permission model (it can read the two repos and write nothing), with `fetch` and sockets switched off and with an empty home folder.
- The coding agent gets no GitHub or SonarQube credentials.
- A finding in code that handles secrets goes to a private folder. The log shows only a count.
- It never writes to the upstream project. I read each finding and file it by hand.

## Limits

- It finds what it can find early. All three findings came in the first quarter of an hour. After that the crew checked single functions for a minute each, and for most of them the first rule does not apply. The log says so each time. More rules would help more than more hours.
- It tests exported functions that take one string, and parsers with an adapter. That is a small part of a project.
- The clean-up leaves most SonarQube issues alone: those outside such functions, and those in functions whose tests do not reach at least five different answers.
- The proof is testing, not mathematics. It covers many inputs, not all.
- Pull requests on the Omega fork are scanned without coverage, because Omega has no coverage provider installed.
- The first rule needs a function whose answer comes from the payload. Most functions are not like that and are only checked for crashes.

## How it was built

Tirion was the main tool: it wrote the crew in 16 steps with ChatGPT's `gpt-6.2-sol` (the first step with `gpt-5.4-nano`). Every prompt is in [`docs/build/prompts/`](docs/build/prompts/), and each commit says who built it.

Other AI tools: **Claude** planned the project, wrote the prototype in [`docs/prototype/`](docs/prototype/) and the prompts, reviewed the code, finished step 9 (`src/prove.ts`) when the provider's safety filter stopped Tirion on a false alarm, wrote the line endings rule (`src/line-endings.ts`, `src/test-texts.ts`) and the clean-up duty (`src/sonar-issues.ts`, `src/clean-up.ts`, `src/function-span.ts`, `src/roles.ts`), and made the corrections in the commits marked "with Claude".

## License

[Apache-2.0](LICENSE). [`docs/omega-resume.md`](docs/omega-resume.md) is a page of the Omega documentation by Future AGI, under the same license.
