Read AGENTS.md and src/crew.ts. SonarQube reports one open issue in this repository:
- src/crew.ts, line 19, typescript:S7737: "Do not use an object literal as default for parameter `duties`."
Fix it. openCrew must behave exactly as before for every caller: without the argument the crew hunts and does not clean up. Give the default a name in this file.
Change only src/crew.ts. Do not change a test and do not silence SonarQube with a comment.
