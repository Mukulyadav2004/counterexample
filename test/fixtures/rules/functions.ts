export function wrongValue(text: string) {
  if (!text.includes("answer: 42")) return undefined;
  return { result: { number: 42 }, options: new Map([[1, text.length < 166 ? "ok" : "bad"]]) };
}

export function cleanValue(text: string) {
  return text.includes("answer: 42") ? { message: "answer: 42" } : undefined;
}

export function pathOrError(text: string) {
  if (!text.includes("answer: 42")) return undefined;
  return text.length < 180 ? { path: "/tmp/42", error: "unexpected value 42" } : undefined;
}

export function unstable(text: string) {
  return { result: 42, length: text.length };
}

export function crashOnText(text: string) {
  if (text.includes("type")) return (undefined as unknown as string).length;
  if (text.includes("range")) return new Array(-1);
  throw new RangeError("Maximum call stack size exceeded");
}

export function noCrash(text: string) {
  if (text === "[rejected") throw new TypeError("text must not contain a bracket"); // validation on purpose
  if (text === "fake") throw Object.assign(new Error("not native TypeError"), { name: "TypeError" });
  return new TypeError("a returned error");
}

export function loop(_text: string) { while (true) {} }

export function brokenBytes(parts: Uint8Array[]) {
  // Correct when pushed whole or in two pieces; drops the final byte on single-byte pushes.
  return parts.flatMap((part) => [...part]).slice(0, parts.length > 2 ? -1 : undefined);
}

export function cleanBytes(parts: Uint8Array[]) { return parts.flatMap((part) => [...part]); }
