# Run logs

`night.jsonl` is the log as the crew wrote it. Every line holds the hash of the line before it, so a later change shows: `node src/cli.ts verify-log <file>`.

| Folder | What it is |
| --- | --- |
| `2026-12-23-official` | The unattended run with fixes, on version `71a5625`. Found three bugs, merged two fixes, closed the third finding with one of them |
| `2026-12-23-clean-up` | The second duty, 51 minutes in the evening of 23 December: open SonarQube issues, 5 functions cleaned up and merged, 1 attempt refused |
| `2026-12-23-backup` | The run of the night before it, on an older version that could not fix anything yet. It also shows a false alarm, `supermemoryContainerToTenant`, which throws a `TypeError` on purpose. The crash rule was narrowed after that |

The `MORNING.md` files were made again from these logs with the current report code. The older report listed the same reason hundreds of times.
