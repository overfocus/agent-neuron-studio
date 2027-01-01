// Where the list of files is, as a sentence says it: a wide screen has it on the
// left, a narrow one stacks it above. Both are made and the style sheet shows
// one, so the words follow the window when it is resized.
export function listPlace(): HTMLSpanElement[] {
  return ([["wide-only", "on the left"], ["narrow-only", "above"]] as const).map(([name, text]) => {
    const span = document.createElement("span");
    span.className = name;
    span.textContent = text;
    return span;
  });
}
