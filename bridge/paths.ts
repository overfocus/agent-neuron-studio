// Where the studio may read and write, and how a path crosses the wire.
//
// A workspace root is a tree with an id: "engine" (the agent-neuron checkout),
// "kftcda" (the private jobs repo), "demos", or anything else named in
// STUDIO_ROOTS ("id=path,id=path"). Every path on the wire is "id:relative",
// so a page can never name something outside a root, and a root can never be
// escaped with "..".
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export interface Root {
  id: string;
  label: string;
  dir: string;
}

export interface RootInfo extends Root {
  exists: boolean;
}

export class PathError extends Error {}

/** The trees the studio may touch. `engine` is always the agent-neuron checkout. */
export function rootsFrom(env: NodeJS.ProcessEnv, cwd: string): Root[] {
  const engineRoot = path.resolve(cwd, env.AGENT_NEURON_ROOT ?? "../agent-neuron");
  const defaults: Root[] = [
    { id: "engine", label: "agent-neuron", dir: engineRoot },
    { id: "kftcda", label: "kftcda jobs", dir: path.resolve(cwd, env.AGENT_NEURON_KFTCDA ?? "../agent-neuron-kftcda") },
    { id: "demos", label: "demos", dir: path.resolve(cwd, env.AGENT_NEURON_DEMOS ?? "../agent-neuron-demos") },
  ];
  const declared = (env.STUDIO_ROOTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!declared.length) return defaults;
  const roots: Root[] = [];
  for (const entry of declared) {
    const at = entry.indexOf("=");
    if (at < 1) throw new PathError(`STUDIO_ROOTS entry "${entry}" is not id=path`);
    const id = entry.slice(0, at).trim();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) throw new PathError(`STUDIO_ROOTS id "${id}" is not lowercase letters, digits, - or _`);
    roots.push({ id, label: id, dir: path.resolve(cwd, entry.slice(at + 1).trim()) });
  }
  return roots;
}

export function rootsInfo(roots: Root[]): RootInfo[] {
  return roots.map((r) => ({ ...r, exists: existsSync(r.dir) }));
}

export function rootOf(roots: Root[], id: string): Root {
  const root = roots.find((r) => r.id === id);
  if (!root) throw new PathError(`no workspace root "${id}" (known: ${roots.map((r) => r.id).join(", ")})`);
  return root;
}

/** "id:relative" split into its two halves. */
export function splitRef(roots: Root[], ref: string): { root: Root; rel: string } {
  if (typeof ref !== "string" || !ref) throw new PathError("a path is needed");
  const at = ref.indexOf(":");
  if (at < 1) throw new PathError(`"${ref}" is not root:relative`);
  const root = rootOf(roots, ref.slice(0, at));
  const rel = ref.slice(at + 1);
  return { root, rel };
}

/** Files the studio never reads or writes, whatever the root says. */
const SECRET = /(^|\/)\.env(\..*)?$|(^|\/)\.git(\/|$)|(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$|(^|\/)\.ssh(\/|$)/i;

/**
 * The absolute path a "id:relative" names, refused when it leaves its root,
 * when any part of it is hidden (a dotfile: `.env`, `.git`, the studio's own
 * scratch), or when it is a secret by name. Symlinks are resolved first, so a
 * link out of the tree is refused too.
 */
export function resolveInRoot(roots: Root[], ref: string): { root: Root; abs: string; rel: string } {
  const { root, rel } = splitRef(roots, ref);
  if (rel.includes("\0")) throw new PathError("a path cannot hold a null byte");
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.startsWith("/")) throw new PathError(`${rel}: a path is written relative to its root`);
  if (SECRET.test(normalized)) throw new PathError(`${rel}: the studio does not touch .env, .git or ssh material`);
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  if (parts.some((p) => p === "..")) throw new PathError(`${rel}: ".." does not leave a workspace root`);
  if (parts.some((p) => p.startsWith("."))) throw new PathError(`${rel}: the studio does not open hidden files`);
  const abs = path.resolve(root.dir, ...parts);
  if (abs !== root.dir && !abs.startsWith(root.dir + path.sep)) throw new PathError(`${rel}: outside ${root.id}`);
  // A symlink to somewhere else would read or write outside the root.
  try {
    const real = realpathSync(abs);
    const realRoot = realpathSync(root.dir);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new PathError(`${rel}: a symlink leaves ${root.id}`);
    return { root, abs: real, rel: parts.join("/") };
  } catch (e) {
    if (e instanceof PathError) throw e;
    // Not there yet: a new file (or a new directory on the way to one). The
    // nearest directory that exists must still be inside the root.
    let dir = path.dirname(abs);
    while (!existsSync(dir) && dir !== root.dir) dir = path.dirname(dir);
    const real = realpathSync(dir);
    const realRoot = realpathSync(root.dir);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new PathError(`${rel}: a symlink leaves ${root.id}`);
    return { root, abs: path.join(real, path.relative(dir, abs)), rel: parts.join("/") };
  }
}

/** Text the studio edits: anything but images, archives and binaries. */
const TEXT = /\.(json|jsonl|md|txt|mjs|cjs|js|ts|sh|bash|py|rs|css|html|svg|yml|yaml|toml|example|gitignore)$/i;

export function editable(abs: string): boolean {
  if (/\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|wasm|so|dylib|bin|trace)$/i.test(abs)) return false;
  return TEXT.test(abs) || !path.extname(abs);
}

export function sizeOf(abs: string): number {
  try {
    const s = statSync(abs);
    return s.isFile() ? s.size : -1;
  } catch {
    return -1;
  }
}

/** The biggest file the studio will hand a textarea, bytes. */
export const READ_CAP = 2 * 1024 * 1024;
