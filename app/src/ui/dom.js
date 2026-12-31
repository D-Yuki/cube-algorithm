export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function link(label, hash, className) {
  const a = el("a", className, label);
  a.href = hash;
  return a;
}

export function button(label, role, className = "btn") {
  const b = el("button", className, label);
  b.type = "button";
  b.dataset.role = role;
  return b;
}
