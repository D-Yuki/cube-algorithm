// 画面ごとの後始末（3Dプレイヤー等）の登録。画面を描き直す直前に layout.js が実行する。
let cleanup = null;

export function setCleanup(fn) {
  cleanup = fn;
}

export function runCleanup() {
  const fn = cleanup;
  cleanup = null;
  fn?.();
}
