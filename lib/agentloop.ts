// A bounded tool-using agent loop (roadmap M2.7, docs/MODELS-AND-ROUTING.md 3.2 "agent triage"): the
// model reads, calls tools, and ends by calling one finishing tool whose input is the skill's answer.
// Written by hand on the Anthropic Messages API rather than with the Claude Agent SDK (which runs
// Claude Code as a subprocess with its own file and shell tools, and its own HTTP calls) or the SDK's
// tool runner: every model turn here is one call through lib/llm.ts askTurn, metered like any other
// call, and the loop owns its limits. Pure and tested (test/agentloop.test.ts, a fake model).
//
// Bounds: a step budget across the whole run (`maxSteps` model turns), a deadline for this stretch
// (a function's time limit: the loop stops before it and hands back its state to resume from), a
// cap on each tool result, a few nudges when the model stops without finishing, a few rejected
// answers. Only the tools passed in can run: any other name gets an error back, never a call.
// The answer goes through the skill's own check (`accept`); a rejected one is told to the model.

import type Anthropic from "@anthropic-ai/sdk";

export type LoopMessage = Anthropic.Beta.BetaMessageParam;
export type LoopBlock = Anthropic.Beta.BetaContentBlock;
// A tool as the model sees it. `strict`: its input is held to the schema exactly.
export type LoopTool = { name: string; description: string; input_schema: Record<string, unknown>; strict?: boolean };
// One model turn, as lib/llm.ts askTurn makes it.
export type Turn = { system: string; messages: LoopMessage[]; tools: LoopTool[]; timeoutMs: number; maxTokens?: number; effort?: "low" | "medium" };
export type TurnAnswer = { content: LoopBlock[]; stop: string | null; input: number; output: number; costUsd: number };

// Everything a run has done so far, kept between stretches (sealed in the job's meta).
export type LoopState = { messages: LoopMessage[]; steps: number; calls: number; input: number; output: number; costUsd: number; nudges: number; rejected: number };
// One model call, content-free (written to model_calls).
export type LoopEvent = { step: number; outcome: "ok" | "error" | "refused"; ms: number; input: number; output: number; costUsd: number; error?: string };

export const MAX_STEPS = 16; // model turns per run, across every stretch
export const TURN_MS = 120_000; // the longest one model call may take
export const MIN_TURN_MS = 25_000; // less time than this left: stop and resume in the next stretch
export const MAX_RESULT_CHARS = 12_000; // one tool result, as the model reads it
export const MAX_NUDGES = 2; // the model stopped without calling the finishing tool
export const MAX_REJECTS = 2; // the finishing tool's input failed the check

export const startState = (user: string): LoopState => ({ messages: [{ role: "user", content: user }], steps: 0, calls: 0, input: 0, output: 0, costUsd: 0, nudges: 0, rejected: 0 });

export type LoopOptions<O> = {
  system: string;
  tools: LoopTool[]; // the tools the model may call, the finishing one among them
  finish: string; // the finishing tool's name: its input is the answer
  state: LoopState; // startState(user), or a checkpoint to resume
  turn: (t: Turn) => Promise<TurnAnswer>;
  runTool: (name: string, input: unknown) => Promise<unknown>;
  accept: (input: unknown) => O; // the skill's check; throws when the answer won't do
  // After each step. False: this run lost its claim (another runner took it), so it stops.
  checkpoint?: (s: LoopState) => Promise<boolean>;
  record?: (e: LoopEvent) => void | Promise<void>;
  deadline: number; // ms since epoch: this stretch stops before it
  now?: () => number;
  maxSteps?: number;
  effort?: "low" | "medium";
  maxTokens?: number;
};
export type LoopResult<O> =
  | { kind: "done"; value: O; state: LoopState }
  // Out of time for this stretch: resume from `state` later.
  | { kind: "yield"; state: LoopState }
  | { kind: "failed"; reason: string; state: LoopState; error?: unknown };

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

// A tool's answer as the model reads it: JSON, cut to MAX_RESULT_CHARS.
export function resultText(out: unknown, max = MAX_RESULT_CHARS): string {
  const t = typeof out === "string" ? out : JSON.stringify(out ?? null);
  return t.length > max ? `${t.slice(0, max)}\n[cut: the rest of this result was left out]` : t;
}

type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
const ok = (id: string, text: string): ToolResult => ({ type: "tool_result", tool_use_id: id, content: text });
const bad = (id: string, text: string): ToolResult => ({ type: "tool_result", tool_use_id: id, content: text.slice(0, 600), is_error: true });

export async function runLoop<O>(o: LoopOptions<O>): Promise<LoopResult<O>> {
  const now = o.now || Date.now;
  const maxSteps = o.maxSteps ?? MAX_STEPS;
  const names = new Set(o.tools.map((t) => t.name));
  // A copy, so a failed stretch never leaves half a step in the caller's state.
  const s: LoopState = { ...o.state, messages: [...o.state.messages] };
  const fail = (reason: string, error?: unknown): LoopResult<O> => ({ kind: "failed", reason, state: s, error });
  for (;;) {
    if (s.steps >= maxSteps) return fail(`Stopped after ${maxSteps} steps without an answer`);
    const left = o.deadline - now();
    if (left < MIN_TURN_MS) return { kind: "yield", state: s };
    s.steps++;
    const t0 = now();
    let a: TurnAnswer;
    try {
      a = await o.turn({ system: o.system, messages: s.messages, tools: o.tools, timeoutMs: Math.min(TURN_MS, left), effort: o.effort, maxTokens: o.maxTokens });
    } catch (e) {
      await o.record?.({ step: s.steps, outcome: /declined/i.test(short(e)) ? "refused" : "error", ms: now() - t0, input: 0, output: 0, costUsd: 0, error: short(e) });
      return fail(short(e), e);
    }
    s.calls++;
    s.input += a.input;
    s.output += a.output;
    s.costUsd += a.costUsd;
    await o.record?.({ step: s.steps, outcome: "ok", ms: now() - t0, input: a.input, output: a.output, costUsd: a.costUsd });
    // The turn goes back exactly as it came (thinking blocks included), so the history only grows.
    s.messages.push({ role: "assistant", content: a.content as Anthropic.Beta.BetaContentBlockParam[] });
    if (a.stop === "max_tokens") return fail("The model's answer was cut off");
    const uses = a.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (!uses.length) {
      if (s.nudges >= MAX_NUDGES) return fail("The agent stopped without an answer");
      s.nudges++;
      s.messages.push({ role: "user", content: `Finish by calling ${o.finish} once with your answer (an empty list when nothing needs doing).` });
      if (o.checkpoint && !(await o.checkpoint(s))) return fail("Another runner took this job");
      continue;
    }
    // The finishing call ends the run once its input passes the check.
    const fin = uses.find((u) => u.name === o.finish);
    if (fin) {
      try {
        return { kind: "done", value: o.accept(fin.input), state: s };
      } catch (e) {
        s.rejected++;
        if (s.rejected > MAX_REJECTS) return fail(`The answer didn't pass the check: ${short(e)}`, e);
        s.messages.push({ role: "user", content: uses.map((u) => (u === fin ? bad(u.id, `Not saved: ${short(e)}. Fix it and call ${o.finish} again.`) : bad(u.id, `Not run: ${o.finish} was called in the same turn.`))) });
        if (o.checkpoint && !(await o.checkpoint(s))) return fail("Another runner took this job");
        continue;
      }
    }
    const results = await Promise.all(
      uses.map(async (u) => {
        if (!names.has(u.name)) return bad(u.id, `There is no tool named ${u.name} here.`);
        try {
          return ok(u.id, resultText(await o.runTool(u.name, u.input)));
        } catch (e) {
          return bad(u.id, `Error: ${short(e)}`);
        }
      }),
    );
    s.messages.push({ role: "user", content: results });
    if (o.checkpoint && !(await o.checkpoint(s))) return fail("Another runner took this job");
  }
}
