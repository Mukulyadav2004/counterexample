# Counterexample: rules for every session
Counterexample runs all night on a TypeScript project. It finds inputs on which a function gives a wrong answer, has a coding agent fix the function, and proves the fix before it is merged.

- Node 22 (22.18 or later, not 26), ESM, TypeScript run directly by Node. Erasable syntax only: no enums, no parameter properties, no namespaces. Relative imports end in .ts. No build step.
- Dependencies: only @future-agi/omega-core and fast-check. For development only: typescript and @types/node. They are installed. Do not install anything.
- Tests: node:test and node:assert/strict in test/. Every module ships with tests. Tests need no network, no model and no key, and finish within two minutes together.
- Files under 250 lines, functions under 40 lines, no deep nesting. SonarQube checks this.
- A result is PROCEED, HALT or UNKNOWN. A timeout, a load failure or a broken check is UNKNOWN. Never report UNKNOWN as "no bug".
- Model output never decides whether something is a bug or whether a fix is correct.
- A step that touches the outside world first checks whether it already happened.
- Never write tokens, or details of a finding with private=true, into the repo or the log.
- Never push to, open a pull request on, or mention the upstream repo. The only remote is $FORK.
- src/ knows no project. Names, folders, commands and parsers of a target live only in targets/<name>/.
- $FORK, $UPSTREAM and TARGET_COMMIT mean the fields fork, upstream and commit of targets/<name>/counterexample.config.json. BASE_REPO and FIX_REPO are local paths from the environment. TARGET names the target.
- In config commands {package} is the workspace package name, {file} the test file and {source} the source file, both relative to that package's folder. resetPaths are relative to the repo.
- docs/prototype/ is a working prototype. Read it, do not import it and do not change it.
- Do not commit, push or change git settings. Do not weaken or skip a test to make it pass. Stop when the checks pass and list the files you changed.
