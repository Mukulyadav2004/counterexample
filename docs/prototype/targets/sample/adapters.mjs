// One adapter per parser: where it is, what to feed it, and how to run it over a list of parts.
const inputs = [["lines", "one\ntwo é😀\nthree\n"]];
const reader = (name) => ({
  name, file: "src/lines.ts", inputs,
  run: (module, parts) => { const parser = new module[name](); return parts.flatMap((part) => parser.push(part)); }
});
export const ADAPTERS = [reader("LineReader"), reader("SafeLineReader")];
