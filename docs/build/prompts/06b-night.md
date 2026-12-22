Context: Counterexample is a correctness tester, in the family of property-based testing. It runs overnight on a local checkout and reports functions that return a wrong answer. The commands "night" and "resume" still print "not built yet". This task writes the main loop.

Read AGENTS.md, src/crew.ts, src/crew-queue.ts, src/crew-steps.ts, src/lock.ts, src/log.ts, src/report.ts and src/cli.ts.

Create src/night.ts with runNight({ resumeOnly }) and call it from the two commands.
1. Start: take the run lock, call stopLeftoverAgent, open the crew, add the sweep jobs if this run has none yet.
2. Loop: take the next job, run it, finish it with its findings. The loop ends when HOURS (a decimal number such as 0.05) have passed since the first start of this run. A restart does not reset that clock. When the sweep is done, deep jobs follow. If there is no job, wait 5 seconds and look again. The loop does not end early.
3. A job that throws is logged, finished as failed, and the loop goes on. A job that was active in two starts in a row and did not finish is finished as failed too.
4. A rejected fix adds a fix job with attempt+1 and its counterexample. After 3 attempts the finding is needs_human. Fix jobs are added only when the step table has the fix steps. They come in a later task: do not write stubs for them.
5. Log: the start with target, commit, hours and number of functions; the steps; each finding that is not private, and only a count for the private ones; a heartbeat every 60 seconds with jobs done, jobs waiting, findings and current step; the resumed lines; the end. Then write the report with src/report.ts.
6. Runs are folders $RUNS_DIR/<date>-<time>, default runs. night continues the newest unfinished run of the same TARGET or starts a new one. resume only continues, and exits 2 when there is none.
7. On SIGINT and SIGTERM: log it, release the lock and exit. The run stays unfinished.
Test in test/night.test.ts with TARGET=sample, a temporary RUNS_DIR and HOURS of about 20 seconds: start the command as a child, stop it abruptly with SIGKILL after the first finding, start it again and assert exit 0, one run folder, one finding each for findLink and LineReader, no finished job that ran twice, verify-log ok and a MORNING.md.
