# Line endings

**9 functions lose part of their answer when the same text has Windows line endings.**

Checked 446 of 3,026 functions, with the texts of the project's own tests. For 388 more there were texts, but no answer to compare. 1 findings are in sensitive code and not shown.

This rule reports only. A function may refuse `\r` on purpose, so a human decides, and the crew fixes nothing here.

## To read

- hasHiddenDecisionText in packages/cli/src/chat/decision-surface-projection\.ts
  - Input: ` "a\n\tb" `
  - With \n: ` false `
  - With \r\n: ` true `
- parsePsProcessTable in packages/cli/src/chat/kill-tree\.ts
  - Input: ` "  100   100     1 node omega chat\n  201   201   100 bash -lc pnpm test --filte … re\ngarbage line without numbers\n   \n" `
  - With \n: ` [{"pid":100,"pgid":100,"ppid":1,"command":"node omega chat"},{"pid":201,"pgid":2 … nd":"bash -lc pnpm test --filter core"}] `
  - With \r\n: ` [] `
- scriptApprovalSubject in packages/cli/src/chat/orchestration-script-remote-approval\.ts
  - Input: ` "// plan\nrun();" `
  - With \n: ` {"label":"Orchestration script · 14 bytes · 2 lines","bytes":14,"lines":2,"text":"// plan\nrun();"} `
  - With \r\n: ` {"label":"Orchestration script · 15 bytes · 2 lines","bytes":15,"lines":2,"textWithheld":"unmaskable"} `
- splitStreamForRender in packages/cli/src/chat/tui/stream-format\.ts
  - Input: ```` "intro\n```ts\nconst x = 1" ````
  - With \n: ```` {"stable":"intro","pending":"```ts\nconst x = 1"} ````
  - With \r\n: ```` {"stable":"intro\r\n```ts\r\nconst x = 1","pending":""} ````
- usagePaths in packages/cli/src/cli-subcommand-help\.ts
  - Input: ` "Commands:\n  omega workflow list [--json]\n  omega workflow approve <id> --by < … ate --out <dir>\n  omega doctor [--fix]" `
  - With \n: ` {"type":"set","values":["workflow","workflow list","workflow approve","memory"," … hot","memory snapshot create","doctor"]} `
  - With \r\n: ` {"type":"set","values":["doctor"]} `
- omegaGitignoreHidesStudioFiles in packages/cli/src/dev/dev-key\.ts
  - Input: ` "# Written by Omega. Everything in .omega/ is private runtime state (chat transc … first-run-evidence.json\n!/framework/\n" `
  - With \n: ` true `
  - With \r\n: ` false `
- outputSpellingsOf in packages/cli/src/environment-variable-name\.ts
  - Input: ` "commit [redacted] run [redacted]\nagain [redacted]\n" `
  - With \n: ` ["commit [redacted] run [redacted]\nagain [redacted]\n","commit [redacted] run [ … un+%5bredacted%5d+again+%5bredacted%5d"] `
  - With \r\n: ` ["commit [redacted] run [redacted]\r\nagain [redacted]\r\n","commit [redacted] r … +%5bredacted%5d%0aagain+%5bredacted%5d"] `
- extractRunnableBlock in packages/cli/src/society/execution-verifier\.ts
  - Input: ```` "text\n```bash\necho hi\n```\n" ````
  - With \n: ` {"lang":"bash","code":"echo hi"} `
  - With \r\n: ` "undefined" `
- parseContractVerificationVerdict in packages/core/src/contract-verifier\.ts
  - Input: ` "CONTRACT_VERDICT: FAIL\nCOUNTEREXAMPLE: req 1 broke\nCOUNTEREXAMPLE: req 2 broke\nCOUNTEREXAMPLE: req 3 broke" `
  - With \n: ` {"verdict":"fail","counterexamples":["req 1 broke","req 2 broke","req 3 broke"], … q 2 broke\nCOUNTEREXAMPLE: req 3 broke"} `
  - With \r\n: ` {"verdict":"fail","counterexamples":["req 3 broke"],"summary":"CONTRACT_VERDICT: … 2 broke\r\nCOUNTEREXAMPLE: req 3 broke"} `

