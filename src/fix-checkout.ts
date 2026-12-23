import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { env, expandFolders, type TargetConfig } from "./config.ts";
import { executable } from "./executable.ts";

function contained(parent: string, path: string) {
  const name = relative(parent, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`);
}

function localPath(repo: string, name: string) {
  const path = resolve(repo, name);
  if (!name || isAbsolute(name) || !contained(repo, path)) throw new Error("Invalid checkout-relative path");
  return path;
}

export function git(repo: string, ...args: string[]) {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execFileSync(executable("git"), ["-c", "core.hooksPath=/dev/null", "--literal-pathspecs", ...args], {
    cwd: repo, env: cleanEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
  });
}

export function fixRepo() {
  const base = realpathSync(env("BASE_REPO"));
  const repo = realpathSync(env("FIX_REPO"));
  if (contained(repo, base) || contained(base, repo)) return;
  if (realpathSync(git(repo, "rev-parse", "--show-toplevel").trimEnd()) !== repo) {
    throw new Error("FIX_REPO must be the checkout root");
  }
  return repo;
}

export function changes(repo: string) {
  return git(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none")
    .split("\0").filter(Boolean);
}

export function resetCheckout(repo: string, paths: string[]) {
  if (!paths.length) throw new Error("No configured reset paths");
  git(repo, "checkout", "--no-overlay", "HEAD", "--", ...paths);
  git(repo, "clean", "-fdq", "--", ...paths);
  git(repo, "checkout", "--no-overwrite-ignore", "--detach", "origin/main");
  if (changes(repo).length) throw new Error("Fix checkout is not clean after scoped reset");
  return git(repo, "rev-parse", "HEAD").trimEnd();
}

export function testPaths(repo: string, file: string, id: string, resetPaths: string[]) {
  const source = localPath(repo, file);
  const test = join(dirname(source), `counterexample-${id}.test.ts`);
  const scopes = resetPaths.map((path) => localPath(repo, path));
  if (source === test || ![source, test].every((path) => scopes.some((scope) => contained(scope, path)))) {
    throw new Error("Source and test must be distinct and covered by reset paths");
  }
  return { source: relative(repo, source), test: relative(repo, test) };
}

type Paths = ReturnType<typeof testPaths>;

// Verification emits these imports from the findings folder. Use the fix checkout
// for the subject and retain the original adapter module when moving the test.
export function relocatedTest(repo: string, paths: Paths, original: string) {
  const source = join(repo, paths.source);
  if (realpathSync(source) !== source || !lstatSync(source).isFile()) throw new Error("Not a regular source file");
  const destination = join(repo, paths.test);
  return readFileSync(original, "utf8").replace(
    /^(import (?:\* as subject|\{ ADAPTERS \}) from )(\"(?:[^\"\\]|\\.)*\");$/gm, (_, prefix: string, specifier: string) => {
      const target = prefix.startsWith("import *") ? source : resolve(dirname(original), JSON.parse(specifier));
      const name = relative(dirname(destination), target).split(sep).join("/");
      return `${prefix}${JSON.stringify(name.startsWith("../") ? name : `./${name}`)};`;
    });
}

export function copyTest(repo: string, paths: Paths, original: string) {
  const destination = join(repo, paths.test);
  const contents = relocatedTest(repo, paths, original);
  writeFileSync(destination, contents, { flag: "wx", mode: 0o600 });
  return { contents, mode: lstatSync(destination).mode };
}

function quote(value: string) {
  return /^[\w@./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

export function packageFolder(repo: string, config: TargetConfig, source: string) {
  return expandFolders(repo, config.workspaces).filter((dir) => contained(dir, join(repo, source)))
    .sort((a, b) => b.length - a.length)[0] ?? repo;
}

export function expandCommand(repo: string, config: TargetConfig, { source, test }: Paths, command: string) {
  const packageDir = packageFolder(repo, config, source);
  const pkg = packageDir === repo ? config.packageName : JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).name;
  if (typeof pkg !== "string" || !pkg) throw new Error("Workspace package has no name");
  const values = { package: pkg, file: relative(packageDir, join(repo, test)), source: relative(packageDir, join(repo, source)) };
  return command.replace(/\{(package|file|source)\}/g, (_, key: keyof typeof values) => quote(values[key]));
}

export function testCommand(repo: string, config: TargetConfig, paths: Paths) {
  return config.commands.testCommand ? expandCommand(repo, config, paths, config.commands.testCommand)
    : `node --test ${quote(paths.test)}`;
}

function unchangedTest(path: string, expected: ReturnType<typeof copyTest>) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.mode === expected.mode && readFileSync(path).equals(Buffer.from(expected.contents));
}

export function inspectFix(repo: string, { source, test }: Paths, expected: ReturnType<typeof copyTest>, head: string) {
  if (!unchangedTest(join(repo, test), expected)) return "Generated test changed";
  if (git(repo, "rev-parse", "HEAD").trimEnd() !== head) return "Checkout HEAD changed";
  if (changes(repo).some((entry) => entry !== `?? ${test}` && entry.slice(3) !== source)) return "Another file changed";
  const subject = join(repo, source);
  if (!lstatSync(subject, { throwIfNoEntry: false })?.isFile() || realpathSync(subject) !== subject) return "Source file replaced";
  if (!git(repo, "diff", "--name-only", "-z", "HEAD", "--", source)) return "Empty source diff";
}
