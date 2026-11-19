// Following a run's stream (`/api/jobs/:id/stream` from MCP, `/api/cli-runs/:id/stream` from the command line or a
// job's runner): one EventSource, the events gathered as they come, the log lines, the desk once, and the end.
// The Run view and the Jobs view both follow runs through this.
import type { TraceEvent } from "./types.ts";

export interface Done {
  status?: string;
  code?: number | null;
  reason?: string;
  error?: string;
  trace_events?: TraceEvent[];
  trace_path?: string;
  result?: unknown;
}

export interface FollowHooks {
  /** A line the runner printed (stderr or stdout). */
  log?(line: string): void;
  /** Events new since the last call, and every event so far. */
  events?(fresh: TraceEvent[], all: TraceEvent[]): void;
  desk?(url: string, people: { id?: string; name?: string; roles?: string[]; url?: string }[]): void;
  /** The run ended: every event (the kept trace when there is one), and what the stream said. */
  done(all: TraceEvent[], done: Done): void;
  /** The stream broke, or said why it could not go on. */
  error?(message: string): void;
}

/** Follow one stream until it says done. The returned function closes it early. */
export function follow(url: string, hooks: FollowHooks): () => void {
  const src = new EventSource(url);
  let events: TraceEvent[] = [];
  let finished = false;
  const add = (all: TraceEvent[]) => {
    const fresh = all.slice(events.length);
    events = all;
    if (fresh.length) hooks.events?.(fresh, events);
  };
  // MCP: the engine reports a running job's list whole, at most once a second.
  src.addEventListener("state", (m) => add(((JSON.parse((m as MessageEvent).data) as { events_so_far?: TraceEvent[] }).events_so_far ?? [])));
  src.addEventListener("log", (m) => hooks.log?.((JSON.parse((m as MessageEvent).data) as { line: string }).line));
  src.addEventListener("events", (m) => add(events.concat((JSON.parse((m as MessageEvent).data) as { events: TraceEvent[] }).events)));
  src.addEventListener("desk", (m) => {
    const { url: desk, people } = JSON.parse((m as MessageEvent).data) as { url: string; people: unknown[] };
    hooks.desk?.(desk, (people ?? []) as never);
  });
  src.addEventListener("done", (m) => {
    const done = JSON.parse((m as MessageEvent).data) as Done;
    // A run may end between two reports: the trace carries the events the stream has not sent.
    const all = done.trace_events ?? events;
    add(all);
    finished = true;
    src.close();
    hooks.done(all, done);
  });
  src.addEventListener("error", (m) => {
    const data = (m as MessageEvent).data;
    if (!data) return;
    finished = true;
    src.close();
    hooks.error?.((JSON.parse(data) as { message: string }).message);
  });
  src.onerror = () => {
    // A closed stream after a finished run is normal; a broken one says so.
    if (!finished && src.readyState === EventSource.CLOSED) hooks.error?.("the stream closed");
  };
  return () => {
    finished = true;
    src.close();
  };
}
