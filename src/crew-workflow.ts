import { join } from "node:path";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, toolStep,
  outputStep, tool, type AgentWorkflowCheckpoint, type ContentPart, type JsonObject, type JsonValue } from "@future-agi/omega-core";
import { readJson, saveJson, type Job, type JobKind } from "./crew-queue.ts";
import { once } from "./steps.ts";
import type { Verdict } from "./verify-replay.ts";

export type StepResult = JsonObject & { verdict: Verdict };
export type StepContext = { job: Job; dir: string; key: string; deadline: number };
export type CrewStep = (input: StepResult, context: StepContext) => StepResult | Promise<StepResult>;
export type StepName = "fuzz" | "verify" | "record" | "deep" | "replay" | "read_sonar" | "pick" | "fix" | "prove" | "open_pr" | "gate" | "merge";
export type StepTable = Partial<Record<StepName, CrewStep>>;
const pipelines: Record<JobKind, StepName[]> = {
  commit: ["fuzz", "verify", "record"], sweep: ["fuzz", "verify", "record"], deep: ["deep", "verify", "record"],
  replay: ["replay"], sonar: ["read_sonar", "pick"], fix: ["fix", "prove", "open_pr", "gate", "merge"],
};

export function supports(kind: JobKind, steps: StepTable) {
  return pipelines[kind].every((step) => typeof steps[step] === "function");
}

function result(value: JsonValue | ContentPart[]): StepResult {
  if (value && typeof value === "object" && !Array.isArray(value) &&
      (value.verdict === "PROCEED" || value.verdict === "HALT" || value.verdict === "UNKNOWN")) return value as StepResult;
  throw new Error("Workflow step did not return a verdict");
}

type Decided = (step: StepName, result: StepResult) => void;

function buildWorkflow(context: Omit<StepContext, "key">, steps: StepTable, onStep: (name: StepName) => void, onDecided: Decided) {
  const { job, dir } = context;
  const tools = new ToolRegistry();
  let previous = "input";
  const nodes = pipelines[job.kind].map((name) => {
    const key = `${job.id}-${name}-${job.attempt ?? 1}`;
    const operation = tool({ name, description: `Crew ${name}`, inputSchema: { type: "object" },
      async execute({ received }) {
        const input = result(received);
        if (input.verdict !== "PROCEED") return input;
        // An inconclusive publication retries the same PR, not a new patch on the same branch.
        if (job.kind === "fix" && job.publication && (name === "fix" || name === "prove" || name === "open_pr" ||
            (name === "gate" && input.gateCommit === input.commit && typeof input.commit === "string"))) return input;
        onStep(name); // here and not on the event of the runner: a refused job still passes through the steps after it
        const { value, reused } = await once(join(dir, "steps"), key, async () => {
          const output = result(await steps[name]!(input, { ...context, key }));
          return output.private === true ? { verdict: output.verdict, private: true } : output;
        });
        if (!reused) onDecided(name, value);
        return value;
      },
    });
    tools.register(operation);
    const source = previous === "input" ? "input" : `nodes.${previous}.content`;
    previous = name;
    return toolStep(name, operation, { arguments: { received: `{{${source}}}` } });
  });
  const { workflow } = defineWorkflow({ name: `crew-${job.kind}`,
    steps: [inputStep("input"), ...nodes, outputStep("output", { inputFrom: `nodes.${previous}.content` })] });
  return { workflow, tools };
}

export async function runWorkflow(context: Omit<StepContext, "key">, steps: StepTable,
  onStep: (name: StepName) => void, onResume: (name: string, kept: number) => void, onDecided: Decided = () => {}): Promise<StepResult> {
  const { job, dir } = context;
  if (!supports(job.kind, steps)) throw new Error("Job steps unavailable");
  const { workflow, tools } = buildWorkflow(context, steps, onStep, onDecided);
  const name = `checkpoint-${job.id}.json`;
  const checkpoint = readJson<AgentWorkflowCheckpoint>(join(dir, name));
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry(), tools, journal: false, autoTracing: false });
  let persistenceError: unknown;
  const runner = new AgentWorkflowRunner({ runtime, journal: false, onEvent(event) {
    if (event.kind !== "workflow.checkpointed" || !event.checkpoint) return;
    try { saveJson(dir, name, event.checkpoint); }
    catch (error) { persistenceError = error; throw error; }
  } });
  const input = { input: { ...(job.payload ? { payload: job.payload } : {}),
    ...(job.counterexample !== undefined ? { counterexample: job.counterexample } : {}), ...job.publication,
    verdict: "PROCEED" } };
  if (checkpoint) onResume(checkpoint.nextNodeIds[0] ?? "output",
    pipelines[job.kind].filter((step) => checkpoint.completedNodeIds.includes(step)).length);
  const run = await (checkpoint ? runner.resume(workflow, input, { checkpoint }) : runner.run(workflow, input));
  if (persistenceError) throw new CheckpointWriteError("Could not save workflow checkpoint", { cause: persistenceError });
  if (run.status !== "succeeded") throw new Error("Workflow did not succeed");
  return result(run.output);
}

export class CheckpointWriteError extends Error {}
