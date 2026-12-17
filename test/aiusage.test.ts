import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatTimeSaved, impactFacts, impactStats, meterTone, monthBounds, summarizeImpact } from "../lib/aiusage.ts";

describe("aiusage", () => {
  it("computes UTC month bounds and readable label", () => {
    const b = monthBounds(new Date("2026-11-18T14:30:00Z"));
    assert.equal(b.from, "2026-11-01T00:00:00.000Z");
    assert.equal(b.to, "2026-12-01T00:00:00.000Z");
    assert.equal(b.label, "November 2026");
  });

  it("keeps reviews, suggestions, generated drafts, saved drafts and sent drafts distinct", () => {
    const impact = summarizeImpact([
      { skill: "triage", runs: 5, items: 120, approved: 95, edited: 4, dismissed: 10, calls: 8, cost_usd: 0.42 },
      { skill: "draft", runs: 14, items: 0, approved: 0, edited: 0, dismissed: 0, calls: 15, cost_usd: 0.28 },
      { skill: "profile", runs: 1, items: 0, approved: 0, edited: 0, dismissed: 0, calls: 1, cost_usd: 0.05 },
    ], impactFacts({ emails_reviewed: 180, suggestions_made: 120, drafts_generated: 14, drafts_saved: 9, drafts_sent: 4 }));
    assert.equal(impact.emailsReviewed, 180);
    assert.equal(impact.suggestionsMade, 120);
    assert.equal(impact.draftsGenerated, 14);
    assert.equal(impact.draftsSaved, 9);
    assert.equal(impact.draftsSent, 4);
    assert.equal(impact.emailsSorted, 120);
    assert.equal(impact.repliesDrafted, 14);
    assert.equal(impact.actionsApproved, 95);
    assert.equal(impact.totalCalls, 24);
    assert.equal(Math.round(impact.costUsd * 100), 75);
    // 120 * 0.42 + 14 * 3 = 50.4 + 42 = 92.4 -> 92 min
    assert.equal(impact.minutesSaved, 92);
    const stats = impactStats(impact);
    assert.equal(stats.length, 6);
    assert.deepEqual(stats.map((s) => s.value), ["180", "120", "14", "9", "4", "~1.5 hrs"]);
    assert.match(stats[3].note || "", /Earlier composer saves/);
  });

  it("falls back to successful outcome records where the newer facts are unavailable", () => {
    const impact = summarizeImpact([
      { skill: "sort", runs: 2, items: 20, approved: 0, calls: 2, cost_usd: 0 },
      { skill: "draft", runs: 3, items: 0, approved: 0, calls: 3, cost_usd: 0 },
    ]);
    assert.equal(impact.suggestionsMade, 20);
    assert.equal(impact.draftsGenerated, 3);
    assert.equal(impact.emailsReviewed, 0);
    assert.equal(impact.draftsSaved, 0);
    assert.equal(impact.draftsSent, 0);
  });

  it("normalizes a database aggregate without inventing receipt history", () => {
    assert.deepEqual(impactFacts({ emails_reviewed: "6", suggestions_made: 4.9, drafts_generated: null, drafts_saved: -1, drafts_sent: "2", receipts_since: "2026-12-15T00:00:00Z" }), {
      emailsReviewed: 6,
      suggestionsMade: 4,
      draftsGenerated: 0,
      draftsSaved: 0,
      draftsSent: 2,
    });
  });

  it("formats zero and small durations cleanly", () => {
    assert.equal(formatTimeSaved(0), "0 min");
    assert.equal(formatTimeSaved(22), "22 min");
    assert.equal(formatTimeSaved(60), "~1 hr");
    assert.equal(formatTimeSaved(90), "~1.5 hrs");
    assert.equal(formatTimeSaved(720), "~12 hrs");
  });

  it("picks usage meter tones at 75% and 95% thresholds", () => {
    assert.equal(meterTone(0), "ok");
    assert.equal(meterTone(74), "ok");
    assert.equal(meterTone(75), "warn");
    assert.equal(meterTone(94), "warn");
    assert.equal(meterTone(95), "full");
    assert.equal(meterTone(120), "full");
  });
});
