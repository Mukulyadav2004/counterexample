Context: Counterexample is a correctness tester, in the family of property-based testing. It calls pure functions of a TypeScript project with ordinary text of different lengths, offline, on a local checkout, and reports the ones that return a wrong answer, so that they can be fixed in our own fork. This task connects parts that already exist in this repo.

Read AGENTS.md, src/crew-workflow.ts, src/crew-queue.ts, src/selftest.ts, src/run-worker.ts, src/verify.ts and src/scout.ts.

Create src/crew-steps.ts. It exports a function that returns the step table for the sweep and deep jobs, with the steps fuzz, verify, record and deep, and a function that returns the list of sweep jobs for a target.
1. A sweep job holds about 40 functions, or one parser adapter. Order of the jobs: adapters, then functions in files with a numeric limit, then the rest.
2. fuzz sends one front-text job per function, or one chunks job for the adapter, to startWorker, as src/selftest.ts does. It passes the suspects on. No suspect means PROCEED with an empty list.
3. verify and record call verify() of src/verify.ts. The step result holds the ids that were written, the private count and the unknown count.
4. deep checks one function for 60 seconds with noise pieces and payloads that fast-check generates from the seed of the job, by the same front-text rule. It ends early when the deadline of the job is reached.
5. A function that could not be tested is counted with its reason. It does not stop the batch.
6. Step results are saved in checkpoints, so keep them small: counts, ids and suspects, not lists of all functions.
7. Put the choice of the repo folder (targets/<name>/repo if it exists, else BASE_REPO), which src/cli.ts makes now, in one shared function and use it in both places.
Tests in test/crew-steps.test.ts with the sample target: the jobs cover every function and adapter once; a sweep job through runWorkflow writes the finding for findLink; an adapter job writes the one for LineReader; a deep job on a correct function finds nothing and respects its deadline.
