// One adapter per parser: where it is, what to feed it, and how to run it over a list of parts.
// Generated tests copy the text of "run", so it may use only its arguments and top-level constants of this file.
const inputs = [["lines", "one\ntwo é😀\nthree\n"]];
const push = (parser, parts) => parts.flatMap((part) => parser.push(part));
export const ADAPTERS = [
  { name: "LineReader", file: "src/lines.ts", inputs, run: (module, parts) => push(new module.LineReader(), parts) },
  { name: "SafeLineReader", file: "src/lines.ts", inputs, run: (module, parts) => push(new module.SafeLineReader(), parts) },
];
