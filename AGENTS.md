# agent-neuron-studio

A local web studio for agent-neuron networks (TypeScript, Vite, three.js).
It talks to the Rust engine two ways: `neuron-engine mcp` through the bridge
in `bridge/`, and `neuron-engine run` for the runs that open a desk.

- Run `npm run check` before you finish. The bridge tests need
  `../agent-neuron/rust-engine/target/debug/neuron-engine`.
- **The engine is the authority on a network.** Don't grow a second opinion
  here: the form is derived from the engine's schemas, and a file's verdict
  comes from `check_network` (a neuron file is judged through a one-neuron
  probe network, because the schema cannot see what `check` sees). If the
  page needs something the engine does not give, add it to the engine's
  MCP surface in agent-neuron — with its tests, docs and a decision record —
  rather than working around it here.
- The bridge reads and writes text and nothing else. It never parses a
  network to learn what it means; it may format one (schema key order) and
  it may write one.
- Every path is `root:relative`, and `bridge/paths.ts` is the one place a
  path becomes a filesystem path: no `..`, no absolute paths, no dotfiles,
  no `.env`/`.git`/ssh material, no symlink out of a root. Keep it that way —
  and never print a file's contents into a commit, a test fixture or a log.
- The board (`src/board.ts` is its geometry, `src/boardview.ts` its DOM) writes
  links and entries, never positions. A chat's network is made in the page
  (`src/chat.ts`) and run by the bridge as text; the engine's stream cuts a
  payload at 2000 characters, so a whole answer comes from `/api/chat/:id/full`.
- The bridge runs programs: every request but a GET is refused from another
  origin. Keep it that way.
- A form must not re-render on every keystroke (the focus goes with it):
  change the document in place, fill the diff and the diagnostics separately,
  and re-render only on a structural change (add, remove, kind).
- The JSON panel opens as a tree (`src/jsontree.ts`); the text editor is
  behind a switch. A tree row's `data-path` is the same path the form's rows
  carry, which is what makes a click jump to the field.
- A note (`.md`) is rendered by the studio's own small Markdown
  (`src/markdown.ts`): escape first, then tags; a link or image is only one
  when its scheme is http(s), mailto or none (a relative path). Never add a
  renderer that runs a note's HTML.
- Every text kind's buffer is what Save writes: `DesignView.text()` must read
  the buffer for a note or a program, not the text the file was opened with
  (that bug made the diff read 0/0 and Save write the old file).
- Relative imports carry their extension (`.ts`).
- Tests use made-up data, and write only inside a temporary directory.
- This is a local tool: not deployed, no push to `main` without Kevin's
  go-ahead. Nothing from a private jobs repo (names, lists, prices,
  tokens) goes in here or into `agent-neuron`.
