import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { pinnedRepo } from "../src/pinned-repo.ts";
import type { TargetConfig } from "../src/config.ts";

export type SelftestTarget = {
  name: string;
  bundled?: boolean;
  repo(config: TargetConfig): string | Promise<string>;
};

export const selftestTargets: SelftestTarget[] = [
  { name: "sample", bundled: true, repo: () => fileURLToPath(new URL("./sample/repo/", import.meta.url)) },
  { name: "omega", repo: (config) => process.env.BASE_REPO ? resolve(process.env.BASE_REPO)
    : pinnedRepo(fileURLToPath(new URL("../.cache/omega/", import.meta.url)), config) },
];
