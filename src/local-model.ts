import { createProviderFromModel } from "@future-agi/omega-core";

export type LocalModel = (prompt: string, maxOutputTokens: number, signal: AbortSignal) => Promise<string | undefined>;
export type ModelOptions = { model?: LocalModel; timeoutMs?: number };

const LOOPBACK = "http://localhost:11434";

export const askOllama: LocalModel = async (prompt, maxOutputTokens, signal) => {
  const model = process.env.OLLAMA_MODEL?.trim();
  if (!model) return;
  const provider = createProviderFromModel(`ollama:${model}`, { env: { OLLAMA_HOST: LOOPBACK }, retry: false,
    fetch: (request, init) => fetch(request, { ...init, redirect: "error" }) });
  const reply = await provider.generate({
    agent: { id: "night-local", name: "Night local", model: provider.id, instructions: "" },
    messages: [{ role: "user", content: prompt }], tools: [], modalities: ["text"], maxOutputTokens, signal,
  });
  if (reply.toolCalls?.length) return;
  return typeof reply.content === "string" ? reply.content : reply.content
    .map((part) => part.type === "text" ? part.text : "").join("");
};

export async function askLocal(prompt: string, tokens: number, options: ModelOptions = {}): Promise<string | undefined> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(undefined); }, options.timeoutMs ?? 60_000);
    });
    return await Promise.race([timeout, (options.model ?? askOllama)(prompt, tokens, controller.signal)]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
