import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TargetExpected = { sweep: string[]; chunks: string[] };
export type TargetCommands = {
  testCommand?: string;
  typecheckCommand?: string;
  coverageCommand?: string;
};

export type TargetConfig = {
  name: string;
  packageName: string;
  upstream?: string;
  fork?: string;
  commit?: string;
  sonarProjectKey?: string;

  workspaces: string[];
  sources: string[];
  resetPaths: string[];

  testTemplate: string;
  expected: TargetExpected;
  commands: TargetCommands;
  strict: boolean;
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULTS: Omit<TargetConfig, "name" | "packageName" | "testTemplate"> = {
  workspaces: ["packages/*"],
  sources: ["packages/*/src", "src"],
  resetPaths: [],
  expected: { sweep: [], chunks: [] },
  commands: {},
  strict: false,
};

type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

type AssertRecord = Record<string, unknown>;

function isRecord(x: unknown): x is AssertRecord {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function reqString(obj: AssertRecord, field: string): string {
  const value = obj[field];
  if (typeof value !== "string") throw new Error(`Missing required field: ${field}`);
  return value;
}

function optBool(obj: AssertRecord, field: string): boolean | undefined {
  const value = obj[field];
  return typeof value === "boolean" ? value : undefined;
}

function optStringArray(obj: AssertRecord, field: string): string[] | undefined {
  const value = obj[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((x) => typeof x !== "string")) {
    throw new Error(`Invalid field: ${field}`);
  }
  return value;
}

function optExpected(obj: AssertRecord): TargetExpected | undefined {
  const value = obj.expected;
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`Invalid field: expected`);
  const sweep = Array.isArray(value.sweep) ? value.sweep : undefined;
  const chunks = Array.isArray(value.chunks) ? value.chunks : undefined;
  if (!sweep || !chunks || sweep.some((x) => typeof x !== "string") || chunks.some((x) => typeof x !== "string")) {
    throw new Error(`Invalid field: expected`);
  }
  return { sweep, chunks };
}

function optCommands(obj: AssertRecord): TargetCommands {
  const commands: TargetCommands = {};
  const fields: Array<keyof TargetCommands> = ["testCommand", "typecheckCommand", "coverageCommand"];
  for (const field of fields) {
    const value = obj[field];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error(`Invalid field: ${field}`);
    commands[field] = value;
  }
  return commands;
}

export function loadTarget(name: string, targetsDir = join(ROOT, "targets")): TargetConfig {
  const file = join(targetsDir, name, "counterexample.config.json");
  if (!existsSync(file)) throw new Error(`Unknown target: ${name}`);

  const parsed = JSON.parse(readFileSync(file, "utf8") as string) as JsonValue;
  if (!isRecord(parsed)) throw new Error(`Invalid target config: ${name}`);

  const packageName = reqString(parsed, "packageName");
  const testTemplate = reqString(parsed, "testTemplate");

  const upstream = typeof parsed.upstream === "string" ? parsed.upstream : undefined;
  const fork = typeof parsed.fork === "string" ? parsed.fork : undefined;
  const commit = typeof parsed.commit === "string" ? parsed.commit : undefined;

  const workspaces = optStringArray(parsed, "workspaces") ?? DEFAULTS.workspaces;
  const sources = optStringArray(parsed, "sources") ?? DEFAULTS.sources;
  const resetPaths = optStringArray(parsed, "resetPaths") ?? DEFAULTS.resetPaths;
  const strict = optBool(parsed, "strict") ?? DEFAULTS.strict;
  const expected = optExpected(parsed) ?? DEFAULTS.expected;
  const commands = { ...DEFAULTS.commands, ...optCommands(parsed) };

  return {
    name,
    packageName,
    upstream,
    fork,
    commit,
    sonarProjectKey: typeof parsed.sonarProjectKey === "string" ? parsed.sonarProjectKey : undefined,
    workspaces,
    sources,
    resetPaths,
    strict,
    testTemplate,
    expected,
    commands,
  };
}

/** Expand directory patterns; only a whole `*` segment is special. */
export function expandFolders(repoDir: string, patterns: readonly string[]): string[] {
  const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory();
  const root = resolve(repoDir);
  if (!isDir(root)) return [];
  const folders = patterns.flatMap((pattern) => pattern.split("/").reduce((dirs, part) =>
    dirs.flatMap((dir) => part === "*"
      ? readdirSync(dir).sort((a, b) => a.localeCompare(b, "en")).map((name) => join(dir, name)).filter(isDir)
      : [join(dir, part)].filter(isDir)), [root]));
  return [...new Set(folders)];
}

export function targetRepoDir(name: string): string {
  const bundledRepo = join(ROOT, "targets", name, "repo");
  const repoDir = resolve(existsSync(bundledRepo) ? bundledRepo : env("BASE_REPO"));
  if (!statSync(repoDir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a repository directory: ${repoDir}`);
  return repoDir;
}

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}
