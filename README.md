# Counterexample

**Who checks your AI agent at 3 AM?**

[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=Mukulyadav2004_counterexample&metric=alert_status)](https://sonarcloud.io/project/overview?id=Mukulyadav2004_counterexample) [![Demo video](https://img.shields.io/badge/demo_video-2:19-red)](https://www.youtube.com/watch?v=3NZoS8bYvso) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

[![Watch the demo: merged at 03:07, reviewed by nobody](docs/img/video.png)](https://www.youtube.com/watch?v=3NZoS8bYvso)

> **Demo video:** [https://www.youtube.com/watch?v=3NZoS8bYvso](https://www.youtube.com/watch?v=3NZoS8bYvso)

## The problem

It is 3 AM. You are asleep. Your AI agent is not. It finds a bug, writes a fix, the tests are green, it merges. At 9, production is broken.

![3 AM: the agent merges a fix. 9 AM: production is broken. Who checks the agent?](docs/img/problem.gif)

Flaky tests, old packages, noisy alerts, tech debt: these night jobs go to agents now, and they all end the same way. An agent changed the code, and nobody was watching. Green tests do not settle it, because tests only try what someone thought of.

## The idea

**Counterexample makes the agent prove its fix.** It is a crew of agents that finds the input that proves your code wrong, and then proves the fix right. A model never decides whether something is a bug, or whether a fix is correct. Running code decides both.

![Tirion builds it, Omega runs it, SonarQube checks it](docs/img/trio.gif)

| | |
| --- | --- |
| [**Tirion**](https://www.tirioncode.com/) builds it | It was the main tool for writing the crew, and it writes every fix at night |
| [**Omega**](https://github.com/future-agi/omega) runs it | Every job is a workflow. Each step is saved, so nothing finished is done twice |
| [**SonarQube**](https://sonarcloud.io/project/overview?id=Mukulyadav2004_counterexample) checks it | It gives the crew work, and nothing is merged before its quality gate is green |

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). The drawn scenes here are illustrations. The numbers, the reports and the recording of the plug test are real.

## Where to look

| What the hackathon asks | Where to see it |
| --- | --- |
| Tirion built the project | Every commit says who built it. The steps "built with Tirion", their prompts and what Tirion answered are in [`docs/build/`](docs/build/) |
| Tirion works inside the crew | Tirion is the Fixer. It wrote every change in the [pull requests of the fork](https://github.com/Mukulyadav2004/omega/pulls?q=is%3Apr) |
| The agents rely on SonarQube | They take work from its open issues, and nothing is merged until it is green. [PR 6](https://github.com/Mukulyadav2004/omega/pull/6): every answer was the same, SonarQube said no, so it was closed and went back to Tirion |
| SonarQube on this repo | [Gate passed](https://sonarcloud.io/project/overview?id=Mukulyadav2004_counterexample), and [the issues it found and we fixed](https://sonarcloud.io/project/issues?id=Mukulyadav2004_counterexample&issueStatuses=FIXED) |
| Clear roles that hand over work | [The night, step by step](runs/2026-12-23-official/STORY.md), made from the log |
| No finished work is repeated | `npm ci && npm run plug`: two minutes, no keys |
| Six hours unattended, with a log | [Morning report](runs/2026-12-23-official/MORNING.md), [full log](runs/2026-12-23-official/night.jsonl) |
| A real chore | Two real bugs in Omega, one reported upstream by hand: [future-agi/omega issue 833](https://github.com/future-agi/omega/issues/833) |

## Then I let it run

At 11:40 IST on 23 December I started the crew on Omega, the framework it is built on, and walked away. **Twelve seconds later it had found a bug in Omega itself.** Three minutes later Tirion had written a fix, the crew had compared the old and the new function 1,976,583 times, SonarQube's gate was green, and the fix was merged into my fork. By 11:50 a second real bug had gone the same way. Then it kept working, alone, for 6 hours 17 minutes.

![Results of the long run](docs/img/results.png)

## A real catch

A model lists its sources, then gives its answer as JSON. With 63 brackets in front, Omega reads the answer. With 64, the answer is gone.

![63 brackets: Omega reads the answer. 64 brackets: no answer](docs/img/bug.gif)

| | Bug | Smallest input that shows it | Fix | Compared, old against new |
| --- | --- | --- | --- | ---: |
| F-001 | `SseDecoder` changes or loses an event | a chunk that ends between `\r` and `\n` | [PR 1](https://github.com/Mukulyadav2004/omega/pull/1), merged | 1,976,583 |
| F-002 | `extractJsonFromReply` misses the JSON in a model's reply | 64 brackets before it, for example citations like `[1]`. With 63 it works | [PR 2](https://github.com/Mukulyadav2004/omega/pull/2), merged | 20,743 |
| F-003 | `extractStructuredOutput`, same cause | same as F-002 | closed by PR 2, which the crew noticed by itself | |

Both were still in Omega's `main` and `develop` on 23 December. I reported F-002 by hand as [issue 833](https://github.com/future-agi/omega/issues/833). The crew never writes to the upstream project.

**After the run** I added a fourth rule, for line endings. On Omega it compared 446 of 3,026 functions and pointed at 10 ([report](runs/2026-12-23-line-endings/LINE-ENDINGS.md)). The most serious one is `parseContractVerificationVerdict`: it reads a checker's `FAIL` as `abstain` when the reply has Windows line endings and another line after the last counterexample, so a failed check is lost. Most of the others refuse `\r` on purpose or never get such a text. That is why this rule only reports.

## The proof

The old code and the new code get the same 20,000 inputs. One wrong answer, and the fix is thrown out. Tirion gets that input and tries again.

![A fix is rejected, comes back, is proven, and is merged after SonarQube](docs/img/proof.gif)

Where the old function was right, the new one must agree with it. Where the old one was wrong, the new one must be right. This is checked on the rule's own ladder, on 20,000 random inputs with a logged seed, and on the edges. A fix that only raises a limit from 64 to 1,000 is rejected with a counterexample, and the Fixer gets that counterexample for its next attempt.

**The proof of a clean-up** is stricter, because nothing may change. The old and the new function get every text from the project's own tests that mention it, and 20,000 random edits of those texts. One different answer sends the change back. So does a change outside the function, or a comment that silences SonarQube. At the next round SonarQube reads the fork again, and the report says for each function whether its issues are really gone.

`UNKNOWN` is a verdict of its own. A check that could not run is never counted as "no bug" or "proven".

## The crew

![From the queue to the merge](docs/img/crew.png)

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

The crew has two duties. `DUTY=hunt` or `DUTY=clean-up` keeps it to one of them.

| | Hunt | Clean up |
| --- | --- | --- |
| Starts from | a rule that a function breaks | the open issues SonarQube lists on the fork |
| Tirion gets | the function, a failing test, the last counterexample | the function, its issues, a test that holds the answers of today |
| The change must | repair the wrong answers, keep the right ones | keep every answer |
| Merged when | proven, and the quality gate is green | proven, the gate is green, and SonarQube finds no new issue |

**The rules.** They need no expected values, so they work on code nobody wrote tests for.

- *Text in front.* If `f` gives the same answer with 1, 3 and 7 pieces of noise before the payload, it must give that answer with 64 or 1,025 pieces too.
- *Chunks.* A stream parser must return the same events however the stream is cut.
- *Crash.* Ordinary text must not end in an engine error. A call that hangs is noted, but not yet confirmed as a bug.
- *Line endings.* A function that reads several lines must give the same kind of answer when they end in `\r\n`. The texts come from the project's own tests. This rule is a command of its own, `npm run line-endings -- <folder>`, outside the crew, and nothing is fixed because of it.

## The second night job: tech debt

**The clean-up night.** In the evening the crew ran once more, for 51 minutes, only with its second duty: [morning report](runs/2026-12-23-clean-up/MORNING.md), [step by step](runs/2026-12-23-clean-up/STORY.md), [log](runs/2026-12-23-clean-up/night.jsonl). SonarQube read 876 files of the fork and listed 742 open issues. 137 of them are inside functions that the crew can compare before and after a change. 5 functions were cleaned up, proven unchanged on about 20,000 texts each, and merged ([parseX11Color](https://github.com/Mukulyadav2004/omega/pull/3), [extractCodeBlocks](https://github.com/Mukulyadav2004/omega/pull/4), [orchestrationScriptRunTitle](https://github.com/Mukulyadav2004/omega/pull/5), [canonicalJson](https://github.com/Mukulyadav2004/omega/pull/7), [sanitizeDockerName](https://github.com/Mukulyadav2004/omega/pull/8)). That is 5 issues. SonarQube read the fork again at the end and no longer lists the issues of all of them. 1 attempt was refused on the way, by SonarQube: [PR 6](https://github.com/Mukulyadav2004/omega/pull/6). This run is shorter than six hours and does not replace the long one. It shows the second duty on a real project.

![The morning report of the clean-up night](docs/img/morning.jpg)

## Pull the plug

This is a recording, at 1.6 times the speed. The crew is killed with `kill -9` in the middle of a job and started again with the same command.

![The crew is killed in the middle of a job and goes on from the last saved step](docs/img/plug.gif)

**Try it yourself:** `npm ci && npm run plug`. It takes two minutes and needs no keys. It ends with a check that the finished step did not run twice.

Every job is an Omega workflow. After each step the checkpoint is written to disk and synced. Each step writes its result once, so a step that finished is never done again, also when the process dies between the work and the checkpoint. The log is a chain of hashes: a line that was changed later is found by `verify-log`, except for the last line.

The tests kill the crew with `SIGKILL` during every single step and check that each effect happened exactly once ([`test/crew-workflow.test.ts`](test/crew-workflow.test.ts), [`test/night.test.ts`](test/night.test.ts)).

## What SonarQube did

SonarQube Cloud works in three places.

- **At night, as a source of work.** The Inspector has it read [the fork](https://sonarcloud.io/project/overview?id=Mukulyadav2004_omega) and takes over the open issues that the crew can prove a change for.
- **At night, on every change.** The crew opens a pull request in the fork, waits for its quality gate, and merges only when it is green. When the gate is red, its issues go back to Tirion for the next attempt. In a file that SonarQube has already read on main, one new issue is enough to send a change back. (Until the evening of 23 December this way back was broken: the crew asked for the issues with a parameter that the API no longer takes. Both gates of the long run were green the first time, so nobody saw it. It came to light when the clean-up duty was built.)
- **On this repo, on every push.** It found real points in the crew's own code, and Tirion fixed them. Commands were started by name, so the first match in `PATH` decided which program ran: that is now [`src/executable.ts`](src/executable.ts) ([step 12](docs/build/prompts/12-sonar.md)). Lists were sorted without a compare function, and the temporary folder came straight from the environment ([step 13](docs/build/prompts/13-sorting.md)). In the evening it found one more in the new code, and Tirion fixed that too ([step 14](docs/build/prompts/14-defaults.md)). Today there are [no open issues](https://sonarcloud.io/project/issues?id=Mukulyadav2004_counterexample&issueStatuses=OPEN%2CCONFIRMED).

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

## Limits, honestly

- **Most functions were only checked for crashes.** In the long run that is 2,765 of 3,026, because their answer does not come from the end of the text. 190 did not load outside their own program, 2 were inconclusive.
- **It finds what it can find early.** All three bugs came in the first quarter of an hour. After that the crew checked single functions for a minute each. More rules would help more than more hours. That is why it now cleans up when there is nothing left to hunt.
- **The local model did not answer.** The Scout asks a small model to pick one of its top ten functions. It gave no usable answer three times, so the Scout switched it off and picked by its fixed score. The log shows it.
- **One false alarm.** The run of the night before flagged a function that throws a `TypeError` on purpose. The crash rule was narrowed after that ([runs/README.md](runs/README.md)).
- It tests exported functions that take one string, and parsers with an adapter. That is a small part of a project.
- The clean-up leaves most SonarQube issues alone: those outside such functions, and those in functions whose tests do not reach at least five different answers. A rule that asks for a different behaviour, like another hash, cannot be satisfied without changing answers, so such an issue is given up and left to a human.
- The proof is testing, not mathematics. It covers many inputs, not all.
- Pull requests on the Omega fork are scanned without coverage, because Omega has no coverage provider installed.
- **Known gaps, found in a review on the last evening.** The proof compares the function that was changed, not the other functions of the same file: for those, only the project's own tests run. Answers that are a `Date` or a `URL` all look the same to the crew, so a wrong one is missed.

## How it was built

Tirion was the main tool: it wrote the crew step by step with ChatGPT's `gpt-6.2-sol` (the first step with `gpt-5.4-nano`). Every prompt is in [`docs/build/prompts/`](docs/build/prompts/), and each commit says who built it.

Other AI tools: **Claude** planned the project, wrote the prototype in [`docs/prototype/`](docs/prototype/) and the prompts, reviewed the code, finished step 9 (`src/prove.ts`) when the provider's safety filter stopped Tirion on a false alarm, wrote the line endings rule (`src/line-endings.ts`, `src/test-texts.ts`) and the clean-up duty (`src/sonar-issues.ts`, `src/clean-up.ts`, `src/function-span.ts`, `src/roles.ts`) and the story made from a log (`src/story.ts`), and made the corrections in the commits marked "with Claude".

## License

[Apache-2.0](LICENSE). [`docs/omega-resume.md`](docs/omega-resume.md) is a page of the Omega documentation by Future AGI, under the same license.
