import { el, link, button } from "../dom.js";
import { attachDragReorder } from "../drag-reorder.js";
import { setCleanup } from "../screen-cleanup.js";
import * as store from "../../data/store.js";

// 画面内の一時的なUI状態（データではない）。ホームへ入るたびに初期化する。
const ui = { panel: null, sort: false, draft: "", error: "", notice: "" };
let disposeDrag = null;

function openPanel(panel, draft = "") {
  ui.panel = panel;
  ui.draft = draft;
  ui.error = "";
}

function nameForm({ label, onSave, onCancel }) {
  const form = el("form", "inline-form");
  form.noValidate = true;
  const field = el("label", "form-label", label);
  const input = el("input", "text-input");
  input.type = "text";
  input.dataset.role = "name-input";
  input.value = ui.draft;
  input.autocomplete = "off";
  input.addEventListener("input", () => {
    ui.draft = input.value;
  });
  field.append(input);
  const actions = el("div", "form-actions");
  const save = button("保存", "save");
  save.type = "submit";
  const cancel = button("キャンセル", "cancel");
  cancel.addEventListener("click", onCancel);
  actions.append(save, cancel);
  form.append(field);
  if (ui.error) {
    const err = el("p", "form-error", ui.error);
    err.dataset.role = "form-error";
    err.setAttribute("role", "alert");
    form.append(err);
  }
  form.append(actions);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    onSave(input.value);
  });
  return { form, input };
}

function build(main, rerender) {
  const groups = store.listGroups();
  let focusTarget = null;

  main.append(el("h2", "section-title", "グループ一覧"));

  const controls = el("div", "controls");
  const add = button("グループ追加", "add-group");
  add.disabled = ui.sort;
  add.addEventListener("click", () => {
    if (ui.panel?.type === "add") ui.panel = null;
    else openPanel({ type: "add" });
    rerender();
  });
  const sort = button(ui.sort ? "並び替え完了" : "並び替え", "sort-toggle");
  sort.disabled = !ui.sort && groups.length < 2;
  sort.addEventListener("click", () => {
    ui.sort = !ui.sort;
    ui.panel = null;
    rerender();
  });
  controls.append(add, sort);
  main.append(controls);

  if (ui.notice) {
    const notice = el("p", "form-error", ui.notice);
    notice.dataset.role = "store-error";
    notice.setAttribute("role", "alert");
    main.append(notice);
  }

  if (ui.sort) {
    main.append(el("p", "note", "つまみをドラッグするか、↑↓で順序を変更できます。"));
  }

  if (ui.panel?.type === "add") {
    const { form, input } = nameForm({
      label: "新しいグループ名",
      onSave: (value) => {
        const r = store.addGroup(value);
        ui.notice = "";
        if (r.ok) ui.panel = null;
        else ui.error = r.error;
        rerender();
      },
      onCancel: () => {
        ui.panel = null;
        rerender();
      },
    });
    form.dataset.role = "add-form";
    main.append(form);
    focusTarget = input;
  }

  if (groups.length === 0) {
    const empty = el("p", "empty", "グループがありません。「グループ追加」から作成できます。");
    empty.dataset.role = "empty";
    main.append(empty);
  } else {
    const list = el("ul", "group-list");
    list.dataset.role = "group-list";
    groups.forEach((g, index) => {
      const li = el("li", "group-row");
      li.dataset.id = g.id;
      const line = el("div", "group-line");

      const a = link("", `#/group/${encodeURIComponent(g.id)}`, "group-link");
      a.append(el("span", "group-name", g.name), el("span", "group-count", `手順 ${g.count}件`));
      line.append(a);

      if (ui.sort) {
        const handle = button("⋮⋮", "drag-handle", "btn drag-handle");
        handle.setAttribute("aria-label", `${g.name}をドラッグして並び替え`);
        const up = button("↑", "move-up");
        up.setAttribute("aria-label", `${g.name}を上へ`);
        up.disabled = index === 0;
        up.addEventListener("click", () => {
          const r = store.moveGroup(g.id, -1);
          ui.notice = r.ok ? "" : r.error;
          rerender();
        });
        const down = button("↓", "move-down");
        down.setAttribute("aria-label", `${g.name}を下へ`);
        down.disabled = index === groups.length - 1;
        down.addEventListener("click", () => {
          const r = store.moveGroup(g.id, 1);
          ui.notice = r.ok ? "" : r.error;
          rerender();
        });
        line.append(handle, up, down);
      } else {
        const menu = button("操作", "row-menu");
        menu.setAttribute("aria-label", `${g.name}の操作`);
        menu.setAttribute("aria-expanded", String(ui.panel?.id === g.id));
        menu.addEventListener("click", () => {
          if (ui.panel?.id === g.id) ui.panel = null;
          else openPanel({ type: "menu", id: g.id });
          rerender();
        });
        line.append(menu);
      }
      li.append(line);

      if (!ui.sort && ui.panel?.id === g.id) {
        if (ui.panel.type === "menu") {
          const row = el("div", "form-actions");
          const rename = button("名前変更", "rename");
          rename.addEventListener("click", () => {
            openPanel({ type: "rename", id: g.id }, g.name);
            rerender();
          });
          const del = button("削除", "delete");
          del.addEventListener("click", () => {
            openPanel({ type: "delete", id: g.id });
            rerender();
          });
          row.append(rename, del);
          li.append(row);
        } else if (ui.panel.type === "rename") {
          const { form, input } = nameForm({
            label: "グループ名",
            onSave: (value) => {
              const r = store.renameGroup(g.id, value);
              ui.notice = "";
              if (r.ok) ui.panel = null;
              else ui.error = r.error;
              rerender();
            },
            onCancel: () => {
              ui.panel = null;
              rerender();
            },
          });
          form.dataset.role = "rename-form";
          li.append(form);
          focusTarget = input;
        } else if (ui.panel.type === "delete") {
          const box = el("div", "confirm");
          box.dataset.role = "delete-confirm";
          box.setAttribute("role", "alertdialog");
          box.append(
            el("p", "confirm-text", `「${g.name}」を削除します。所属する手順（${g.count}件）も削除されます。よろしいですか？`),
          );
          if (ui.error) {
            const err = el("p", "form-error", ui.error);
            err.dataset.role = "form-error";
            err.setAttribute("role", "alert");
            box.append(err);
          }
          const actions = el("div", "form-actions");
          const ok = button("削除する", "confirm-delete");
          ok.addEventListener("click", () => {
            const r = store.deleteGroup(g.id);
            ui.notice = "";
            if (r.ok) {
              ui.panel = null;
              ui.error = "";
            } else ui.error = r.error;
            rerender();
          });
          const cancel = button("キャンセル", "cancel");
          cancel.addEventListener("click", () => {
            ui.panel = null;
            rerender();
          });
          actions.append(ok, cancel);
          box.append(actions);
          li.append(box);
        }
      }
      list.append(li);
    });
    main.append(list);
    if (ui.sort) {
      disposeDrag = attachDragReorder(list, {
        rowSelector: ".group-row",
        onCommit: (ids) => {
          const result = store.reorderGroups(ids);
          ui.notice = result.ok ? "" : result.error;
          rerender();
        },
      });
    }
  }

  const all = link("", "#/all", "list-link");
  all.dataset.role = "link-all";
  const allCount = el("span", "chevron", `${store.countAlgorithms()}件 ›`);
  allCount.dataset.role = "all-count";
  all.append(el("span", "", "全手順一覧"), allCount);
  const create = link("手順の新規登録", "#/new", "btn btn-wide");
  create.dataset.role = "new-algorithm";
  main.append(all, create);

  if (focusTarget) focusTarget.focus();
}

export function renderHome(main) {
  disposeDrag?.();
  disposeDrag = null;
  ui.panel = null;
  ui.sort = false;
  ui.draft = "";
  ui.error = "";
  ui.notice = "";
  const cleanup = () => {
    disposeDrag?.();
    disposeDrag = null;
  };
  setCleanup(cleanup);
  const rerender = () => {
    cleanup();
    main.replaceChildren();
    build(main, rerender);
  };
  rerender();
}
