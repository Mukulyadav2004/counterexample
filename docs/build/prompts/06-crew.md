Read AGENTS.md, src/log.ts, src/steps.ts, src/lock.ts, src/verify.ts and docs/omega-resume.md (Omega's guide "Resume after a crash"). Read the type declarations in node_modules/@future-agi/omega-core before you use its API.
Build src/crew.ts: the night runs on Omega and survives kill -9.
1. From @future-agi/omega-core use AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, toolStep, outputStep and tool.
2. One job is one workflow run: a straight line of tool steps. Kinds: sweep (one batch of functions: fuzz, verify, record), deep (one function or parser for a given number of seconds with a seed), replay and fix. A fix job is fix, prove, open_pr, gate, merge. replay and the fix steps are not built yet: register them through a table of step functions, so that they can be added without changing the crew, and until then the crew does not create such jobs. Every step returns { verdict, ... }. A step that receives anything but PROCEED does nothing and passes it on.
3. A rejected fix adds a new fix job with attempt+1 and the counterexample. After 3 attempts the finding is needs_human.
4. jobs.jsonl is the queue, written with fsync. Order: fix, new commits, sweep, replay, deep. When it is empty add deep jobs with a new seed. The night ends by time (HOURS), never because the queue is empty.
5. On every workflow.checkpointed event write the checkpoint to a temp file, fsync, rename. On start: checkpoint found, call runner.resume(workflow, input, { checkpoint }); else runner.run(workflow, input). Pass journal: false. Every step body runs inside once() with key <job>-<step>-<attempt>.
6. Before anything else on start, kill a leftover agent process group named in agent.pid in the run folder, if that process is still the agent.
7. Log a heartbeat every 60 seconds: jobs done, findings, current step. A failed job is logged and the night goes on.
8. After a resume log one line: resumed <job> at <step>, <n> finished steps kept, 0 repeated.
9. cli night starts a run in runs/<date>-<time>, or resumes the newest unfinished one. cli resume resumes only.
Test: a fake job with five steps that each append a line to effects.txt. For each step: start the crew as a child, SIGKILL it during that step, start it again, assert that every other step ran exactly once and that the log still verifies.
