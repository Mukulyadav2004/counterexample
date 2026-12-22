Read AGENTS.md, src/cli.ts, src/config.ts, src/gate.ts and src/night.ts. Build src/doctor.ts and connect the command "doctor".
It checks that a night can start and prints one line each: OK, WARN or FIX, with the exact command that solves it.
FIX when wrong: Node 22; tirion --version; git and gh; gh is signed in and can write to the fork (gh api repos/<fork> --jq .permissions.push); the fork is not the upstream; the push URL of upstream is DISABLED; BASE_REPO and FIX_REPO exist, are separate, clean in resetPaths and have node_modules; BASE_REPO is at the commit of the config; FIXER_TIRION_HOME has a settings file; SONAR_TOKEN is valid (api/authentication/validate) and can see the project of the target; the self-test of the sample passes; 10 GB of free disk.
WARN: the charger is not connected (pmset -g batt, only on macOS); Ollama does not answer or lacks OLLAMA_MODEL, because the crew has a fallback.
A target without a fork (the sample) skips the checks for fork, Sonar and the agent and says so. Exit 1 when there is a FIX. Never print a token.
Tests in test/doctor.test.ts with fake commands on PATH and a local HTTP server.
