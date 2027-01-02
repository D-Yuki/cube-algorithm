import { resolveRoute, safeFromHash, safeInitialReturn, safeThumbnailReturn } from "./routes.js";
import { el, link, button } from "./dom.js";
import { getLoadError, retryLoad } from "../data/store.js";
import { renderHome } from "./screens/home.js";
import { renderGroupList, renderAllList } from "./screens/algorithm-list.js";
import { renderAlgorithmForm, clearSession } from "./screens/algorithm-form.js";
import { renderPlayer } from "./screens/player.js";
import { renderInitialState } from "./screens/initial-state.js";
import { renderSettings } from "./screens/settings.js";
import { renderThumbnailSettings } from "./screens/thumbnail-settings.js";
import { runCleanup } from "./screen-cleanup.js";
import { clearGuard } from "./nav-guard.js";

const SAMPLE_ID = "sample";

// 仮の遷移確認用リンク（ホーム以外の仮画面用。各画面の実装時に置き換える）
const TEMP_LINKS = [
  { label: "グループ別手順一覧", hash: `#/group/${SAMPLE_ID}` },
  { label: "全手順一覧", hash: "#/all" },
  { label: "手順の新規登録", hash: "#/new" },
  { label: "手順の編集", hash: `#/edit/${SAMPLE_ID}` },
  { label: "3D再生", hash: `#/play/${SAMPLE_ID}` },
  { label: "初期状態設定", hash: `#/initial/${SAMPLE_ID}` },
  { label: "設定", hash: "#/settings" },
];

function buildHeader() {
  const header = el("header", "app-header");
  const back = link("‹ 戻る", "#/", "btn app-back");
  back.dataset.role = "back";
  const name = el("a", "app-name", "Cube アルゴリズム");
  name.href = "#/";
  const settings = link("設定", "#/settings", "btn app-settings");
  settings.dataset.role = "settings";
  header.append(back, name, settings);
  return header;
}

export function mountLayout(root) {
  const header = buildHeader();
  const title = el("h1", "screen-title");
  title.dataset.role = "title";
  const main = el("main", "screen");
  main.dataset.role = "screen";
  root.append(header, title, main);
  return { header, title, main };
}

// 保存データの読み込みに失敗している間は、データを変更できる通常画面を表示せず、エラーと再試行手段だけを示す。
function renderLoadError(layout, hash, error) {
  const { header, title, main } = layout;
  document.title = "保存データを読み込めません - Cube アルゴリズム";
  title.textContent = "保存データを読み込めません";
  header.querySelector('[data-role="back"]').hidden = true;
  header.querySelector('[data-role="settings"]').hidden = true;
  const msg = el("p", "form-error", error.message);
  msg.dataset.role = "load-error";
  msg.setAttribute("role", "alert");
  const note = el("p", "note", "保存されているデータは削除・上書きしていません。この状態ではデータを変更できません。しばらくしてから再試行するか、ページを再読み込みしてください。");
  note.dataset.role = "load-error-note";
  const actions = el("div", "form-actions");
  const retry = button("再試行", "retry-load");
  retry.addEventListener("click", () => {
    retryLoad();
    renderScreen(layout, hash);
  });
  const reload = button("ページを再読み込み", "reload-page");
  reload.addEventListener("click", () => window.location.reload());
  actions.append(retry, reload);
  main.append(msg, note, actions);
}

export function renderScreen(layout, hash) {
  const route = resolveRoute(hash);
  const { header, title, main } = layout;
  const back = header.querySelector('[data-role="back"]');
  const settings = header.querySelector('[data-role="settings"]');
  main.replaceChildren();
  runCleanup(); // 前の画面の3Dプレイヤー等を取り除く
  clearGuard(); // 未保存確認はフォーム画面が自身の描画時に再登録する
  if (!route || !["new", "edit", "initial", "thumbnail"].includes(route.screen.name)) clearSession();

  const loadError = getLoadError();
  if (loadError) {
    renderLoadError(layout, hash, loadError);
    return;
  }

  if (!route) {
    document.title = "Cube アルゴリズム";
    title.textContent = "画面が見つかりません";
    back.hidden = false;
    back.href = "#/";
    settings.hidden = false;
    main.append(el("p", "note", "指定された画面は存在しません。"), link("ホームへ", "#/", "btn"));
    return;
  }

  const { screen, param, query } = route;
  let screenTitle = screen.title;
  back.hidden = screen.parent === null;
  let backTarget = null;
  if (screen.parent !== null) {
    // 新規登録・編集・再生は、遷移元（from）が正しければそこへ戻り、不正・未指定なら既定の親へ戻る。
    const from = ["new", "edit", "play"].includes(screen.name) ? safeFromHash(query.get("from")) : null;
    // 初期状態設定は、登録・編集フォーム（ret）へ戻る。
    const ret = screen.name === "initial" ? safeInitialReturn(param, query.get("ret")) : null;
    const thumbnailReturn = screen.name === "thumbnail" ? safeThumbnailReturn(param, query.get("ret")) : null;
    // 設定は、遷移元（from: ホーム・グループ別一覧・全手順一覧）へ戻る。不正・未指定ならホーム。
    const settingsFrom = screen.name === "settings" ? safeFromHash(query.get("from")) : null;
    backTarget = from ?? ret ?? thumbnailReturn ?? settingsFrom ?? screen.parent;
    back.href = backTarget;
  }
  // 設定ボタンは、一覧画面からは遷移元を引き継ぐ（それ以外はホームへ戻る）。
  const here = hash.replace(/^#/, "").split("?", 1)[0] || "/";
  settings.href = ["group", "all"].includes(screen.name) ? `#/settings?from=${encodeURIComponent(here)}` : "#/settings";
  settings.hidden = screen.name === "settings";

  if (screen.name === "home") renderHome(main);
  else if (screen.name === "group") screenTitle = renderGroupList(main, param);
  else if (screen.name === "all") screenTitle = renderAllList(main);
  else if (screen.name === "new" || screen.name === "edit") {
    renderAlgorithmForm(main, { mode: screen.name, id: param, query, backHash: backTarget });
  } else if (screen.name === "play") screenTitle = renderPlayer(main, param);
  else if (screen.name === "initial") renderInitialState(main, { id: param, backHash: backTarget });
  else if (screen.name === "thumbnail") renderThumbnailSettings(main, { id: param, backHash: backTarget });
  else if (screen.name === "settings") renderSettings(main, { backHash: backTarget });
  document.title = `${screenTitle} - Cube アルゴリズム`;
  title.textContent = screenTitle;
  if (["home", "group", "all", "new", "edit", "play", "initial", "thumbnail", "settings"].includes(screen.name)) return;


  main.append(el("p", "note", `仮画面（詳細はSTEP ${screen.step}で実装）`));
  if (param !== null) main.append(el("p", "note", `パラメーター: ${param}`));

  const nav = el("nav", "temp-nav");
  nav.setAttribute("aria-label", "仮の画面遷移");
  nav.append(el("p", "temp-nav-title", "仮の遷移ボタン"));
  const list = el("div", "temp-nav-list");
  for (const item of TEMP_LINKS) {
    if (item.hash === hash) continue;
    list.append(link(item.label, item.hash, "btn"));
  }
  nav.append(list);
  main.append(nav);
}
