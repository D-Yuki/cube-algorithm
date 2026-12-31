import { mountLayout, renderScreen } from "./ui/layout.js";
import { shouldBlock, notifyBlocked } from "./ui/nav-guard.js";
import { registerServiceWorker } from "./pwa.js";
import "./ui/style.css";

// ハッシュベースのルーティング。ブラウザの戻る・進む・再読み込みは hashchange と初期描画で処理する。
const layout = mountLayout(document.getElementById("app"));
let shownHash = window.location.hash;

function render() {
  shownHash = window.location.hash;
  renderScreen(layout, shownHash);
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => {
  const dest = window.location.hash;
  // 未保存の変更がある画面からのブラウザ戻る・進む: 元のURLへ戻して確認を表示する（画面は再描画しない）。
  if (dest !== shownHash && shouldBlock(dest)) {
    history.pushState(null, "", shownHash || "#/");
    notifyBlocked(dest);
    return;
  }
  render();
  registerServiceWorker();
});
render();
