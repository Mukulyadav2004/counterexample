import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { TargetConfig } from "./config.ts";
import { readJson } from "./crew-queue.ts";
import type { StepContext, StepResult } from "./crew-workflow.ts";
import { executable } from "./executable.ts";
import { changes, fixRepo, git, relocatedTest, testPaths } from "./fix-checkout.ts";
import { number, plural } from "./report-view.ts";
import { cleanUpRule } from "./clean-up.ts";
import { findingId as idPattern } from "./proof-checks.ts";
import type { Finding, Proof } from "./prove.ts";

export class GateError extends Error {}
export const sha = /^[0-9a-f]{40,64}$/;
const branchPattern = /^night\/[\w.-]+-[FC]-\d{3,}-[1-3]$/;
const base = "main";

// gh accepts owner/repo; Git commonly uses HTTPS or SSH for the same repository.
export function repository(value: string) {
  const github = /^(?:(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/))?([\w.-]+\/[\w.-]+?)\/?$/i;
  const slug = github.exec(value)?.[1];
  if (slug && slug.split("/").every((part) => /^[\w][\w.-]*$/.test(part))) return slug.replace(/\.git$/i, "").toLowerCase();
  if (isAbsolute(value)) return value;
}

export function guardedRepo(config: TargetConfig, input: StepResult) {
  const fork = config.fork && repository(config.fork), upstream = config.upstream && repository(config.upstream);
  if (!fork || !upstream || fork === upstream) throw new GateError("Fork and upstream must be set and different");
  const repo = fixRepo();
  if (!repo || input.repo !== repo) throw new GateError("Proof does not belong to FIX_REPO");
  const urls = (remote: string, push = false) => git(repo, "remote", "get-url", ...(push ? ["--push"] : []), "--all", remote).trimEnd().split("\n");
  const remotes = git(repo, "remote").split("\n");
  if (!remotes.includes("origin")) throw new GateError("FIX_REPO has no origin remote");
  if (remotes.includes("upstream") && urls("upstream", true).some((url) => url !== "DISABLED")) {
    throw new GateError("Upstream push must be disabled");
  }
  for (const push of [true, false]) {
    if (urls("origin", push).some((url) => (!isAbsolute(url) && !/^(https:\/\/|ssh:\/\/|git@)/.test(url)) || repository(url) !== fork)) {
      throw new GateError("Origin must point to the fork");
    }
  }
  return repo;
}

function gh(repo: string, fork: string, ...args: string[]) {
  const { SONAR_TOKEN: _token, ...env } = process.env;
  return execFileSync(executable("gh"), [...args, "--repo", fork], {
    cwd: repo, env: { ...env, GH_PROMPT_DISABLED: "1", GH_DEBUG: "" }, encoding: "utf8",
    timeout: 30_000, stdio: ["ignore", "pipe", "pipe"],
  });
}

type Pull = { number: number; url: string; state: string; headRefOid: string; headRefName: string;
  baseRefName: string; isCrossRepository: boolean };
const fields = "number,url,state,headRefOid,headRefName,baseRefName,isCrossRepository";
export type Publication = { number: number; url: string; branch: string; commit: string };

function safeUrl(text: unknown) {
  if (typeof text !== "string" || (process.env.SONAR_TOKEN && text.includes(process.env.SONAR_TOKEN))) return false;
  const url = new URL(text);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}

function matches(pr: Pull, branch: string, commit: string) {
  return pr.baseRefName === base && pr.isCrossRepository === false && pr.headRefName === branch && pr.headRefOid === commit &&
    Number.isSafeInteger(pr.number) && pr.number > 0 && safeUrl(pr.url);
}

function existing(repo: string, fork: string, branch: string, commit: string): Pull | undefined {
  const pulls: Pull[] = JSON.parse(gh(repo, fork, "pr", "list", "--state", "all", "--base", base, "--head", branch, "--json", fields));
  const sameRepo = pulls.filter((pr) => pr.isCrossRepository === false);
  if (!sameRepo.length) return;
  if (sameRepo.length !== 1 || !matches(sameRepo[0], branch, commit)) throw new GateError("Existing pull request differs from the proven fix");
  return sameRepo[0];
}

function description(finding: Finding, proof: Proof, upstream: string) {
  const slug = repository(upstream) ?? upstream;
  const clean = (text: string) => {
    const token = process.env.SONAR_TOKEN;
    if (token) text = text.replaceAll(token, "[redacted]");
    for (const value of new Set([slug, upstream])) {
      const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp(literal, "gi"), "[redacted]");
    }
    return text.replaceAll("@", "\\u0040");
  };
  const line = (label: string, value: unknown) => `    ${label}: ${clean(JSON.stringify(value) ?? "not recorded")}`;
  const evidence = [line("Proof counts", proof.counts), line("Seed", proof.seed), line("Proof base commit", proof.baseCommit), ""];
  if (finding.rule === cleanUpRule) {
    const issues = finding.issues ?? [];
    return {
      title: clean(`Clean up ${finding.function} (${plural(issues.length, "SonarQube issue")})`).slice(0, 240),
      body: [line("Function", finding.function), ...issues.map(({ rule, line: at, message }) => line(`Line ${at}, ${rule}`, message)),
        `    Old and new gave the same answer to ${number(proof.counts.compared)} texts.`, ...evidence, "A coding agent wrote the change."].join("\n"),
    };
  }
  return {
    title: clean(`${finding.function} returned the wrong result (${finding.rule})`).replace(/[\r\n\u2028\u2029]/g, " ").slice(0, 240),
    body: [line("Function", finding.function), line("Rule", finding.rule), line("Smallest input", finding.input),
      line("Want", finding.want), line("Got", finding.got), ...evidence, "A coding agent wrote the fix."].join("\n"),
  };
}

function evidence(repo: string, config: TargetConfig, input: StepResult, { dir, job }: StepContext) {
  const id = job.findingId;
  if (!id || !idPattern.test(id) || input.findingId !== id || input.private === true || job.payload?.private === true ||
      typeof input.file !== "string" || typeof input.proof !== "string" || !/^proof-[\w-]+\.json$/.test(input.proof)) {
    throw new GateError("Missing public proof for this fix");
  }
  const finding = readJson<Finding>(join(dir, "findings", `${id}.json`));
  const proof = readJson<Proof>(join(dir, input.proof));
  const paths = testPaths(repo, input.file, id, config.resetPaths);
  if (!finding || finding.private || finding.id !== id || finding.file !== paths.source || input.test !== paths.test ||
      typeof finding.function !== "string" || typeof finding.rule !== "string" ||
      !proof || proof.verdict !== "PROCEED" || proof.finding !== id || proof.seed !== input.seed ||
      !proof.baseCommit || !sha.test(proof.baseCommit) || !proof.fixedSha256) throw new GateError("Missing public proof for this fix");
  const verify = () => {
    const hash = createHash("sha256").update(readFileSync(join(repo, paths.source))).digest("hex");
    const original = join(dir, "findings", `${id}.test.ts`);
    const test = join(repo, paths.test);
    if (hash !== proof.fixedSha256 || !lstatSync(test).isFile() || realpathSync(test) !== test ||
        readFileSync(test, "utf8") !== relocatedTest(repo, paths, original)) {
      throw new GateError("Checkout differs from the proven fix");
    }
  };
  return { paths, finding, proof, verify };
}

function ref(repo: string, name: string) {
  return git(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", name).trimEnd();
}

function localBranch(repo: string, name: string) {
  return git(repo, "for-each-ref", "--format=%(refname)", `refs/heads/${name}`).split("\n").includes(`refs/heads/${name}`);
}

function prepare(repo: string, branch: string, { source, test }: ReturnType<typeof testPaths>, title: string, verify: () => void) {
  const remote = git(repo, "ls-remote", "--refs", "origin", `refs/heads/${branch}`).trimEnd().split("\t")[0];
  if (remote && !sha.test(remote)) throw new GateError("Could not identify the fork branch");
  if (!localBranch(repo, branch) && remote) {
    git(repo, "fetch", "--no-tags", "origin", `refs/heads/${branch}`);
    git(repo, "branch", branch, remote);
  }
  const exists = localBranch(repo, branch);
  if (exists) git(repo, "checkout", "--no-overwrite-ignore", branch);
  else {
    if (ref(repo, "HEAD") !== ref(repo, "origin/main")) throw new GateError("New fix branch is not based on fork main");
    git(repo, "checkout", "--no-overwrite-ignore", "-b", branch);
  }
  verify();
  if (changes(repo).some((entry) => ![source, test].includes(entry.slice(3)))) throw new GateError("Unexpected checkout changes");
  if (remote && ref(repo, "HEAD") !== remote) throw new GateError("Fork branch differs from local branch");
  if (ref(repo, "HEAD") === ref(repo, "origin/main") && !remote) {
    git(repo, "add", "--", source, test);
    git(repo, "-c", "commit.gpgsign=false", "commit", "--only", "-m", title, "--", source, test);
  }
  const paths = git(repo, "diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", "HEAD^", "HEAD").split("\0").filter(Boolean);
  if (git(repo, "rev-list", "--parents", "-n", "1", "HEAD").trimEnd().split(" ").length !== 2 ||
      paths.length !== 2 || !paths.includes(source) || !paths.includes(test) || changes(repo).length) {
    throw new GateError("Fix commit must contain only the proven file and generated test");
  }
  git(repo, "merge-base", "--is-ancestor", "HEAD^", "origin/main");
  return { commit: ref(repo, "HEAD"), remote };
}

export function openPull(repo: string, config: TargetConfig, input: StepResult, context: StepContext): Publication {
  const { paths, finding, proof, verify } = evidence(repo, config, input, context);
  const attempt = context.job.attempt ?? 1;
  const branch = `night/${basename(context.dir)}-${finding.id}-${attempt}`;
  if (!branchPattern.test(branch)) throw new GateError("Invalid fix branch");
  const { title, body } = description(finding, proof, config.upstream!);
  const { commit, remote } = prepare(repo, branch, paths, title, verify);
  const fork = config.fork!;
  let pr = existing(repo, fork, branch, commit);
  if (!pr) {
    if (!remote) git(repo, "-c", "push.followTags=false", "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
    gh(repo, fork, "pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body);
    pr = existing(repo, fork, branch, commit);
  }
  if (!pr) throw new GateError("Could not confirm the opened pull request");
  return { branch, commit, number: pr.number, url: pr.url };
}

export function publication(input: StepResult): Publication {
  const { number, url, branch, commit } = input;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || typeof url !== "string" || !safeUrl(url) ||
      typeof commit !== "string" || !sha.test(commit) || typeof branch !== "string" || !branchPattern.test(branch)) {
    throw new GateError("Missing pull request from open_pr");
  }
  return { number, url, branch, commit };
}

export function checkoutCommit(repo: string, commit: string) {
  if (changes(repo).some((entry) => !entry.startsWith("?? "))) throw new GateError("Fix checkout has tracked changes");
  git(repo, "checkout", "--no-overwrite-ignore", "--detach", commit);
}

/** A refused pull request does not stay open. The next attempt gets a new one. */
export function closePull(repo: string, fork: string, pr: Publication) {
  try { gh(repo, fork, "pr", "close", String(pr.number), "--comment", "SonarQube refused this attempt. The crew sends the issues back to the coding agent."); }
  catch { /* It is only tidiness. The verdict does not depend on it. */ }
}

export function mergePull(repo: string, fork: string, pr: Publication) {
  const state = () => {
    const pull: Pull = JSON.parse(gh(repo, fork, "pr", "view", String(pr.number), "--json", fields));
    if (!matches(pull, pr.branch, pr.commit) || pull.number !== pr.number || pull.url !== pr.url) {
      throw new GateError("Pull request no longer matches the proven fix");
    }
    return pull.state;
  };
  const before = state();
  if (before !== "MERGED") {
    if (before !== "OPEN") throw new GateError("Pull request is not open");
    gh(repo, fork, "pr", "merge", String(pr.number), "--squash", "--match-head-commit", pr.commit);
    if (state() !== "MERGED") throw new GateError("Pull request merge has not been confirmed");
  }
  git(repo, "fetch", "--no-tags", "origin");
  return ref(repo, "origin/main");
}
