#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const args = process.argv.slice(2);
const tool = basename(process.argv[1]);
appendFileSync(".git/commands", `${JSON.stringify({ tool, args })}\n`);
const option = (key) => args[args.indexOf(key) + 1];
const prop = (key) => args.find((arg) => arg.startsWith(`-D${key}=`))?.slice(key.length + 3);
const state = ".git/pull.json";
const git = (...argv) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...argv], { encoding: "utf8" }).trim();

if (tool === "npx") {
  assert.deepEqual(args.slice(0, 2), ["--yes", "@sonar/scan"]);
  assert.ok(process.env.SONAR_TOKEN);
  assert.ok(!args.some((arg) => arg.includes(process.env.SONAR_TOKEN)));
  assert.equal(prop("sonar.sources"), "packages/example");
  assert.equal(prop("sonar.inclusions"), "packages/example/src/source.ts");
  assert.equal(prop("sonar.projectKey"), "example_project");
  assert.equal(prop("sonar.organization"), "example_org");
  const coverage = prop("sonar.javascript.lcov.reportPaths");
  if (coverage) assert.match(readFileSync(coverage, "utf8"), /^SF:packages\/example\/src\/source\.ts$/m);
  else assert.equal(prop("sonar.coverage.exclusions"), "**/*");
  mkdirSync(".scannerwork", { recursive: true });
  process.stdout.write(process.env.SONAR_TOKEN);
  process.stderr.write(process.env.SONAR_TOKEN);
  if (existsSync(".git/broken-scan")) process.exit(2);
  if (prop("sonar.pullrequest.key")) {
    assert.equal(prop("sonar.pullrequest.key"), "12");
    assert.match(prop("sonar.pullrequest.branch"), /^night\//);
    assert.equal(prop("sonar.pullrequest.base"), "main");
    writeFileSync(".scannerwork/report-task.txt", `ceTaskUrl=${prop("sonar.host.url")}/api/ce/task?id=task12\n`);
  } else assert.equal(prop("sonar.branch.name"), "main");
} else {
  const fork = git("remote", "get-url", "origin");
  assert.equal(option("--repo"), fork);
  assert.equal(process.env.SONAR_TOKEN, undefined);
  const pull = existsSync(state) && JSON.parse(readFileSync(state, "utf8"));
  assert.equal(args[0], "pr");
  switch (args[1]) {
    case "list":
      console.log(JSON.stringify(pull ? [pull] : []));
      break;
    case "create": {
      assert.equal(option("--base"), "main");
      const headRefName = option("--head");
      const headRefOid = git("--git-dir", fork, "rev-parse", `refs/heads/${headRefName}`);
      const url = "https://github.com/example/fork/pull/12";
      writeFileSync(state, JSON.stringify({ number: 12, url, state: "OPEN", headRefName, headRefOid,
        baseRefName: "main", isCrossRepository: false }));
      console.log(url);
      break;
    }
    case "view":
      assert.equal(args[2], "12");
      console.log(JSON.stringify(pull));
      break;
    case "merge": {
      assert.equal(args[2], "12");
      assert.equal(pull.state, "OPEN");
      assert.ok(args.includes("--squash"));
      assert.equal(option("--match-head-commit"), pull.headRefOid);
      const parent = git("--git-dir", fork, "rev-parse", "refs/heads/main");
      const squash = git("--git-dir", fork, "commit-tree", `${pull.headRefOid}^{tree}`, "-p", parent, "-m", "Squash merge");
      git("--git-dir", fork, "update-ref", "refs/heads/main", squash, parent);
      writeFileSync(state, JSON.stringify({ ...pull, state: "MERGED" }));
      break;
    }
    default: throw new Error("Unexpected gh command");
  }
}
