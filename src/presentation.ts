import type { App } from "./app.js";
import { contextTokens } from "./compact.js";
import { MODE_LABEL, MODES, RISK_LABEL } from "./permission.js";
import { repeatLabel } from "./schedule.js";

export function snapshot(app: App, o: { traceBase?: string } = {}) {
  const v = app.session.view();
  return {
    model: app.brain.model.id,
    channel: app.channel,
    root: app.root,
    traceBase: o.traceBase ?? null,
    session: { id: app.session.id, messages: app.session.messageCount, compacted: !!v.compaction, context: contextTokens(v), contextLimit: app.settings.triggerTokens },
    sessions: app.sessionList(),
    mode: app.perms.mode,
    modes: MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })),
    riskLabels: RISK_LABEL,
    busy: app.busy,
    queued: app.inbox.size,
    approvals: app.pendingApprovals,
    history: app.history(),
    tasks: app.scheduler.list().map((t) => ({ ...t, repeat: repeatLabel(t.everyMinutes) })),
    memory: app.facts,
    tools: app.tools.map((t) => ({ name: t.name, source: t.source ?? "builtin", description: t.description })),
  };
}
