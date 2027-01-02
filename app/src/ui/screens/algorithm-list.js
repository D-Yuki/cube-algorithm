import { el, link, button } from "../dom.js";
import { withFrom } from "../routes.js";
import { attachDragReorder } from "../drag-reorder.js";
import { setCleanup } from "../screen-cleanup.js";
import { parseCommand } from "../../core/notation.js";
import * as store from "../../data/store.js";
import { createThumbnailSvg, resolveThumbnailCached } from "../thumbnail-view.js";

// 画面内の一時的なUI状態（データではない）。一覧へ入るたびに初期化する。
const ui = { sort: "free", reorder: false, notice: "" };

const SORTS = [
  { key: "free", label: "自由順" },
  { key: "name", label: "名前順" },
  { key: "status", label: "習得状況順" },
];

// 手数は notation.js の解析結果（moveCount）のみから得る。独自の数え方はしない。
function moveCountText(command) {
  const r = parseCommand(command);
  return r.ok ? `${r.moveCount}手` : "コマンド不正";
}

function buildThumbnailRow(a, { fromPath, rerender }) {
  const li = el("li", "thumbnail-cell");
  li.dataset.id = a.id;
  const playHash = withFrom(`#/play/${encodeURIComponent(a.id)}`, fromPath);
  const image = link("", playHash, "thumbnail-image");
  image.dataset.role = "thumbnail";
  image.setAttribute("aria-label", `${a.name}を再生`);
  const placeholder = el("span", "thumbnail-placeholder", "生成中");
  image.append(placeholder);

  const name = link(a.name, playHash, "thumbnail-name");
  name.dataset.role = "algo-name";
  const statusInfo = store.STATUSES[a.status];
  const status = button(statusInfo.label, "status", `btn status-btn status-${statusInfo.key}`);
  status.setAttribute("aria-label", `${a.name}の習得状況: ${statusInfo.label}（タップで変更）`);
  status.addEventListener("click", () => {
    const result = store.cycleStatus(a.id);
    ui.notice = result.ok ? "" : result.error ?? result.errors?.general ?? "習得状況を保存できませんでした。もう一度お試しください。";
    rerender();
  });
  li.append(image, name, status);

  const group = store.getGroup(a.groupId);
  resolveThumbnailCached(group, a, store.getSettings().orientation).then((result) => {
    if (!image.isConnected) return;
    if (result.ok && result.svg) {
      image.dataset.kind = result.settings.kind;
      const svg = createThumbnailSvg(result.svg);
      if (svg) image.replaceChildren(svg);
      else image.replaceChildren(el("span", "thumbnail-placeholder", "表示できません"));
    } else if (result.ok) {
      image.replaceChildren(el("span", "thumbnail-placeholder thumbnail-none", "図なし"));
    } else {
      image.replaceChildren(el("span", "thumbnail-placeholder thumbnail-error", "表示できません"));
    }
  });
  return li;
}

function buildRow(a, { groupId, fromPath, showGroup, index, total, rerender }) {
  const li = el("li", "algo-row");
  li.dataset.id = a.id;
  if (store.getListMode() === "thumbnail") return buildThumbnailRow(a, { fromPath, rerender });
  const compact = store.getListMode() === "compact";
  if (compact && ui.reorder) li.classList.add("reorder");

  const top = el("div", "algo-top");
  const name = link(a.name, withFrom(`#/play/${encodeURIComponent(a.id)}`, fromPath), "algo-name");
  name.dataset.role = "algo-name";
  const st = store.STATUSES[a.status];
  const status = button(st.label, "status", `btn status-btn status-${st.key}`);
  status.setAttribute("aria-label", `${a.name}の習得状況: ${st.label}（タップで変更）`);
  status.addEventListener("click", () => {
    const r = store.cycleStatus(a.id);
    ui.notice = r.ok ? "" : r.error ?? r.errors?.general ?? "習得状況を保存できませんでした。もう一度お試しください。";
    rerender();
  });
  top.append(name, status);

  if (compact) {
    status.classList.add("compact-status");
    li.append(name, status);
    if (ui.reorder) {
      const handle = button("⋮⋮", "drag-handle", "btn drag-handle compact-drag-handle");
      handle.setAttribute("aria-label", `${a.name}をドラッグして並び替え`);
      for (const [label, role, delta, disabled] of [["↑", "move-up", -1, index === 0], ["↓", "move-down", 1, index === total - 1]]) {
        const b = button(label, role);
        b.setAttribute("aria-label", `${a.name}を${delta < 0 ? "上" : "下"}へ`);
        b.disabled = disabled;
        b.addEventListener("click", () => {
          const r = store.moveAlgorithm(a.id, delta, groupId);
          ui.notice = r.ok ? "" : r.error ?? r.errors?.general ?? "並び替えを保存できませんでした。もう一度お試しください。";
          rerender();
        });
        if (role === "move-up") li.append(handle);
        li.append(b);
      }
    } else {
      const edit = link("編集", withFrom(`#/edit/${encodeURIComponent(a.id)}`, fromPath), "btn compact-edit");
      edit.dataset.role = "edit";
      edit.setAttribute("aria-label", `${a.name}を編集`);
      li.append(edit);
    }
    return li;
  }

  const cmd = el("pre", "algo-command", a.command);
  cmd.dataset.role = "algo-command";

  const meta = el("div", "algo-meta");
  const count = el("span", "algo-moves", moveCountText(a.command));
  count.dataset.role = "algo-moves";
  meta.append(count);
  if (showGroup) {
    const g = el("span", "algo-group", a.groupName);
    g.dataset.role = "algo-group";
    meta.append(g);
  }
  const spacer = el("span", "spacer");
  meta.append(spacer);

  if (ui.reorder) {
    const handle = button("⋮⋮", "drag-handle", "btn drag-handle");
    handle.setAttribute("aria-label", `${a.name}をドラッグして並び替え`);
    const up = button("↑", "move-up");
    up.setAttribute("aria-label", `${a.name}を上へ`);
    up.disabled = index === 0;
    up.addEventListener("click", () => {
      const r = store.moveAlgorithm(a.id, -1, groupId);
      ui.notice = r.ok ? "" : r.error ?? r.errors?.general ?? "並び替えを保存できませんでした。もう一度お試しください。";
      rerender();
    });
    const down = button("↓", "move-down");
    down.setAttribute("aria-label", `${a.name}を下へ`);
    down.disabled = index === total - 1;
    down.addEventListener("click", () => {
      const r = store.moveAlgorithm(a.id, 1, groupId);
      ui.notice = r.ok ? "" : r.error ?? r.errors?.general ?? "並び替えを保存できませんでした。もう一度お試しください。";
      rerender();
    });
    meta.append(handle, up, down);
  } else {
    const edit = link("編集", withFrom(`#/edit/${encodeURIComponent(a.id)}`, fromPath), "btn");
    edit.dataset.role = "edit";
    edit.setAttribute("aria-label", `${a.name}を編集`);
    meta.append(edit);
  }

  li.append(top, cmd, meta);
  return li;
}

function build(main, { groupId, fromPath, summaryLabel, newHash, showGroup }, rerender, setDragCleanup) {
  const list = store.listAlgorithms({ groupId, sort: ui.sort });

  const summary = el("p", "summary", `${summaryLabel} ${list.length}件`);
  summary.dataset.role = "summary";
  main.append(summary);

  const controls = el("div", "controls");
  const add = link("新規登録", newHash, "btn");
  add.dataset.role = "add-algorithm";
  controls.append(add);
  if (store.getListMode() !== "thumbnail") {
    const reorder = button(ui.reorder ? "並び替え完了" : "並び替え", "reorder-toggle");
    reorder.disabled = ui.sort !== "free" || (!ui.reorder && list.length < 2);
    reorder.addEventListener("click", () => {
      ui.reorder = !ui.reorder;
      rerender();
    });
    controls.append(reorder);
  }
  main.append(controls);

  if (ui.notice) {
    const notice = el("p", "form-error", ui.notice);
    notice.dataset.role = "store-error";
    notice.setAttribute("role", "alert");
    main.append(notice);
  }

  const modeBar = el("div", "mode-bar");
  modeBar.setAttribute("role", "group");
  modeBar.setAttribute("aria-label", "表示モード");
  for (const [key, label] of [["compact", "簡易表示"], ["detail", "詳細表示"], ["thumbnail", "図示一覧"]]) {
    const b = button(label, `mode-${key}`, "btn sort-btn");
    b.setAttribute("aria-pressed", String(store.getListMode() === key));
    b.addEventListener("click", () => {
      const result = store.setListMode(key);
      ui.notice = result.ok ? "" : result.error ?? "表示モードを保存できませんでした。もう一度お試しください。";
      ui.reorder = false;
      rerender();
    });
    modeBar.append(b);
  }

  const sortBar = el("div", "sort-bar");
  sortBar.setAttribute("role", "group");
  sortBar.setAttribute("aria-label", "並び順");
  for (const s of SORTS) {
    const b = button(s.label, `sort-${s.key}`, "btn sort-btn");
    b.setAttribute("aria-pressed", String(ui.sort === s.key));
    b.addEventListener("click", () => {
      ui.sort = s.key;
      if (s.key !== "free") ui.reorder = false;
      rerender();
    });
    sortBar.append(b);
  }
  main.append(sortBar);
  main.append(modeBar);

  if (ui.reorder && store.getListMode() !== "thumbnail") {
    main.append(el("p", "note", "つまみをドラッグするか、↑↓で順序を変更できます（自由順のみ）。"));
  } else if (ui.sort !== "free") {
    main.append(el("p", "note", "名前順・習得状況順では並び替えできません（自由順の並びは保持されます）。"));
  }

  if (list.length === 0) {
    const empty = el("p", "empty", "手順がありません。「新規登録」から追加できます。");
    empty.dataset.role = "empty";
    main.append(empty);
    return;
  }

  const listMode = store.getListMode();
  const listClass = listMode === "compact" ? "algo-list compact" : listMode === "thumbnail" ? "algo-list thumbnail-list" : "algo-list";
  const ul = el("ul", listClass);
  ul.dataset.role = "algo-list";
  list.forEach((a, index) => {
    ul.append(buildRow(a, { groupId, fromPath, showGroup, index, total: list.length, rerender }));
  });
  main.append(ul);
  if (ui.reorder) {
    setDragCleanup(attachDragReorder(ul, {
      rowSelector: ".algo-row",
      onCommit: (ids) => {
        const result = store.reorderAlgorithms(ids, groupId);
        ui.notice = result.ok ? "" : result.error ?? result.errors?.general ?? "並び替えを保存できませんでした。もう一度お試しください。";
        rerender();
      },
    }));
  }
}

function mount(main, options) {
  let disposeDrag = null;
  ui.sort = "free";
  ui.reorder = false;
  ui.notice = "";
  const cleanup = () => {
    disposeDrag?.();
    disposeDrag = null;
  };
  setCleanup(cleanup);
  const rerender = () => {
    cleanup();
    main.replaceChildren();
    build(main, options, rerender, (dispose) => { disposeDrag = dispose; });
  };
  build(main, options, rerender, (dispose) => { disposeDrag = dispose; });
}

// 戻り値は画面タイトル
export function renderGroupList(main, groupId) {
  const group = store.getGroup(groupId);
  if (!group) {
    const home = link("ホームへ", "#/", "btn");
    home.dataset.role = "to-home";
    main.append(el("p", "note", "指定されたグループは存在しません（削除された可能性があります）。"), home);
    return "グループが見つかりません";
  }
  const fromPath = `/group/${encodeURIComponent(group.id)}`;
  mount(main, {
    groupId: group.id,
    fromPath,
    summaryLabel: "所属手順",
    newHash: withFrom("#/new", fromPath, { group: group.id }),
    showGroup: false,
  });
  return group.name;
}

export function renderAllList(main) {
  mount(main, {
    groupId: null,
    fromPath: "/all",
    summaryLabel: "全手順",
    newHash: withFrom("#/new", "/all"),
    showGroup: true,
  });
  return "全手順";
}
