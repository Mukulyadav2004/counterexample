/** Planted bug: forgets an unfinished line when the next chunk arrives. */
export class LineReader {
  push(chunk: string): string[] {
    return chunk.split("\n").slice(0, -1);
  }
}

/** Correct version. The tool must stay silent about it. */
export class SafeLineReader {
  private rest = "";

  push(chunk: string): string[] {
    const lines = (this.rest + chunk).split("\n");
    this.rest = lines.pop() ?? "";
    return lines;
  }
}
