# agent-neuron-studio

Build a team of agents like a puzzle: snap the pieces together, talk to any
one of them, then watch the whole team work. The studio is a page on your own
computer for [agent-neuron](https://github.com/overfocus/agent-neuron)
networks. See it in pictures at
[neuron.kevinferron.com/studio](https://neuron.kevinferron.com/studio).

## Start here

You need git, [Node 22 or later](https://nodejs.org) and a
[Rust toolchain](https://rustup.rs), on macOS or Linux.

```sh
# 1. the engine, and the studio beside it
git clone https://github.com/overfocus/agent-neuron
git clone https://github.com/overfocus/agent-neuron-studio
(cd agent-neuron/rust-engine && cargo build)

# 2. the studio
cd agent-neuron-studio
npm install
npm run dev
```

Then open
<http://localhost:5190/?view=build&open=engine:spec/examples/alerts.network.json>.
It is an example network with scripted answers: no model is called.

1. Click the `logs` piece.
2. Tick **as JSON**, write `{"id": 1, "service": "checkout"}` in the box at the bottom
   right, and press Enter. `logs` answers, and nothing else runs.
3. Drag a piece from the left next to another's tab. It clicks in. ⌘Z (Ctrl+Z)
   takes it back. Nothing is written to the file until you press **Save**.

To work on your own networks, name their folder (it must exist) and start the
studio with it:

```sh
STUDIO_ROOTS="mine=$HOME/my-networks,engine=../agent-neuron" npm run dev
```

**New network** then starts a file there. The studio runs the programs your
networks name, on your computer, so open only networks you trust.

## How it works

```
browser (Vite + three.js)
   │  HTTP + SSE
   ▼
bridge (Vite middleware, Node)
   │  stdio JSON-RPC                       │  spawn
   ▼                                       ▼
neuron-engine mcp                    neuron-engine run --stream
check / describe / start_run         (the desk, grants, peers, a program cap)
```

The studio does not carry a list of what a network may say. It asks the
engine for its closed schemas (`spec://network.schema.json` over MCP, and
`spec/neuron.schema.json` beside it) and builds the form from them, so a
field added to the spec appears here the next time the page loads. Nothing in
the page decides whether a file is a network: `check_network` does, on every
edit (unsaved text is written to a scratch file in the same directory, so
relative paths inside it still resolve the way the real file's would).

## Settings

`AGENT_NEURON_ROOT` (default `../agent-neuron`) is the engine's working
directory and the source of both schemas. `NEURON_ENGINE` overrides the
binary; with no build in the checkout, the `neuron-engine` on your `PATH`
serves. `PORT` moves the page. `STUDIO_ROOTS` sets what the studio may read
and write: `id=path,id=path`; by default it is

| id | path | what it is |
|---|---|---|
| `engine` | `../agent-neuron` | the public spec, its examples and fixtures |
| `demos` | `../agent-neuron-demos` | [the demos](https://github.com/overfocus/agent-neuron-demos), if you have them |

Every path on the wire is `root:relative` (`engine:spec/examples/alerts.network.json`).
The bridge refuses `..`, absolute paths, dotfiles, `.env`, `.git`, ssh
material and symlinks that leave a root; a write refuses a file that changed
on disk since it was read.

`ENGINE` records the agent-neuron commit `npm run check` last passed on
(`npm run pin` writes it). It is a record, not a requirement.

## The views

**Jobs.** A dashboard for a repo of jobs: any root that holds a `studio.json`
(name it in `STUDIO_ROOTS` and open `?view=jobs`). The manifest names where the jobs are (`jobs/<name>/<name>.network.json`),
where a run's files land, the repo's own runner command (`{job}`, `{inputs}`,
`{out}`, `{stream}` filled in) and its model modes. Each job is a card: its
README's title and first paragraph, badges from the engine's `describe` (how
many neurons, `writes` when one declares an `effect`, `asks you` for a `human`
neuron), its inputs files, the mode, Run, and its last runs (what each
answered, its model calls and cost from `<prefix>.costs.jsonl`, its trace and
result). A job with effects shows its README's Effects paragraph and asks
again before it runs. A run goes through the repo's runner, never the engine
directly, and is followed like a command-line run: the log on the card, the
network lit up on the right, the desk when a person is asked. A reloaded page
picks up the runs still going;
a job whose folder holds a `form.json` (and a manifest with a `form`
command) is filled in field by field: the repo's command answers the form with
its choices computed (sites, branches; a field with `of` is asked again when
the field it depends on changes), the page builds the input lines (one per
value of an `each` field) and shows them before they run, the rest of the
request is editable as JSON, and the last values are kept per job in the
browser (FORMS in `bridge/jobs.ts` has the field kinds); the form's Models
section lists the job's model steps (the repo answers them with the form: each
neuron's key, its role and that role's model in every mode, and the models it
offers) and lets a run put any of them on another offered model: the page sends
`picks` ({ key: { channel, model } }), the bridge writes them beside the run's
scratch and passes the manifest's `picks.flag` with the file; the repo's runner
decides what a pick may be; a job's run lives a day and an hour (a join may
wait a day on a person), and Stop ends it sooner.


**Build.** The network as puzzle pieces, with a chat window beside it
(`?view=build`). It edits the same document Design does, and the engine's check
follows every move.

- *Pieces.* Drag one from the palette (or click it), or start with *New
  network*. Dropped beside a tab it clicks in, which writes the link; pulled
  away, it takes what follows it along and the link goes. The palette also lists
  the workspace's neuron files, the nearest first.
- *Cords.* A neuron's first incoming link seats it; a join or a loop is a cord.
  Drag the round port onto a piece to add one, click a cord to cut it. *This
  piece* has the neuron's fields, and its links without a drag.
- *Nothing of the drawing is in the file.* The layout is the links; where a
  loose cluster sits is kept in the browser. ⌘Z undoes a move on the board.
- *Chat.* Pick a neuron and write to it. Only that neuron runs, and its answer
  stops there; the switch sends it on through the network. The page makes a
  small network for this (`src/chat.ts`: a source of its own linked to the
  neuron, and stubs for what comes next) and the bridge keeps it going as the
  engine's live run, so a `serve` neuron remembers. Each neuron keeps its own
  conversation until *End chat*, a change to it, or half an hour of silence.
- *Effects.* A neuron marked `effect` runs for real in a chat too, so a message
  that can reach one asks first, by name. A program that acts without being
  marked is not known to, and grants, peers and confine files are not carried.

**Design.** The file as a form: the network's own fields (`name`,
`description`, `entry`, `exit`, `budget`, `ground`), every neuron with its
kind, every option that kind carries (`threshold`, `within`, `maxHops`,
`timeout`, `maxInflight`, `env`, `cwd`, `cost`, `effect`, `each`, `may`,
`retry`, `args`), the links, and the file itself as JSON in the other tab
(a tree by default, expandable and collapsible, with the text behind a
switch: Apply parses it and the form follows). The same panes serve any
`.json` that is not a network, and a `.jsonl` opens on its tree too, with its
line editor beside it. A program (`.mjs`, `.js`, `.sh`, `.py`) opens on a
highlighted, read-only view with the raw text one tab away.

The workspace tree on the left opens files and nothing else — no rename, no
delete, no new file — and by default it shows only what a network is made of
and what a run leaves behind: `*.network.json`, `*.neuron.json` and the
`.jsonl` lists (inputs, streams, traces). A directory shows only when something
under it is one of those, so a `docs/` with no networks in it does not take
space; the bridge walks the tree once per directory to answer that (skipping
`node_modules`, `target`, `dist`, and hidden directories) and caches it for a
minute. The `all` switch beside the filter shows the rest of the checkout, and
the choice sticks; a directory that hides things says how many and offers
*show all*. Clicking a value in the tree
puts its field in front of you — the neuron is selected and the row is
scrolled to and flashed. A neuron can be duplicated: the same
fields under a new id, with the links that feed it. A neuron file opens as its
own kind's form; an inputs file as JSONL with each line checked. The right
column draws what the engine describes, so a network is visible before any
traffic, and the engine's diagnostics sit under the form with file and line.
While the file differs from what was saved, a diff of the edit sits above the
diagnostics, with *revert* to throw it away.

**Run.** The inputs (loaded from the `.inputs.jsonl` beside the network when
there is one), a timeout, and two routes:

- *Run on the engine* — `start_run` over MCP, streamed from `run://{id}`.
- *Run on the command line* — `neuron-engine run --stream`, which is the only
  route that opens the **desk** (the engine refuses a network with `human`
  neurons on its MCP surface: the desk is the person's page, not a tool
  result), and the route that carries `--grants`, `--peers`, `--confine`,
  `--at-once` and `--ping`.

The three files a run carries beside its network have an editor there too:
`grants` (who may answer what, decision 0010), `peers` (which machine runs
which neuron, decision 0013) and `confine` (what a program may touch,
decision 0018). Each opens from the run options, with a starter of the shape
the file's parser wants; the studio reads it early, and the run still judges.

The log and the drawing follow the run; the desk's own page is embedded when
it opens, and *Stop* ends a command-line run (an MCP run ends at its timeout:
the engine has no cancel). Where the trace lands differs by route: the MCP
route keeps it in the engine's own temp directory, the command-line route
under `<root>/.studio/runs/` beside the network it ran.

A `.md` opens as its rendered page, with *both* (the marks above, the page
below, following each other as you type) and *markdown* (the raw buffer) one
click away. The subset is deliberate — headings, lists with task boxes,
fenced code, quotes, rules, tables and the inline four — and HTML in a note is
shown as text, never run.

**Trace.** Every event of the run, filterable, with the payload of the row
you pick; *Replay* draws the trace on the scrubber, and a double-click puts
the playhead on a row. A trace file can be loaded by path.

**Desk.** The last desk a run opened, embedded (the page the engine serves,
bound to 127.0.0.1 and behind its token), with each granted person's own link
when a grants file named them.

## Check

```sh
npm run check          # tsc, vitest (the bridge test runs the real engine and answers a desk), vite build
```

The bridge tests are skipped when the engine binary is missing (`cargo build`
in `rust-engine` first). They write only inside a temporary directory.

## What it is not

- **Not a spec.** The schemas, the engine and the desk are agent-neuron's; a
  change there is a change to that repo, on a `feat/` branch, with made-up
  data.
- **Not deployed.** It is a local tool: it listens on localhost, has no
  accounts and no auth, refuses requests that change or run something from any
  other site's page, and reads only inside the roots it is given.
- **Not an editor for behavior it cannot see.** It shows what `describe` and
  the trace say; a composed neuron's inner traffic stays sealed, as TRACE.md
  has it.
