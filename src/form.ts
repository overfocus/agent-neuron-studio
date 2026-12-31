// The form, built from a schema's field list.
//
// One control per field the schema names, in the schema's order: the required
// ones always, an optional one only once it is set (its chip adds it, its ×
// takes it away). Typing mutates the document in place and tells the caller;
// adding or removing a field re-renders, because the row set changed.
//
// Nothing here decides whether a value is legal in the end — the engine's
// check does. A constraint the schema states (a pattern, a range) marks the
// field as suspect as you type, so the error is visible before the file is
// written.
import type { FieldSpec } from "./schema.ts";
import { emptyValue, fits } from "./schema.ts";
import { getPath, setPath, unsetPath, type Doc, type NPath } from "./ops.ts";

export interface FormHooks {
  /** A value changed in place: redraw whatever depends on it, not this form. */
  onInput(): void;
  /** A field was added or removed: the form's rows changed. */
  onStructure(): void;
  /** Keys the caller draws itself (the id, the kind). */
  skip?: Set<string>;
  /** Where this object sits in the file, for `data-path` (the JSON tree jumps by it). */
  pathPrefix?: (string | number)[];
}

export function renderFields(container: HTMLElement, specs: FieldSpec[], obj: Doc, at: NPath, hooks: FormHooks): void {
  container.replaceChildren();
  const skip = hooks.skip ?? new Set<string>();
  const shown = specs.filter((s) => !skip.has(s.key));
  for (const spec of shown) {
    const value = obj[spec.key];
    if (value === undefined && !spec.required) continue;
    container.append(row(spec, obj, at, hooks));
  }
  const missing = shown.filter((s) => !s.required && obj[s.key] === undefined);
  if (missing.length) container.append(addBar(missing, obj, at, hooks));
}

function row(spec: FieldSpec, obj: Doc, at: NPath, hooks: FormHooks): HTMLElement {
  const el = document.createElement("div");
  el.className = "field";
  el.dataset.key = spec.key;
  el.dataset.path = [...(hooks.pathPrefix ?? []), spec.key].join(".");
  const head = document.createElement("div");
  head.className = "field-head";
  const name = document.createElement("span");
  name.className = "field-name";
  name.textContent = spec.key;
  const type = document.createElement("span");
  type.className = "field-type";
  type.textContent = typeName(spec);
  head.append(name, type);
  if (!spec.required) {
    const off = document.createElement("button");
    off.type = "button";
    off.className = "unset";
    off.title = `remove ${spec.key}`;
    off.textContent = "×";
    off.onclick = () => {
      unsetPath(obj, [...at, spec.key]);
      hooks.onStructure();
    };
    head.append(off);
  }
  el.append(head);
  if (spec.description) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = spec.description;
    el.append(hint);
  }
  el.append(control(spec, obj, at, hooks));
  return el;
}

function control(spec: FieldSpec, obj: Doc, at: NPath, hooks: FormHooks): HTMLElement {
  const here = [...at, spec.key];
  const value = getPath(obj, here);
  const write = (v: unknown) => {
    setPath(obj, here, v);
    hooks.onInput();
  };
  switch (spec.type) {
    case "boolean": {
      const wrap = document.createElement("label");
      wrap.className = "toggle";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = value === (spec.const ?? true);
      box.onchange = () => (box.checked ? write(spec.const ?? true) : unsetPath(obj, here), hooks.onStructure());
      const text = document.createElement("span");
      text.textContent = `${spec.key}: ${spec.const ?? true}`;
      wrap.append(box, text);
      return wrap;
    }
    case "integer":
    case "number": {
      const box = document.createElement("input");
      box.type = "number";
      box.className = "num";
      if (spec.min !== undefined) box.min = String(spec.min);
      if (spec.max !== undefined) box.max = String(spec.max);
      box.step = spec.type === "integer" ? "1" : "any";
      box.value = value === undefined ? "" : String(value);
      settle(box, () => fits(spec, Number(box.value)) || box.value === "");
      const check = () => settle(box, () => box.value === "" || fits(spec, Number(box.value)));
      box.oninput = () => {
        check();
        if (box.value.trim() === "") return unsetPath(obj, here), hooks.onInput();
        write(Number(box.value));
      };
      return box;
    }
    case "multiline": {
      const box = document.createElement("textarea");
      box.rows = 3;
      box.value = typeof value === "string" ? value : "";
      box.oninput = () => write(box.value);
      return box;
    }
    case "string-or-object": {
      // Which of the two it is comes from the value; the switch starts the other one empty.
      const wrap = document.createElement("div");
      wrap.className = "either";
      const isObject = !!value && typeof value === "object" && !Array.isArray(value);
      const form = document.createElement("select");
      form.title = `the form ${spec.key} takes`;
      form.append(new Option("text", "string"), new Option(shape(spec), "object"));
      form.value = isObject ? "object" : "string";
      form.onchange = () => {
        const required = (spec.fields ?? []).filter((f) => f.required);
        write(form.value === "object" ? Object.fromEntries(required.map((f) => [f.key, emptyValue(f)])) : "");
        hooks.onStructure();
      };
      wrap.append(form, control({ ...spec, type: isObject ? "object" : "string" }, obj, at, hooks));
      return wrap;
    }
    case "string": {
      const box = document.createElement("input");
      box.type = "text";
      box.value = typeof value === "string" ? value : "";
      if (spec.pattern) box.title = `must match ${spec.pattern}`;
      settle(box, () => typeof value !== "string" || box.value === "" || !spec.pattern || new RegExp(spec.pattern).test(box.value));
      box.oninput = () => {
        write(box.value);
        settle(box, () => box.value === "" || !spec.pattern || new RegExp(spec.pattern).test(box.value));
      };
      return box;
    }
    case "string-list": {
      const box = document.createElement("textarea");
      box.rows = Math.min(6, Math.max(2, (Array.isArray(value) ? value.length : 0) + 1));
      box.value = Array.isArray(value) ? (value as string[]).join("\n") : "";
      box.placeholder = "one per line";
      box.oninput = () => write(box.value.split("\n").map((l) => l.trim()).filter(Boolean));
      return box;
    }
    case "number-triple": {
      const wrap = document.createElement("div");
      wrap.className = "triple";
      const current = Array.isArray(value) ? (value as number[]) : [0, 0, 0];
      ["x", "y", "z"].forEach((axis, i) => {
        const box = document.createElement("input");
        box.type = "number";
        box.step = "any";
        box.title = axis;
        box.value = String(current[i] ?? 0);
        box.oninput = () => {
          const next = [...((getPath(obj, here) as number[]) ?? [0, 0, 0])];
          next[i] = Number(box.value);
          write(next);
        };
        wrap.append(box);
      });
      return wrap;
    }
    case "units": {
      const wrap = document.createElement("div");
      wrap.className = "units";
      const draw = () => {
        wrap.replaceChildren();
        const units = (getPath(obj, here) as Record<string, number>) ?? {};
        for (const [name, amount] of Object.entries(units)) {
          const line = document.createElement("div");
          line.className = "unit";
          const label = document.createElement("span");
          label.textContent = name;
          const box = document.createElement("input");
          box.type = "number";
          box.min = String(spec.member?.min ?? 0);
          box.step = spec.member?.type === "number" ? "any" : "1";
          box.value = String(amount);
          box.oninput = () => {
            const next = { ...((getPath(obj, here) as Record<string, number>) ?? {}) };
            next[name] = Number(box.value);
            write(next);
          };
          const off = document.createElement("button");
          off.type = "button";
          off.className = "unset";
          off.textContent = "×";
          off.onclick = () => {
            const next = { ...((getPath(obj, here) as Record<string, number>) ?? {}) };
            delete next[name];
            if (Object.keys(next).length) write(next);
            else unsetPath(obj, here);
            hooks.onStructure();
          };
          line.append(label, box, off);
          wrap.append(line);
        }
        const add = document.createElement("div");
        add.className = "unit add";
        const key = document.createElement("input");
        key.type = "text";
        key.placeholder = "unit name";
        key.className = "unit-name";
        const amount = document.createElement("input");
        amount.type = "number";
        amount.min = "0";
        amount.className = "num";
        amount.value = "0";
        const put = document.createElement("button");
        put.type = "button";
        put.textContent = "add";
        put.onclick = () => {
          const name = key.value.trim();
          if (!name) return;
          const next = { ...((getPath(obj, here) as Record<string, number>) ?? {}) };
          next[name] = Number(amount.value) || 0;
          write(next);
          hooks.onStructure();
        };
        add.append(key, amount, put);
        wrap.append(add);
      };
      draw();
      return wrap;
    }
    case "object": {
      // The nested object is the form's root: a write goes into it in place,
      // which is the same object the document holds.
      const wrap = document.createElement("div");
      wrap.className = "nested";
      renderFields(wrap, spec.fields ?? [], (value as Doc) ?? {}, [], {
        ...hooks,
        pathPrefix: [...(hooks.pathPrefix ?? []), spec.key],
      });
      return wrap;
    }
    default: {
      const pre = document.createElement("code");
      pre.className = "readonly";
      pre.textContent = JSON.stringify(value);
      return pre;
    }
  }
}

function addBar(missing: FieldSpec[], obj: Doc, at: NPath, hooks: FormHooks): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "addbar";
  const select = document.createElement("select");
  select.append(new Option("add a field…", ""));
  for (const spec of missing) select.append(new Option(`${spec.key} — ${typeName(spec)}`, spec.key));
  select.onchange = () => {
    const spec = missing.find((m) => m.key === select.value);
    if (!spec) return;
    setPath(obj, [...at, spec.key], emptyValue(spec));
    hooks.onStructure();
  };
  bar.append(select);
  return bar;
}

function typeName(spec: FieldSpec): string {
  switch (spec.type) {
    case "string-list":
      return "list";
    case "number-triple":
      return "x, y, z";
    case "multiline":
      return "text";
    case "units":
      return `{ ${spec.member?.type ?? "number"} }`;
    case "object":
      return shape(spec);
    case "string-or-object":
      return `text or ${shape(spec)}`;
    default:
      return spec.type;
  }
}

/** An object field's keys, as the form names its shape. */
function shape(spec: FieldSpec): string {
  return `{ ${(spec.fields ?? []).map((f) => f.key).join(", ")} }`;
}

/** A field reads as suspect while its own constraint is broken (the engine has the last word). */
function settle(box: HTMLElement, ok: () => boolean): void {
  box.classList.toggle("suspect", !ok());
}
