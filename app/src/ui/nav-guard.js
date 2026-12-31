// 未保存の変更がある画面から離れるときの確認（ガード）。
// リンククリックは捕捉して中断する。ブラウザの戻る・進むは中断できないため、main.js 側で
// 元のURLに戻して確認を出す。タブを閉じる・再読み込みは beforeunload の標準警告（文言はブラウザ依存）。
let guard = null; // { isDirty(): boolean, allow(hash): boolean, onBlocked(hash): void }

function onClick(e) {
  if (!guard || !guard.isDirty()) return;
  const a = e.target instanceof Element ? e.target.closest("a[href^='#']") : null;
  if (!a) return;
  const hash = a.getAttribute("href");
  if (guard.allow(hash)) return;
  e.preventDefault();
  e.stopPropagation();
  guard.onBlocked(hash);
}

function onBeforeUnload(e) {
  if (guard?.isDirty()) {
    e.preventDefault();
    e.returnValue = "";
  }
}

export function setGuard(g) {
  clearGuard();
  guard = g;
  document.addEventListener("click", onClick, true);
  window.addEventListener("beforeunload", onBeforeUnload);
}

export function clearGuard() {
  guard = null;
  document.removeEventListener("click", onClick, true);
  window.removeEventListener("beforeunload", onBeforeUnload);
}

// ブラウザの戻る・進むなどで hash が変わったとき、遷移を止めるべきなら true。
export function shouldBlock(hash) {
  return !!guard && guard.isDirty() && !guard.allow(hash);
}

export function notifyBlocked(hash) {
  guard?.onBlocked(hash);
}
