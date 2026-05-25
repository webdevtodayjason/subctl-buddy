// Thin wrapper around subctl's read + reply surfaces.
//
// Reads:
//   - `subctl status --json`           cheap, every 1s
//   - GET /api/state                    big, every 5s — verified against v3.2.0
//
// Reply (not yet functional — blocked on subctl-side surface, see
// docs/handoff-subctl-surface.md):
//   - `subctl notify reply --id X --answer yes|no`
//
// /api/notifications/inbox returned 404 in v3.2.0 (referenced in earlier
// integration doc but never landed). Pending-asks surface deferred until
// the subctl-side change ships; the bridge stops polling it.

const DASHBOARD = "http://127.0.0.1:8787";

// `subctl status --json` — stable across v2.x → v3.x.
export interface SubctlStatus {
  ok: boolean;
  cli_version: string;
  master: {
    ok: boolean;
    version: string;
    uptime_s: number;
    transcript_msgs: number;
    subscribers: number;
    prompt_in_flight: boolean;
    teams_tracked: number;
    telegram_listener?: {
      running: boolean;
      queue_size: number;
      bot_username: string;
    };
    active_profile: string;
  };
  dashboard?: { version: string };
}

// /api/state — shape verified against subctl v3.2.0. Optional everywhere
// because the dashboard server's response can lag the master daemon on
// boot (accounts populated before cost rollup is ready, etc).
export interface DashboardAccount {
  alias: string;
  provider?: string;
  email?: string;
  auth_status?: "ready" | "auth_error" | "expired" | string;
  active_sessions?: number;
  rl_hits_today?: number;
  last_activity_seconds_ago?: number | null;
  color_class?: "grey" | "green" | "yellow" | "red" | string;
  dispatch?: { verdict?: "green" | "yellow" | "red"; reasons?: string[] };
  [k: string]: unknown;
}

export interface ActiveConv {
  sid: string;
  account?: string;
  project?: string;
  cwd?: string;
  age_seconds?: number;
  last_activity_seconds_ago?: number;
  size_kb?: number;
  [k: string]: unknown;
}

export interface DashboardState {
  version?: string;
  accounts?: DashboardAccount[];
  active_conversations?: ActiveConv[];
  dispatch?: { verdict?: "green" | "yellow" | "red"; reasons?: string[] };
  rate_limits?: { today_total?: number; recent_429_count?: number };
  cost?: {
    totals?: { savings_month_usd?: number; api_cost_month_usd?: number; subscription_total_usd?: number };
    this_month?: Array<{
      alias?: string;
      total_tokens?: { input?: number; output?: number; cache_read?: number; cache_write?: number };
      total_cost_usd?: number;
    }>;
  };
  totals?: {
    ready_accounts?: number;
    tmux_sessions?: number;
    rl_today?: number;
    active_conversations_no_tmux?: number;
  };
  [k: string]: unknown;
}

// Pending-ask shape — kept for the future, currently always empty.
export interface InboxItem {
  id: string;
  kind: "ask-yesno" | "ask-choice" | "ask-text";
  question: string;
  created_at?: string;
  answered?: boolean;
  answer?: string;
  [k: string]: unknown;
}

export async function getStatus(): Promise<SubctlStatus | null> {
  // Shell out — keeps Phase 1 self-contained, no MCP client needed.
  const proc = Bun.spawn(["subctl", "status", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) return null;
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

export async function getState(): Promise<DashboardState | null> {
  try {
    const r = await fetch(`${DASHBOARD}/api/state`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return null;
    return (await r.json()) as DashboardState;
  } catch {
    return null;
  }
}

export async function getInbox(): Promise<InboxItem[]> {
  try {
    const r = await fetch(`${DASHBOARD}/api/notifications/inbox`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return [];
    const body = (await r.json()) as unknown;
    // Shape may be {items: [...]} or [...]; accept both.
    if (Array.isArray(body)) return body as InboxItem[];
    if (body && typeof body === "object" && "items" in body) {
      return (body as { items: InboxItem[] }).items ?? [];
    }
    return [];
  } catch {
    return [];
  }
}

// TODO: confirm exact CLI verb. Doc shows `subctl notify ask-yesno` to *send*
// and `subctl notify inbox` to *read* — the reply-submit verb wasn't pinned
// down. Three plausible forms; try in order on first real test:
//   1. `subctl notify reply --id X --answer yes`
//   2. `subctl notify answer --id X --value yes`
//   3. POST {answer:"yes"} to /api/notifications/inbox?id=X
export async function replyAsk(id: string, answer: "yes" | "no"): Promise<boolean> {
  const proc = Bun.spawn(["subctl", "notify", "reply", "--id", id, "--answer", answer], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode === 0) return true;

  // Fallback to HTTP if CLI verb name is different.
  try {
    const r = await fetch(`${DASHBOARD}/api/notifications/inbox?id=${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer }),
      signal: AbortSignal.timeout(3000),
    });
    return r.ok;
  } catch {
    return false;
  }
}
