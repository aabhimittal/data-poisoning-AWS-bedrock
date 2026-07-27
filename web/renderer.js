// Deterministic renderer: maps a UINode to DOM. The model can only emit these
// node types (the fixed registry), so there is no path to inject arbitrary
// markup. This is the hand-written baseline; `src/gen-components.ts` can author
// a drop-in replacement (renderer.gen.js) at design time — zero runtime LLM.

const el = (tag, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
};

export function render(node) {
  switch (node.type) {
    case "stack": {
      const n = el("div", "stack");
      (node.children ?? []).forEach((c) => n.append(render(c)));
      return n;
    }
    case "row": {
      const n = el("div", "row");
      (node.children ?? []).forEach((c) => n.append(render(c)));
      return n;
    }
    case "heading": {
      const n = el("h" + Math.min(3, Math.max(1, node.level ?? 2)));
      n.textContent = node.text ?? "";
      return n;
    }
    case "text": {
      const n = el("p");
      n.textContent = node.text ?? "";
      return n;
    }
    case "stat": {
      const n = el("div", "card stat");
      const l = el("div", "label");
      l.textContent = node.label ?? "";
      const v = el("div", "value");
      v.textContent = node.value ?? "";
      n.append(l, v);
      return n;
    }
    case "badge": {
      const n = el("span", "badge " + (node.tone === "good" || node.tone === "bad" ? node.tone : ""));
      n.textContent = node.text ?? "";
      return n;
    }
    case "table": {
      const wrap = el("div", "card tablewrap");
      const t = el("table");
      const thead = el("thead");
      const htr = el("tr");
      (node.columns ?? []).forEach((c) => {
        const th = el("th");
        th.textContent = c;
        htr.append(th);
      });
      thead.append(htr);
      const tbody = el("tbody");
      (node.rows ?? []).forEach((r) => {
        const tr = el("tr");
        r.forEach((cell) => {
          const td = el("td");
          td.textContent = String(cell);
          tr.append(td);
        });
        tbody.append(tr);
      });
      t.append(thead, tbody);
      wrap.append(t);
      return wrap;
    }
    default: {
      const n = el("p");
      n.textContent = "[unknown node]";
      return n;
    }
  }
}
