// Maps subctl state to the claude-desktop-buddy wire protocol so the existing
// firmware (M5StickC Plus and any future ports) can speak to subctl without
// firmware changes. CoreS3 firmware reads the `subctl.*` extension for the
// rich dashboard; StickC firmware reads only the legacy top-level fields and
// ignores the extension.
//
// Reference: ../../claude-desktop-buddy/REFERENCE.md

import type { SubctlStatus, DashboardState, InboxItem } from "./subctl.ts";

export interface Heartbeat {
  // Legacy top-level fields — StickC firmware reads these.
  total: number;
  running: number;
  waiting: number;
  msg: string;
  entries: string[];
  tokens: number;
  tokens_today: number;
  prompt?: { id: string; tool: string; hint: string };

  // Rich extension — CoreS3 firmware reads, StickC ignores.
  subctl?: {
    dispatch: { verdict: "green" | "yellow" | "red"; ready: number; total: number };
    accounts: Array<{
      alias: string;     // short label for chips (e.g. "claude-jason")
      provider: string;  // "claude" | "openai-codex" | ...
      status: string;    // "ready" | "auth_error" | "expired" | ...
      color: string;     // "grey" | "green" | "yellow" | "red"
      hits: number;      // rl_hits_today
      sessions: number;  // active_sessions
    }>;
    convs: { count: number; top_project: string; top_age_s: number };
    cost_saved_month_usd: number;
    rl_today_total: number;
    active_profile: string;
    prompt_in_flight: boolean;
  };
}

// Sum of output tokens across all accounts this month. This is what feeds
// the buddy's level-up loop — the prior wire used `master.transcript_msgs`
// which was a message *count*, not actual usage, so level-up math never
// progressed under realistic use.
function totalOutputTokens(state: DashboardState | null): number {
  const months = (state?.cost?.this_month ?? []) as Array<{
    total_tokens?: { output?: number };
  }>;
  let total = 0;
  for (const a of months) total += a.total_tokens?.output ?? 0;
  return total;
}

function topConv(state: DashboardState | null): { count: number; top_project: string; top_age_s: number } {
  const list = state?.active_conversations ?? [];
  // Prefer the freshest by last_activity_seconds_ago; fall back to age.
  const sorted = [...list].sort((a, b) => {
    const la = a.last_activity_seconds_ago ?? a.age_seconds ?? Number.MAX_SAFE_INTEGER;
    const lb = b.last_activity_seconds_ago ?? b.age_seconds ?? Number.MAX_SAFE_INTEGER;
    return la - lb;
  });
  const top = sorted[0];
  return {
    count: state?.totals?.active_conversations_no_tmux ?? list.length,
    top_project: (top?.project ?? "").slice(0, 16),
    top_age_s: top?.last_activity_seconds_ago ?? top?.age_seconds ?? 0,
  };
}

export function buildHeartbeat(
  status: SubctlStatus | null,
  state: DashboardState | null,
  inbox: InboxItem[],
): Heartbeat {
  const open = inbox.filter((i) => !i.answered);
  const head = open[0];

  const accountsRaw = state?.accounts ?? [];
  const accounts = accountsRaw.map((a) => ({
    alias: a.alias ?? "",
    provider: a.provider ?? "",
    status: a.auth_status ?? "unknown",
    color: a.color_class ?? "grey",
    hits: a.rl_hits_today ?? 0,
    sessions: a.active_sessions ?? 0,
  }));
  const verdict = (state?.dispatch?.verdict ?? "green") as "green" | "yellow" | "red";
  const readyCount = accountsRaw.filter((a) => a.auth_status === "ready").length;

  const runningTotal = accounts.reduce((s, a) => s + a.sessions, 0);
  const convs = topConv(state);
  const total = status?.master.subscribers ?? accounts.length;
  const running = runningTotal || (status?.master.prompt_in_flight ? 1 : 0);
  const waiting = open.length;

  // One-line glance summary — appears in StickC HUD and as fallback msg.
  let msg = "subctl idle";
  if (head) {
    msg = `ask: ${head.question}`.slice(0, 23);
  } else if (!status) {
    msg = "subctl unreachable";
  } else if (convs.count > 0) {
    msg = `${convs.count} convs · ${verdict}`.slice(0, 23);
  } else if (status?.master.active_profile) {
    msg = `${status.master.active_profile} · ${verdict}`.slice(0, 23);
  }

  const hb: Heartbeat = {
    total,
    running,
    waiting,
    msg,
    entries: [],
    // Actual output tokens feed the buddy's level-up loop. The bridge
    // sends a cumulative number; the firmware tracks deltas + first-sight
    // latching (see stats.h `statsOnBridgeTokens`).
    tokens: totalOutputTokens(state),
    tokens_today: totalOutputTokens(state),
    subctl: {
      dispatch: { verdict, ready: readyCount, total: accounts.length },
      accounts,
      convs,
      cost_saved_month_usd: Math.round(state?.cost?.totals?.savings_month_usd ?? 0),
      rl_today_total: state?.rate_limits?.today_total ?? 0,
      active_profile: status?.master.active_profile ?? "",
      prompt_in_flight: status?.master.prompt_in_flight ?? false,
    },
  };

  if (head) {
    hb.prompt = {
      id: head.id,
      tool: head.kind,
      hint: head.question.slice(0, 44),
    };
  }

  return hb;
}
