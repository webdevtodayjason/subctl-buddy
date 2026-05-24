// Thin wrapper around subctl's read + reply surfaces.
//
// Reads:
//   - `subctl status --json`           cheap, every 1s
//   - GET /api/state                    big, every 5s
//   - GET /api/notifications/inbox      ask backlog, every 2s
//
// Reply:
//   - `subctl notify reply --id X --answer yes|no`   TODO: verify verb name
//
// The dashboard SSE feed at /api/events would replace the polls in Phase 2;
// for Phase 1 we stay polling so we can ship without an SSE client.

const DASHBOARD = "http://127.0.0.1:8787";

// Stable wire shape per integration doc — master.* keys preserved from v2.x.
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

// /api/state — shape inferred; refine on first real call.
export interface DashboardState {
  accounts?: Array<{
    name: string;
    running?: number;
    rate_tier?: "ok" | "warn" | "throttled" | "blocked";
    [k: string]: unknown;
  }>;
  teams?: Array<{ name: string; running: number; [k: string]: unknown }>;
  [k: string]: unknown;
}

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
