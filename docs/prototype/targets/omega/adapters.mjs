// Omega's stream parsers.
const bytes = (text) => new TextEncoder().encode(text);
const sse = (nl) => ["permission.prompt", "permission.resolved", "x"].map((name, i) => `event: ${name}${nl}data: {"id":"p${i}","t":"é😀"}${nl}${nl}`).join("");
const a2a = (nl) => [1, 2].map((i) => `data: {"jsonrpc":"2.0","id":${i},"result":{"kind":"message","messageId":"m${i}","role":"agent","parts":[{"kind":"text","text":"é😀"}]}}${nl}${nl}`).join("");
const bodyOf = (parts) => new ReadableStream({ start(c) { parts.forEach((part) => c.enqueue(part)); c.close(); } });
const collect = async (events) => { const out = []; for await (const event of events) out.push(event); return out; };
const frame = (opcode, text, fin = true) => {
  const data = Buffer.from(text), mask = Buffer.from([1, 2, 3, 4]);
  return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | data.length]), mask, Buffer.from(data.map((b, i) => b ^ mask[i & 3]))]);
};
const LINES = [["\\n", "\n"], ["\\r\\n", "\r\n"]];
const each = (make) => LINES.map(([label, nl]) => [label, make(nl)]);

// One adapter per parser: where it is, what to feed it, and how to run it over a list of parts.
export const ADAPTERS = [
  { name: "SseDecoder", file: "packages/cli/src/permission-watch.ts", inputs: each(sse),
    run: (m, parts) => { const d = new m.SseDecoder(); return parts.flatMap((p) => d.push(p)); } },
  { name: "FrameParser", file: "packages/cli/src/runs-stream.ts", inputs: each(sse),
    run: (m, parts) => { const out = [], d = new m.FrameParser((f) => out.push(f), () => {}, () => new Error("too big")); parts.forEach((p) => d.push(p)); return out; } },
  { name: "RemoteSseParser", file: "packages/sdk/src/remote/sse.ts", inputs: each(sse),
    run: (m, parts) => { const out = [], d = new m.RemoteSseParser((f) => out.push(f)); parts.forEach((p) => d.push(p)); return out; } },
  { name: "eventStream", file: "packages/studio-adapter-bridge/src/client.ts", inputs: each((nl) => bytes(sse(nl))),
    run: (m, parts) => collect(m.eventStream(bodyOf(parts))) },
  { name: "readServerSentEventData", file: "packages/core/src/models.ts", inputs: each((nl) => bytes(sse(nl))),
    run: (m, parts) => collect(m.readServerSentEventData(bodyOf(parts))) },
  { name: "streamA2ASseResponses", file: "packages/core/src/a2a-client.ts", inputs: each((nl) => bytes(a2a(nl))),
    run: (m, parts) => collect(m.streamA2ASseResponses(new Response(bodyOf(parts), { headers: { "content-type": "text/event-stream" } }))) },
  { name: "readJsonLines", file: "packages/core/src/native-provider-support.ts", inputs: [["json lines", bytes('{"a":"é😀"}\r\n{"b":2}\n\n{"c":[1,2]}')]],
    run: (m, parts) => collect(m.readJsonLines(bodyOf(parts))) },
  { name: "RespReplyParser", file: "packages/memory/src/backends/memory-redis-client.ts", inputs: [["redis replies", bytes("+OK\r\n$6\r\né😀\r\n*2\r\n:12\r\n$-1\r\n-ERR no\r\n")]],
    run: (m, parts) => { const d = new m.RespReplyParser(); return parts.flatMap((p) => d.push(Buffer.from(p))).map((r) => r?.message ?? r); } },
  { name: "WebSocketFrameReader", file: "packages/agent-server/src/serve/mounts/langgraph/websocket.ts", inputs: [["frames", Buffer.concat([frame(1, "hé", false), frame(9, "ping"), frame(0, "😀"), frame(1, "end")])]],
    run: (m, parts) => { const d = new m.WebSocketFrameReader({ maxMessageBytes: 1000 }); return parts.flatMap((p) => d.push(Buffer.from(p))).map((x) => [x.kind, String(x.data ?? "")]); } },
  { name: "OutputByteCounter", file: "packages/core/src/output-byte-cap.ts", inputs: [["emoji at the limit", "aé😀b漢😀😀c"]],
    run: (m, parts) => { const d = new m.OutputByteCounter(14); return [parts.map((p) => d.push(p)).join("") + d.finish(), d.keptBytes, d.originalBytes, d.cut]; } },
  { name: "speech segmenter", file: "packages/core/src/speech-text-segmenter.ts", inputs: [["sentences", "Hello there, world. It costs 3.50 today! “Really?” she asked. 😀 Done… ok then.\nNext line here."]],
    run: (m, parts) => { const d = m.createOmegaSpeechTextSegmenter(); return [...parts.flatMap((p) => d.push(p)), ...d.finish()]; } }
];
