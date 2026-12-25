// The studio's bridge against the real engine: files, the engine's judgement,
// an MCP run, and a command-line run whose desk a person answers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createStudio } from "../bridge/studio-api.ts";
import { chatNetwork } from "../src/chat.ts";

const engineRoot = path.resolve(process.env.AGENT_NEURON_ROOT ?? path.join(import.meta.dirname, "../../agent-neuron"));
const engine = process.env.NEURON_ENGINE ?? path.join(engineRoot, "rust-engine/target/debug/neuron-engine");
const ready = existsSync(engine);

const tmp = mkdtempSync(path.join(tmpdir(), "studio-bridge-"));
const roots = [
  { id: "tmp", label: "tmp", dir: tmp },
  { id: "engine", label: "agent-neuron", dir: engineRoot },
];

let server: Server;
let base = "";
let studio: ReturnType<typeof createStudio>;

const echo = {
  version: 0,
  name: "echo",
  neurons: [
    { id: "in", source: true },
    { id: "echo", run: ["sh", "echo.sh"] },
  ],
  links: [{ from: "in", to: "echo" }],
};
const deskNet = {
  version: 0,
  name: "desk",
  neurons: [
    { id: "in", source: true },
    { id: "ask", human: true, timeout: 15000 },
  ],
  links: [{ from: "in", to: "ask" }],
};
const oneInput = [{ at: 0, source: "in", payload: { type: "json", data: { hello: "there" } } }];

beforeAll(async () => {
  if (!ready) return;
  mkdirSync(path.join(tmp, "jobs/echo"), { recursive: true });
  mkdirSync(path.join(tmp, "jobs/desk"), { recursive: true });
  // For the tree's default filter: one directory with nothing a network needs,
  // one that holds a network only two levels down.
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes/readme.md"), "# notes\n");
  mkdirSync(path.join(tmp, "deep/a/b"), { recursive: true });
  writeFileSync(path.join(tmp, "deep/a/b/deep.network.json"), JSON.stringify(echo, null, 2) + "\n");
  writeFileSync(path.join(tmp, "jobs/echo/echo.sh"), "cat\n");
  writeFileSync(path.join(tmp, "jobs/echo/echo.network.json"), JSON.stringify(echo, null, 2) + "\n");
  writeFileSync(path.join(tmp, "jobs/desk/desk.network.json"), JSON.stringify(deskNet, null, 2) + "\n");
  studio = createStudio({ engineRoot, engine, roots });
  server = createServer((req, res) => studio.middleware(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  if (!ready) return;
  await studio.close();
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

const get = (p: string) => fetch(`${base}${p}`);
const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const put = (body: unknown) => fetch(`${base}/api/file`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Read an SSE stream to its end, handing each record to `onEvent` as it lands. */
async function sse(url: string, onEvent?: (r: { event: string; data: any }) => void): Promise<{ event: string; data: any }[]> {
  const res = await fetch(url);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const out: { event: string; data: any }[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const blocks = buf.split("\n\n");
    buf = blocks.pop() ?? "";
    for (const block of blocks) {
      if (!block.trim()) continue;
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "null");
      out.push({ event, data });
      onEvent?.({ event, data });
    }
  }
  return out;
}

describe.skipIf(!ready)("the workspace", () => {
  it("names its roots and the engine it talks to", async () => {
    const r = await (await get("/api/workspace")).json();
    expect(r.roots.map((x: { id: string }) => x.id)).toEqual(["tmp", "engine"]);
    expect(r.roots[0].exists).toBe(true);
    expect(r.engine.commit).toMatch(/^[0-9a-f]{40}|unknown/);
  });

  it("serves both schemas, the network's from the engine itself", async () => {
    const r = await (await get("/api/schema")).json();
    expect(r.network.title).toContain("network file");
    expect(r.neuron.title).toContain("neuron file");
    expect(r.from.network).toContain("spec://");
  });

  it("lists a directory, directories first", async () => {
    const r = await (await get("/api/tree?path=tmp:jobs")).json();
    expect(r.entries.map((e: { name: string }) => e.name)).toEqual(["desk", "echo"]);
    expect(r.entries[0].kind).toBe("dir");
    const job = await (await get("/api/tree?path=tmp:jobs/echo")).json();
    expect(job.entries.map((e: { name: string; kind: string }) => `${e.kind}:${e.name}`)).toEqual([
      "network:echo.network.json",
      "file:echo.sh",
    ]);
  });

  it("says whether a directory holds a network file anywhere below it", async () => {
    const r = await (await get("/api/tree?path=tmp:")).json();
    const flag = Object.fromEntries(r.entries.map((e: { name: string; networks?: boolean }) => [e.name, e.networks]));
    expect(flag.jobs).toBe(true);
    expect(flag.deep).toBe(true); // two levels down: a/b/deep.network.json
    expect(flag.notes).toBe(false); // only a .md
  });

  it("refuses a path outside every root", async () => {
    expect((await get("/api/file?path=tmp:../../etc/hosts")).status).toBe(400);
    expect((await get("/api/file?path=engine:.env")).status).toBe(400);
  });
});

describe.skipIf(!ready)("a file", () => {
  it("reads with its mtime, writes back, and refuses a stale write", async () => {
    const ref = "tmp:jobs/echo/echo.network.json";
    const file = path.join(tmp, "jobs/echo/echo.network.json");
    const first = await (await get(`/api/file?path=${encodeURIComponent(ref)}`)).json();
    expect(first.text).toContain('"name": "echo"');
    const written = await (await put({ path: ref, text: first.text.replace('"name": "echo"', '"name": "echo2"'), base_mtime: first.mtime })).json();
    expect(written.mtime).toBeGreaterThanOrEqual(first.mtime);
    expect(readFileSync(file, "utf8")).toContain("echo2");
    const stale = await put({ path: ref, text: "{}", base_mtime: first.mtime - 5000 });
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body.error).toContain("changed on disk");
    expect(body.current.text).toContain("echo2");
    // Put the name back for the runs below.
    await put({ path: ref, text: first.text, base_mtime: statSync(file).mtimeMs });
    expect(readFileSync(file, "utf8")).toContain('"name": "echo"');
  });

  it("starts a new network and refuses to overwrite it", async () => {
    const made = await (await post("/api/file/new", { path: "tmp:jobs/fresh/fresh.network.json", kind: "network" })).json();
    expect(made.text).toContain('"source": true');
    const again = await post("/api/file/new", { path: "tmp:jobs/fresh/fresh.network.json", kind: "network" });
    expect(again.status).toBe(409);
  });
});

describe.skipIf(!ready)("the engine's judgement", () => {
  it("checks a saved file", async () => {
    const r = await (await post("/api/check", { path: "tmp:jobs/echo/echo.network.json" })).json();
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("checks unsaved text, and leaves no scratch behind", async () => {
    const doc = structuredClone(echo) as any;
    doc.neurons[1].threshold = 2;
    const r = await (await post("/api/check", { path: "tmp:jobs/echo/echo.network.json", text: JSON.stringify(doc, null, 2) })).json();
    expect(r.ok).toBe(true);
    expect(readdirSync(path.join(tmp, "jobs/echo")).filter((f) => f.startsWith(".studio-check"))).toEqual([]);
  });

  it("names an unknown field as the error it is, against the file's own name", async () => {
    const doc = structuredClone(echo) as any;
    doc.neurons[1].threshhold = 2;
    const r = await (await post("/api/check", { path: "tmp:jobs/echo/echo.network.json", text: JSON.stringify(doc, null, 2) })).json();
    expect(r.ok).toBe(false);
    expect(r.errors[0].file).toBe("echo.network.json");
    expect(r.errors[0].message.toLowerCase()).toContain("threshhold");
    expect(r.errors[0].line).toBeGreaterThan(0);
  });

  it("judges a neuron file through the network that would name it", async () => {
    mkdirSync(path.join(tmp, "jobs/echo/neurons/write"), { recursive: true });
    writeFileSync(path.join(tmp, "jobs/echo/neurons/write/write.sh"), "cat\n");
    writeFileSync(
      path.join(tmp, "jobs/echo/neurons/write/write.neuron.json"),
      JSON.stringify({ version: 0, description: "an echo, in a file of its own", run: ["sh", "write.sh"], timeout: 5000 }, null, 2) + "\n",
    );
    const ok = await (await post("/api/check", { path: "tmp:jobs/echo/neurons/write/write.neuron.json" })).json();
    expect(ok.ok).toBe(true);

    const broken = await (
      await post("/api/check", {
        path: "tmp:jobs/echo/neurons/write/write.neuron.json",
        text: JSON.stringify({ version: 0, run: ["sh", "write.sh"], threshold: 2 }, null, 2),
      })
    ).json();
    expect(broken.ok).toBe(false);
    expect(broken.errors[0].file).toBe("write.neuron.json");
    expect(broken.errors.map((e: { message: string }) => e.message).join(" ")).toContain("threshold");
    expect(readdirSync(path.join(tmp, "jobs/echo/neurons/write")).filter((f) => f.startsWith(".studio-check"))).toEqual([]);
  });

  it("describes a saved network and an unsaved one", async () => {
    const saved = await (await post("/api/describe", { path: "tmp:jobs/echo/echo.network.json" })).json();
    expect(saved.isError).toBe(false);
    expect(saved.body.network.neurons.map((n: { id: string; kind: string }) => `${n.id}:${n.kind}`)).toEqual(["in:source", "echo:run"]);
    const doc = structuredClone(echo) as any;
    doc.neurons.push({ id: "second", human: true });
    const unsaved = await (await post("/api/describe", { path: "tmp:jobs/echo/echo.network.json", text: JSON.stringify(doc, null, 2) })).json();
    expect(unsaved.isError).toBe(false);
    expect(unsaved.body.network.neurons.map((n: { id: string }) => n.id)).toContain("second");
  });
});

describe.skipIf(!ready)("a run the engine makes for us", () => {
  it("runs a network and streams it to the end, with the trace's events", async () => {
    const start = await (await post("/api/run", { path: "tmp:jobs/echo/echo.network.json", inputs: oneInput })).json();
    expect(start.isError).toBe(false);
    const job = start.body.job_id as string;
    const records = await sse(`${base}/api/jobs/${job}/stream`);
    const done = records.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.status).toBe("done");
    const events = done.data.trace_events as { type: string; t: number }[];
    expect(events.some((e) => e.type === "signal")).toBe(true);
    expect(events.some((e) => e.type === "answer")).toBe(true);
    expect(events.at(-1)!.type).toBe("finished");
  }, 40000);

  it("cannot run a network with a human neuron: the run ends refused, and says why", async () => {
    const start = await (await post("/api/run", { path: "tmp:jobs/desk/desk.network.json", inputs: oneInput })).json();
    expect(start.isError).toBe(false);
    const records = await sse(`${base}/api/jobs/${start.body.job_id}/stream`);
    const done = records.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.status).not.toBe("done");
    expect(JSON.stringify(done.data)).toContain("human");
  }, 30000);

  it("refuses inputs that are not JSON, naming the line", async () => {
    const r = await post("/api/run", { path: "tmp:jobs/echo/echo.network.json", inputs: "{}\nnot json\n" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain("line 2");
  });
});

describe.skipIf(!ready)("a run on the command line, with a person at the desk", () => {
  it("starts the run, shows the desk, takes the person's answer, and keeps the trace", async () => {
    const start = await (await post("/api/cli-run", { path: "tmp:jobs/desk/desk.network.json", inputs: oneInput })).json();
    expect(start.run_id).toBeTruthy();
    // One stream, as the page has it: it stays open while the person answers.
    let sawDesk: (r: { event: string; data: any }) => void = () => {};
    const deskSeen = new Promise<{ event: string; data: any }>((resolve) => (sawDesk = resolve));
    const streamed = sse(`${base}/api/cli-runs/${start.run_id}/stream`, (r) => {
      if (r.event === "desk") sawDesk(r);
    });
    const desk = (await Promise.race([deskSeen, new Promise((_, no) => setTimeout(() => no(new Error("no desk")), 20000))])) as {
      data: { url: string };
    };
    const url = new URL(desk.data.url);
    const token = url.searchParams.get("token")!;
    expect(token).toMatch(/^[0-9a-f]{32}$/);

    // The person's page, over HTTP: /state, then the answer.
    const state = await (await fetch(`${url.origin}/state`, { headers: { "x-desk-token": token } })).json();
    const item = state.items.find((i: { status: string }) => i.status === "waiting");
    expect(item).toBeTruthy();
    const answered = await fetch(`${url.origin}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-desk-token": token, origin: url.origin },
      body: JSON.stringify({ item: item.id, kind: "edit", text: "ship it" }),
    });
    expect(answered.status).toBe(200);

    const all = await streamed;
    const done = all.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.code).toBe(0);
    const events = (done.data.trace_events ?? []) as { type: string; from?: string; payload?: { data?: unknown; text?: string } }[];
    const answer = events.find((e) => e.type === "answer" && e.from === "ask");
    expect(answer).toBeTruthy();
    // The person's text is the call's reply, and the network sees it verbatim (SPEC 3.4).
    expect(JSON.stringify(answer!.payload)).toContain("ship it");

    const trace = await (await get(`/api/cli-runs/${start.run_id}/trace`)).json();
    expect(trace.isError).toBe(false);
    expect(trace.body.events.length).toBeGreaterThan(2);
  }, 60000);
});

describe.skipIf(!ready)("a chat", () => {
  // `head` answers with its input; the words "long" make it answer past the stream's cut; `tail` leaves a mark if it runs.
  const net = {
    version: 0,
    neurons: [
      { id: "in", source: true },
      { id: "head", run: ["node", "head.mjs"] },
      { id: "tail", run: ["sh", "tail.sh"], effect: true },
    ],
    links: [{ from: "in", to: "head" }, { from: "head", to: "tail" }],
  };
  const dir = path.join(tmp, "chat");
  const mark = path.join(dir, "tail-ran");
  const ref = "tmp:chat/chat.network.json";
  beforeAll(() => {
    mkdirSync(path.join(dir, "parts"), { recursive: true });
    writeFileSync(path.join(dir, "head.mjs"), `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(JSON.stringify(p==="long"?"x".repeat(5000)+"end":"heard "+p))})`);
    writeFileSync(path.join(dir, "tail.sh"), "touch tail-ran; echo '\"tail spoke\"'\n");
    writeFileSync(path.join(dir, "parts/spare.neuron.json"), JSON.stringify({ version: 0, run: ["true"] }));
  });

  async function talk(flow: boolean, words: string[], until: (events: any[]) => boolean) {
    const made = chatNetwork(net, "head", flow)!;
    const { run_id } = await (await post("/api/chat", { path: ref, text: JSON.stringify(made.doc) })).json();
    for (const payload of words) expect((await post(`/api/chat/${run_id}/send`, { source: made.sources.head, payload })).status).toBe(200);
    const events: any[] = [];
    let stopped = false;
    let full: Promise<any> | undefined;
    await sse(`${base}/api/cli-runs/${run_id}/stream`, (r) => {
      if (r.event !== "events") return;
      events.push(...r.data.events);
      if (stopped || !until(events)) return;
      stopped = true;
      const cut = events.find((e) => e.type === "answer" && e.payload.truncated);
      full = (cut ? post(`/api/chat/${run_id}/full`, { kind: "text", preview: cut.payload.text }).then((x) => x.json()) : Promise.resolve()).then(async (body) => {
        await post(`/api/cli-runs/${run_id}/kill`, {});
        return body;
      });
    });
    return { run_id, events, full: await full };
  }
  const finished = (n: number) => (events: any[]) => events.filter((e) => e.type === "finished").length >= n;

  it("alone: answers each message, gives a long one whole, and runs nothing after it", async () => {
    const r = await talk(false, ["hi", "long"], finished(2));
    const answers = r.events.filter((e) => e.type === "answer");
    expect(answers.map((e) => e.from)).toEqual(["head", "head"]);
    expect(answers.map((e) => e.payload.text)).toContain("heard hi");
    expect(r.full.payload).toBe("x".repeat(5000) + "end");
    expect(existsSync(mark)).toBe(false);
    expect((await post(`/api/chat/${r.run_id}/send`, { source: "you", payload: 1 })).status).toBe(410);
    expect(readdirSync(dir).filter((n) => n.startsWith(".studio"))).toEqual([]);
  });

  it("flow: the answer travels on", async () => {
    const r = await talk(true, ["hi"], finished(1));
    expect(r.events.filter((e) => e.type === "answer").map((e) => e.payload.text)).toEqual(["heard hi", "tail spoke"]);
    expect(existsSync(mark)).toBe(true);
  });

  it("refuses another site's page, and answers its own", async () => {
    const from = (origin: string) => fetch(`${base}/api/check`, { method: "POST", headers: { origin }, body: JSON.stringify({ path: "tmp:jobs/echo/echo.network.json" }) });
    expect((await from("https://example.com")).status).toBe(403);
    expect((await from("null")).status).toBe(403);
    expect((await from(base)).status).toBe(200);
  });

  it("lists the neuron files a network could name, by the path it would write", async () => {
    const { pieces } = await (await get(`/api/pieces?path=${ref}`)).json();
    expect(pieces).toContainEqual({ name: "spare", rel: "parts/spare.neuron.json" });
  });
});
