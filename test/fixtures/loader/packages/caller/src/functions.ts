import { lookup } from "node:dns";
import { writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { Payload, prefix } from '@fixture/library/echo';
import { Both, Input as LocalInput } from './helpers.js';
import { Input } from './helpers.js';

const floor = 4, ceiling = 20_000, tooSmall = 3, tooBig = 20_001, fraction = 4.5;
const DUPLICATE = 4;
let count = 0;
let notAConstant = 42;
console.log("module loaded");

export function clean(text: string, suffix = "!", upper?: boolean): string {
  const payload: Payload = { text };
  const local: LocalInput = payload.text;
  const input: Input = upper ? local.toUpperCase() : local;
  return `${prefix}-${Both}-${input}${suffix}`;
}

export const counted = (input: unknown) => ++count;
export function write(text: string) { writeFileSync(join(process.env.HOME!, "should-not-exist"), text); }
export function loop(text: string) { while (true) {} }
export function throws(text: string) { throw new TypeError(text); }
export function special(input: unknown) {
  return [undefined, NaN, new TypeError("returned"), new Map([[1n, undefined]]), new Set([2n]), 3n,
    { type: "undefined" }];
}

function blocked(request: () => unknown) {
  try { request(); } catch (error) { return (error as Error).message; }
  return "not blocked";
}
const blockedAtImport = [blocked(() => new Socket().connect({ port: -1 })),
  blocked(() => fetch("data:,ok")), blocked(() => lookup("", () => {}))];
export function network(input: unknown) { return blockedAtImport; }
const envAtImport = Object.keys(process.env).sort();
export function environment(input: unknown) { return envAtImport; }

function local(input: unknown) { return input; }
export { local as alias };
export async function asyncFn(input: string) { return input; }
export function* generator(input: string) { yield input; }
export function useThing(input: string) { return input; }
export function twoRequired(input: string, required: number) { return required; }
export function numberOnly(input: number) { return input; }
export function optional(input?: string) { return input; }
export function defaulted(input = "default") { return input; }
export function noArgs() { return 1; }
