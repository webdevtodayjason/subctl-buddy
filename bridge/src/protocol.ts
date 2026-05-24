// Maps subctl state to the claude-desktop-buddy wire protocol so the existing
// firmware (M5StickC Plus and any future ports) can speak to subctl without
// firmware changes.
//
// Reference: ../../claude-desktop-buddy/REFERENCE.md

import type { SubctlStatus, DashboardState, InboxItem } from "./subctl.ts";

export interface Heartbeat {
  total: number;
  running: number;
  waiting: number;
  msg: string;
  entries: string[];
  tokens: number;
  tokens_today: number;
  prompt?: { id: string; tool: string; hint: string };
  // Extension fields — newer firmware reads, older firmware ignores.
  subctl?: {
    accounts: Array<{ name: string; running: number; rate_tier: string }>;
    rate_tier_worst: "ok" | "warn" | "throttled" | "blocked";
    prompt_in_flight: boolean;
    active_profile: string;
  };
}

const RATE_RANK: Record<string, number> = { ok: 0, warn: 1, throttled: 2, blocked: 3 };

function worstRateTier(accts: DashboardState["accounts"]): "ok" | "warn" | "throttled" | "blocked" {
  let worst: "ok" | "warn" | "throttled" | "blocked" = "ok";
  for (const a of accts ?? []) {
    const t = (a.rate_tier ?? "ok") as keyof typeof RATE_RANK;
    if (RATE_RANK[t] > RATE_RANK[worst]) worst = t;
  }
  return worst;
}

export function buildHeartbeat(
  status: SubctlStatus | null,
  state: DashboardState | null,
  inbox: InboxItem[],
): Heartbeat {
  const open = inbox.filter((i) => !i.answered);
  const head = open[0];

  // Account roll-up — fall back to status.master.subscribers if dashboard
  // accounts aren't populated yet.
  const accounts = (state?.accounts ?? []).map((a) => ({
    name: a.name,
    running: a.running ?? 0,
    rate_tier: a.rate_tier ?? "ok",
  }));
  const runningTotal = accounts.reduce((s, a) => s + a.running, 0);
  const total = status?.master.subscribers ?? accounts.length;
  const running = runningTotal || (status?.master.prompt_in_flight ? 1 : 0);
  const waiting = open.length;

  // One-line summary — tries to be useful at a glance.
  let msg = "subctl idle";
  if (head) {
    msg = `ask: ${head.question}`.slice(0, 23);
  } else if (status?.master.active_profile) {
    msg = `${status.master.active_profile}${running > 0 ? ` · ${running} run` : ""}`;
  } else if (!status) {
    msg = "subctl unreachable";
  }

  const hb: Heartbeat = {
    total,
    running,
    waiting,
    msg,
    entries: [], // TODO: derive from /api/events SSE in Phase 2
    tokens: status?.master.transcript_msgs ?? 0,
    tokens_today: status?.master.transcript_msgs ?? 0,
    subctl: {
      accounts,
      rate_tier_worst: worstRateTier(state?.accounts),
      prompt_in_flight: status?.master.prompt_in_flight ?? false,
      active_profile: status?.master.active_profile ?? "",
    },
  };

  if (head) {
    hb.prompt = {
      id: head.id,
      tool: head.kind,
      // Hint field on firmware caps ~44 chars; pre-truncate for legibility.
      hint: head.question.slice(0, 44),
    };
  }

  return hb;
}
