import "server-only";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { mailboxFor } from "./mail.ts";
import { appUrl } from "./google.ts";
import { log } from "./log.ts";
import { agentDue } from "./autotriage.ts";
import { candidatesFor, claimAgentRun, markAgentRun, notesFor, triageSettings } from "./autorun.ts";
import { personaFor } from "./learning.ts";
import { getSettings } from "./reminders.ts";
import { applyAllowed, createProposal } from "./proposals.ts";
import { getKinds, storeVoice, voiceInputFor } from "./voicebible.ts";
import { prepareDraft, settleDraft } from "./voicedraft.ts";
import { replyFields } from "./replydraft.ts";
import { draftSources } from "./skills/draft.ts";
import type { TriageInput } from "./skills/triage.ts";
import { SkillCheckError } from "./skillrun.ts";
import type { Tool, ToolContext } from "./agent.ts";
import { RECORD_SKILL_RUN_SQL, SKILL_OF, answerSkill, openTicket, parseAnswer, sealTicket, skillMaterial, type AgentRun, type AnswerParts, type SkillTool, type Ticket } from "./skillmcp.ts";

// The skills as MCP tools (roadmap M2.8, lib/skillmcp.ts): gathering each skill's material from the
// mailbox as its own runner does (candidatesFor / personaFor / notesFor for triage, voiceInputFor for
// the voice profile, prepareDraft for a reply), and storing a checked answer where that runner would:
// an Auto triage batch, the voice profile, an Agent draft through create_draft itself. Added to
// lib/agent.ts TOOLS. Nothing here sends.

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const accountProp = { account: { type: "string", description: "Which linked inbox (email address). Defaults to your primary inbox. See list_accounts." } };
const answerProps = {
  answer: { type: "object", description: "Second call: your answer, the JSON object the material's schema describes." },
  ticket: { type: "string", description: "Second call: the ticket from the material, unchanged." },
  model: { type: "string", description: "Second call: which model wrote the answer, e.g. \"Claude Sonnet 5.5 (Max plan)\"; shown on what it makes." },
};

// The run, metered like every other (never fails the tool).
async function recordRun(ctx: ToolContext, account: string, r: AgentRun): Promise<void> {
  try {
    await q(RECORD_SKILL_RUN_SQL, [randomBytes(8).toString("base64url"), ctx.owner, account, r.skill, r.model.slice(0, 120), r.version, r.resultId, r.items, r.outcome]);
  } catch (e) {
    log.warn("skill_outcomes", { error: e instanceof Error ? e.message : String(e) });
  }
}

const ticketFor = <T extends SkillTool>(tool: T, ctx: ToolContext, account: string, data: Ticket<T>["data"]) =>
  sealTicket({ tool, version: SKILL_OF[tool].version, account, token: ctx.tokenId, at: Date.now(), data } as Ticket);

// The answer half of every skill tool: the ticket, the skill's own check, then the store.
async function answer<T extends SkillTool>(tool: T, args: Args, ctx: ToolContext, account: string, parts: (t: Ticket<T>) => Promise<Omit<AnswerParts, "record" | "model">>) {
  const t = openTicket(args.ticket, { tool, token: ctx.tokenId, account });
  const model = str(args.model).slice(0, 60) || ctx.label || "Agent";
  try {
    return await answerSkill(tool, parseAnswer(args.answer), t, { model, ...(await parts(t)), record: (r) => recordRun(ctx, account, r) });
  } catch (e) {
    // A rejected answer goes back to the agent as an error it can read and fix.
    if (e instanceof SkillCheckError) throw new Error(`Not saved: ${e.message}`);
    throw e;
  }
}

export function skillTools(tool: (name: string) => Tool | undefined): Tool[] {
  return [
    {
      name: "sort_conversations",
      description:
        "{app}'s triage skill for you to run (the pass auto triage makes over new mail), with its own steps and schema. " +
        "First call with account: the new, unhandled Inbox conversations as the skill's material (instructions, the emails and " +
        "what {owner} did with earlier proposals, the JSON schema, the prompt version, a ticket). Decide per email exactly as the " +
        "instructions say, then call again with answer (the JSON object) and the ticket: {app} checks it (only these conversations, " +
        "one item each, unsubscribe only where offered) and puts it in {owner}'s Agent proposals as an Auto triage batch. Nothing " +
        "happens until they approve; nothing is ever sent. With only_due: true the first call returns nothing unless {owner} set " +
        "this inbox to be triaged by an agent and it is due, and takes the inbox so no other agent sorts it at the same time.",
      inputSchema: {
        type: "object",
        properties: {
          ...accountProp,
          only_due: { type: "boolean", description: "First call, for a scheduled run: return nothing unless this inbox is due for an agent's pass." },
          ...answerProps,
        },
      },
      run: async (args, ctx) => {
        const box = await mailboxFor(ctx.owner, str(args.account) || undefined);
        const account = (await box.me()).email;
        if (args.answer !== undefined)
          return answer("sort_conversations", args, ctx, account, async () => ({
            remind: await getSettings(ctx.owner),
            saveBatch: async (b) => {
              const label = str(args.model).slice(0, 60) || ctx.label;
              if (!b.items.length) {
                await markAgentRun(ctx.owner, account, label, 0, null, false);
                return { proposalId: null, extra: { note: "Nothing to propose; the inbox's last pass moved to now." } };
              }
              const p = await createProposal(ctx.owner, box, { tokenId: ctx.tokenId, label: ctx.label }, {
                title: `Inbox pass: ${b.items.length} ${b.items.length === 1 ? "suggestion" : "suggestions"}`,
                rationale: b.summary,
                items: b.items,
                source: "auto",
                model: label,
              });
              await markAgentRun(ctx.owner, account, label, b.items.length, p.id, false);
              const auto = await applyAllowed(ctx.owner, p, ctx.label, ctx.mayAct);
              return {
                proposalId: p.id,
                extra: { review_url: `${appUrl()}/?proposal=${p.id}`, done_now: auto.items.length || undefined, note: `It waits in ${ctx.names.owner}'s ${ctx.names.app} (Agent proposals); give them review_url.` },
              };
            },
          }));
        const s = (await triageSettings(ctx.owner)).find((x) => x.account === account);
        if (args.only_due === true) {
          if (!s || !agentDue(s, Date.now())) return { account, due: false, note: "Not due, or auto triage by an agent is off for this inbox: skip it." };
          if (!(await claimAgentRun(ctx.owner, account, s.lastRunAt))) return { account, due: false, note: "Another run just took this inbox: skip it." };
        }
        const candidates = await candidatesFor(ctx.owner, box, account, s?.lastRunAt ?? null);
        if (!candidates.length) return { account, due: true, emails: 0, note: "No new mail to sort: nothing to answer." };
        const persona = await personaFor(ctx.owner, account, box);
        const { notes, past } = await notesFor(ctx.owner, account, persona.name);
        const now = Date.now();
        const input: TriageInput = { account, candidates, notes, past, persona, now, remind: await getSettings(ctx.owner) };
        const ticket = ticketFor("sort_conversations", ctx, account, { candidates: candidates.map((c) => ({ id: c.id, unsubscribable: c.unsubscribable })), started: now });
        return { ...skillMaterial("sort_conversations", input, ticket, account), emails: candidates.length };
      },
    },
    {
      name: "build_voice_profile",
      description:
        "{app}'s voice skill for you to run: how {owner} writes to each kind of contact (clients, colleagues, vendors, friends, " +
        "family), which Draft for me then follows. First call with account: the material (their own sent replies, what they changed " +
        "in drafts before sending, the earlier profile), the instructions, the JSON schema, the prompt version and a ticket. Write " +
        "the profile exactly as the instructions say, then call again with answer and the ticket: {app} checks it (known kinds only, " +
        "contacts only from the mail read, examples with names and numbers taken out) and saves it as the next version. Changes no mail.",
      inputSchema: { type: "object", properties: { ...accountProp, ...answerProps } },
      run: async (args, ctx) => {
        const box = await mailboxFor(ctx.owner, str(args.account) || undefined);
        const account = (await box.me()).email.toLowerCase();
        if (args.answer !== undefined)
          return answer("build_voice_profile", args, ctx, account, async (t) => ({
            saveVoice: async (v) => {
              const saved = await storeVoice(ctx.owner, account, await getKinds(ctx.owner, account), v, {
                at: t.data.now,
                model: str(args.model).slice(0, 60) || ctx.label || "Agent",
                emailsRead: t.data.emailsRead,
                edits: t.data.edits,
              });
              return { version: saved.version, kinds: saved.kinds.length };
            },
          }));
        const input = await voiceInputFor(ctx.owner, account, box, await getKinds(ctx.owner, account), Date.now());
        if (!input.emailsRead) return { account, due: false, note: "No sent replies to learn from in this inbox yet: skip it." };
        const ticket = ticketFor("build_voice_profile", ctx, account, { contacts: input.contacts, emailsRead: input.emailsRead, edits: input.edits, now: input.now });
        return { ...skillMaterial("build_voice_profile", input, ticket, account), emails_read: input.emailsRead, edits: input.edits };
      },
    },
    {
      name: "draft_reply",
      description:
        "{app}'s draft skill for you to run: a reply in {owner}'s voice to one conversation, with the same steps Draft for me uses. " +
        "First call with thread_id (and notes: what the reply should say, if {owner} told you): the material (the conversation, " +
        "real emails {owner} sent, their voice file and profile), the instructions, the JSON schema, the prompt version and a ticket. " +
        "Write the reply exactly as the instructions say, then call again with thread_id, answer and the ticket: {app} runs its draft " +
        "checks (line breaks; prices, dates, links, names and promises the conversation doesn't support become placeholders) and puts " +
        "the reply in {owner}'s review queue (Agent drafts) as a Gmail draft, exactly like create_draft. It never sends. Returns " +
        "review_id, review_url and what the checks flagged (unsure).",
      inputSchema: {
        type: "object",
        properties: {
          ...accountProp,
          thread_id: { type: "string" },
          notes: { type: "string", description: "First call: what the reply should say, in {owner}'s words if they gave you any." },
          reply_all: { type: "boolean", description: "Reply to everyone on the last message." },
          ...answerProps,
        },
        required: ["thread_id"],
      },
      run: async (args, ctx) => {
        const box = await mailboxFor(ctx.owner, str(args.account) || undefined);
        const me = await box.me();
        const account = me.email;
        const create = tool("create_draft");
        if (!create) throw new Error("create_draft is missing");
        if (args.answer !== undefined)
          return answer("draft_reply", args, ctx, account, async (t) => ({
            settleDraft: async (d) => {
              const r = await settleDraft(ctx.owner, account, { draft: d, meta: { model: str(args.model) || ctx.label, examples: 0, usedVoice: false } }, t.data.sources);
              return { text: r.text, unsure: r.unsure };
            },
            // The same tool an agent calls itself: a Gmail draft in Agent drafts, never a send.
            createDraft: async (body) =>
              (await create.run({ account, reply_to_thread_id: t.data.threadId, reply_all: t.data.replyAll, body }, ctx)) as Record<string, unknown> & { review_id: string },
          }));
        const threadId = str(args.thread_id);
        if (!threadId) throw new Error("Give thread_id: the conversation to reply to");
        const replyAll = args.reply_all === true;
        const thread = await box.thread(threadId);
        const rf = replyFields(thread, me.email, replyAll);
        const p = await prepareDraft(ctx.owner, account, box, { mode: replyAll ? "replyAll" : "reply", threadId, to: rf.to || [], subject: rf.subject || thread.subject, notes: str(args.notes) });
        const ticket = ticketFor("draft_reply", ctx, account, { threadId, replyAll, sources: draftSources(p.input), name: p.ownerName });
        return { ...skillMaterial("draft_reply", p.input, ticket, account), thread_id: threadId, examples: p.examples, used_voice: p.usedVoice };
      },
    },
  ];
}
