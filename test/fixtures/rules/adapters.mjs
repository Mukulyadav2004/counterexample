export const ADAPTERS = ["brokenBytes", "cleanBytes"].map((name) => ({
  name, file: "functions.ts", inputs: [["encoded", Buffer.from("é😀")]],
  run: async (module, parts) => module[name](parts),
}));
