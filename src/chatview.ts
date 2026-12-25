// The chat window: pick a neuron, say something, read what comes back.
//
// A chat is a live run the bridge keeps open (POST /api/chat), so a `serve`
// neuron remembers the conversation. Alone, only the neuron runs; with "send
// the answer on" the whole network does. The run starts at the first message,
// and starts again when the network it was made from has changed.
import { api } from "./api.ts";
import { chatNetwork, copyOf, effectsIn, payloadOf, reach, said, Transcript, type ChatNetwork, type Line } from "./chat.ts";
import { follow } from "./follow.ts";
import { neuronsOf, type Doc } from "./ops.ts";

export interface ChatHooks {
  doc(): Doc | null;
  path(): string | null;
  selected(): string | null;
  select(id: string): void;
  flash(id: string, how: "in" | "out" | "bad"): void;
  desk(url: string, people: { id?: string; name?: string; url?: string }[]): void;
}

interface Session {
  key: string;
  net: ChatNetwork;
  effects: string[];
  run: string | null;
  over: boolean;
  transcript: Transcript;
  log: string[];
  /** The effects somebody has said yes to in this chat, by name. */
  agreed: Set<string>;
  close?: () => void;
}

export class ChatView {
  private who = document.createElement("select");
  private flow = document.createElement("input");
  private asJson = document.createElement("input");
  private about = document.createElement("p");
  private list = document.createElement("ol");
  private ask = document.createElement("div");
  private box = document.createElement("textarea");
  private sendBtn = document.createElement("button");
  private endBtn = document.createElement("button");
  /** A run per neuron talked to alone, so each keeps its own conversation, and one for the whole network. */
  private sessions = new Map<string, Session>();
  private travels = false;
  private said: Line[] = [];
  private from: string | null = null;
  private busy = false;

  constructor(root: HTMLElement, private hooks: ChatHooks) {
    this.who.setAttribute("aria-label", "Who to talk to");
    this.who.onchange = () => this.hooks.select(this.who.value);
    this.endBtn.type = "button";
    this.endBtn.textContent = "End chat";
    this.endBtn.title = "stop the programs this chat started";
    this.endBtn.onclick = () => this.end(this.slot(), "You ended the chat.");
    const top = row("chat-top", "To", this.who, this.endBtn);
    this.flow.type = this.asJson.type = "checkbox";
    this.flow.onchange = () => {
      this.travels = this.flow.checked;
      this.sync();
    };
    this.asJson.onchange = () => this.sync();
    const flow = row("switch", this.flow, "Send the answer on through the network");
    this.about.className = "muted small chat-about";
    this.list.className = "chat-lines";
    this.list.setAttribute("role", "log");
    this.list.setAttribute("aria-live", "polite");
    this.ask.className = "chat-ask";
    this.ask.hidden = true;
    this.box.rows = 2;
    this.box.onkeydown = (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      void this.send();
    };
    this.sendBtn.type = "button";
    this.sendBtn.className = "primary";
    this.sendBtn.textContent = "Send";
    this.sendBtn.onclick = () => void this.send();
    const json = row("switch small", this.asJson, "as JSON");
    const foot = document.createElement("div");
    foot.className = "chat-foot";
    foot.append(this.box, row("chat-send", json, this.sendBtn));
    root.append(top, flow, this.about, this.list, this.ask, foot);
    // A page that goes away leaves nothing running behind it.
    addEventListener("pagehide", () => {
      for (const s of this.sessions.values()) if (s.run && !s.over) navigator.sendBeacon(`/api/cli-runs/${s.run}/kill`, "{}");
    });
  }

  /** The neuron picked, and whether its answer travels: a source has nothing to answer, so its message always does. */
  private aim(): { id: string; flow: boolean; source: boolean } | null {
    const doc = this.hooks.doc();
    const id = this.hooks.selected();
    const entry = id ? neuronsOf(doc ?? {}).find((n) => n.id === id) : undefined;
    if (!id || !entry) return null;
    return { id, flow: this.travels || !!entry.source, source: !!entry.source };
  }

  private slot(aim = this.aim()): string {
    return !aim || aim.flow ? "*" : aim.id;
  }

  sync(): void {
    const path = this.hooks.path();
    if (path !== this.from) {
      for (const slot of [...this.sessions.keys()]) this.end(slot);
      this.from = path;
      this.said = [];
    }
    const doc = this.hooks.doc();
    const ids = neuronsOf(doc ?? {}).map((n) => String(n.id));
    this.who.replaceChildren(...ids.map((id) => new Option(id, id)));
    const aim = this.aim();
    this.ask.hidden = true;
    this.who.value = aim?.id ?? "";
    this.box.disabled = this.sendBtn.disabled = this.who.disabled = !aim;
    this.flow.disabled = !aim || aim.source;
    this.flow.checked = !!aim?.flow;
    this.showEnd();
    this.box.placeholder = aim ? (this.asJson.checked ? '{"question": "…"}' : `Message ${aim.id}…`) : "Pick a piece to talk to";
    this.about.textContent = aim ? this.explain(doc!, aim) : "Pick a piece on the board, and talk to it here.";
    this.draw();
  }

  private explain(doc: Doc, aim: { id: string; flow: boolean; source: boolean }): string {
    const entry = neuronsOf(doc).find((n) => n.id === aim.id)!;
    const waits = Number(entry.threshold ?? 1) > 1 ? ` It waits for ${String(entry.threshold)} messages, then answers them together.` : "";
    const next = reach(doc, aim.id).slice(1);
    if (aim.source) return `An input only passes messages on, so this runs the network: ${next.join(", ") || "nothing is linked to it yet"}.`;
    if (aim.flow) return (next.length ? `The answer travels on to ${next.join(", ")}.` : "Nothing comes after this one.") + waits;
    return `Only ${aim.id} runs; its answer stops here.${waits}`;
  }

  private draw(): void {
    const id = this.hooks.selected();
    const near = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 60;
    this.list.replaceChildren(...this.said.filter((l) => l.chat === id).map((l) => {
      const li = document.createElement("li");
      li.className = `line ${l.who}${l.waiting ? " waiting" : ""}`;
      if (l.who === "neuron") {
        const name = document.createElement("span");
        name.className = "from";
        name.textContent = l.neuron ?? "";
        li.append(name);
      }
      const words = document.createElement("span");
      words.className = "words";
      words.textContent = l.text;
      li.append(words);
      if (l.waiting) {
        const dots = document.createElement("span");
        dots.className = "from";
        dots.textContent = "waiting for an answer…";
        li.append(dots);
      }
      return li;
    }));
    if (near) this.list.scrollTop = this.list.scrollHeight;
  }

  private tell(chat: string, who: "note" | "trouble", text: string): void {
    this.said.push({ who, chat, text });
    this.draw();
  }

  private async send(agreed = false): Promise<void> {
    const aim = this.aim();
    const text = this.box.value;
    if (!aim || !text.trim() || this.busy) return;
    const made = payloadOf(text, this.asJson.checked);
    if (!made.ok) return this.tell(aim.id, "trouble", `That is not JSON: ${made.error}`);
    this.busy = true;
    try {
      const s = await this.open(aim);
      if (!s) return;
      const effects = effectsReached(this.hooks.doc()!, s, aim);
      if (!agreed && effects.some((e) => !s.agreed.has(e))) return this.confirm(effects);
      for (const e of effects) s.agreed.add(e);
      if (!s.run) await this.start(s, aim.id);
      this.box.value = "";
      s.transcript.said(aim.id, text);
      this.said.push(s.transcript.lines.at(-1)!);
      this.draw();
      this.list.scrollTop = this.list.scrollHeight;
      await api.chatSend(s.run!, s.net.sources[aim.id], made.payload);
    } catch (e) {
      this.sessions.get(this.slot(aim))?.transcript.close();
      this.tell(aim.id, "trouble", (e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  /** The run to talk through: the one that is open while it is still the same network, else a new one. */
  private async open(aim: { id: string; flow: boolean; source: boolean }): Promise<Session | null> {
    const doc = this.hooks.doc()!;
    const net = chatNetwork(doc, aim.id, aim.flow);
    if (!net) return null;
    const key = JSON.stringify(net.doc);
    const slot = this.slot(aim);
    const now = this.sessions.get(slot);
    if (now && !now.over && now.key === key) return now;
    if (now?.run && !now.over) this.end(slot, "Started again, with the network as it is now.");
    const path = this.hooks.path()!;
    // The engine judges what is about to run, and says what in it acts on the world.
    const { body } = await api.describe(path, key);
    if (!body.ok) {
      const why = body.errors?.map((e) => e.message).join("\n") || body.error || "the engine refuses this network";
      this.tell(aim.id, "trouble", `This cannot run yet:\n${why}`);
      return null;
    }
    if (this.hooks.path() !== path) return null;
    const all = neuronsOf(net.doc).map((n) => String(n.id));
    const s: Session = { key, net, effects: effectsIn(body.network, all), run: null, over: false, transcript: new Transcript(net.sources, net.props), log: [], agreed: new Set() };
    this.sessions.set(slot, s);
    return s;
  }

  private async start(s: Session, chat: string): Promise<void> {
    s.run = (await api.chat(this.hooks.path()!, s.key)).run_id;
    this.showEnd();
    s.close = follow(`/api/cli-runs/${s.run}/stream`, {
      log: (line) => {
        s.log.push(line);
        if (line.startsWith("refused an injection")) this.tell(chat, "trouble", line);
      },
      desk: (url, people) => {
        this.hooks.desk(url, people);
        this.tell(chat, "note", "This one asks a person: the Desk tab is open for the answer.");
      },
      events: (fresh) => {
        for (const e of fresh) {
          const line = s.transcript.take(e);
          if (e.type === "signal") for (const to of e.to ?? []) this.light(s, to, "in");
          else if (e.type === "answer" || e.type === "quiet") this.light(s, e.from, "out");
          else if (e.type === "error" || e.type === "unknown") this.light(s, e.neuron, "bad");
          if (!line) continue;
          this.said.push(line);
          if (line.cut) void this.whole(s, line);
        }
        this.draw();
      },
      done: (_all, done) => {
        if (s.over) return;
        s.over = true;
        s.transcript.close();
        const why = s.log.filter((l) => !l.startsWith("ran ")).slice(-3).join("\n");
        this.tell(chat, done.code ? "trouble" : "note", done.code ? `The run ended: ${why || `code ${done.code}`}` : "This chat has ended. Your next message starts a new one.");
        this.showEnd();
      },
      error: (m) => {
        if (s.over) return;
        s.over = true;
        s.transcript.close();
        this.tell(chat, "trouble", m);
      },
    });
  }

  private light(s: Session, id: string | undefined, how: "in" | "out" | "bad"): void {
    if (id && !s.net.props.some((p) => p === id || copyOf(id, p))) this.hooks.flash(id, how);
  }

  /** The stream carries an answer's first 2000 characters; the rest was kept for us. */
  private async whole(s: Session, line: Line): Promise<void> {
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
      try {
        line.text = said((await api.chatFull(s.run!, line.cut!)).payload);
        line.cut = undefined;
        return this.draw();
      } catch {
        /* not written yet */
      }
    }
    line.text += "\n… (shortened: the engine's stream carries the first 2000 characters)";
    this.draw();
  }

  private confirm(effects: string[]): void {
    const words = document.createElement("p");
    const many = effects.length > 1;
    words.textContent = `${effects.join(", ")} ${many ? "act" : "acts"} for real (${many ? "they are" : "it is"} marked as an effect), and this message can reach ${many ? "them" : "it"}.`;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "danger";
    go.textContent = "Send anyway";
    go.onclick = () => {
      this.ask.hidden = true;
      void this.send(true);
    };
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Cancel";
    no.onclick = () => {
      this.ask.hidden = true;
      this.box.focus();
    };
    this.ask.replaceChildren(words, row("chat-send", no, go));
    this.ask.hidden = false;
    no.focus();
  }

  private showEnd(): void {
    const s = this.sessions.get(this.slot());
    this.endBtn.hidden = !s?.run || s.over;
  }

  end(slot: string, why?: string): void {
    const s = this.sessions.get(slot);
    this.sessions.delete(slot);
    this.showEnd();
    if (!s?.run || s.over) return;
    s.over = true;
    s.transcript.close();
    s.close?.();
    void api.kill(s.run).catch(() => {});
    const id = this.hooks.selected();
    if (why && id) this.tell(id, "note", why);
  }
}

function effectsReached(doc: Doc, s: Session, aim: { id: string; flow: boolean }): string[] {
  const ids = aim.flow ? reach(doc, aim.id) : [aim.id];
  return s.effects.filter((e) => ids.includes(e));
}

function row(cls: string, ...parts: (string | HTMLElement)[]): HTMLElement {
  const box = document.createElement(cls.startsWith("switch") ? "label" : "div");
  box.className = cls;
  box.append(...parts);
  return box;
}
