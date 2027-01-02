import { el, link, button } from "../dom.js";
import * as store from "../../data/store.js";
import { canonicalizeCommandAliases } from "../../core/notation.js";
import { setGuard, clearGuard } from "../nav-guard.js";
import { resolveRoute, safeThumbnailReturn } from "../routes.js";
import { createCommandKeyboard, describeCommand } from "../command-keyboard.js";

// ===== コピー =====
// Clipboard API は https / localhost などの安全なコンテキストでのみ使える。LAN経由のHTTPでは
// document.execCommand("copy") にフォールバックし、それも失敗した場合は失敗として扱う。
export async function copyText(text) {
  const copyValue = canonicalizeCommandAliases(text);
  if (copyValue.trim() === "") return { ok: false, message: "コピーするコマンドがありません。" };
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(copyValue);
      return { ok: true, message: "コピーしました。" };
    } catch {
      // フォールバックへ
    }
  }
  let ok = false;
  const ta = document.createElement("textarea");
  try {
    ta.value = copyValue;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, copyValue.length);
    ok = document.execCommand("copy") === true;
  } catch {
    ok = false;
  } finally {
    ta.remove();
  }
  return ok
    ? { ok: true, message: "コピーしました。" }
    : { ok: false, message: "コピーに失敗しました。コマンド欄の文字を長押しして手動でコピーしてください。" };
}

// ===== フォームの下書き =====
// 保存するまで仮データ本体は変更しない。初期状態設定へ移動して戻る間だけ resume で下書きを保持する。
let session = null; // { key, draft, snapshot, resume }

export function clearSession() {
  session = null;
}

export function markResume() {
  if (session) session.resume = true;
}

// 初期状態設定画面が下書きを読み書きするための取得口。id は編集中の手順ID、新規登録中は "new"。
export function getFormSession(id) {
  const key = id === "new" ? "new" : `edit:${id}`;
  return session && session.key === key ? session : null;
}

function makeSession(key, editId, query) {
  let draft;
  if (editId !== null) {
    const a = store.getAlgorithm(editId);
    draft = { name: a.name, groupId: a.groupId, command: a.command, comment: a.comment, status: a.status, initial: a.initial, thumbnail: a.thumbnail };
  } else {
    const g = query.get("group");
    draft = {
      name: "",
      groupId: g && store.getGroup(g) ? g : "",
      command: "",
      comment: "",
      status: 0,
      initial: store.newInitialState(), // 新規登録の初期値は自動生成
      thumbnail: null,
    };
  }
  return { key, draft, snapshot: JSON.stringify(draft), resume: false };
}

const isDirty = () => !!session && JSON.stringify(session.draft) !== session.snapshot;

// 初期状態設定画面から、登録・編集フォームの下書きに未保存の変更があるかを確認する。
export const isFormDirty = isDirty;

function field(labelText, control, role) {
  const wrap = el("div", "field");
  const label = el("label", "field-label", labelText);
  label.append(control);
  const err = el("p", "field-error");
  err.dataset.role = `error-${role}`;
  err.hidden = true;
  err.setAttribute("role", "alert");
  wrap.append(label, err);
  return { wrap, err };
}

const showError = (errEl, message) => {
  errEl.textContent = message ?? "";
  errEl.hidden = !message;
};

// mode: "new" | "edit"。backHash: 保存・キャンセル後の戻り先。
export function renderAlgorithmForm(main, { mode, id, query, backHash }) {
  const editId = mode === "edit" ? id : null;

  if (mode === "edit" && !store.getAlgorithm(id)) {
    clearSession();
    const to = link("全手順へ", "#/all", "btn");
    to.dataset.role = "to-all";
    main.append(el("p", "note", "指定された手順は存在しません（削除された可能性があります）。"), to);
    return;
  }
  if (store.listGroups().length === 0) {
    clearSession();
    const home = link("ホームへ", "#/", "btn");
    home.dataset.role = "to-home";
    const msg = el("p", "note", "手順を登録するには、先にグループの作成が必要です。ホームでグループを追加してください。");
    msg.dataset.role = "no-group";
    main.append(msg, home);
    return;
  }

  const key = mode === "edit" ? `edit:${id}` : "new";
  if (!(session && session.key === key && session.resume)) session = makeSession(key, editId, query);
  session.resume = false;
  const draft = session.draft;
  const formHash = window.location.hash;

  // 離脱確認
  const leave = el("div", "confirm");
  leave.dataset.role = "leave-confirm";
  leave.setAttribute("role", "alertdialog");
  leave.hidden = true;
  const leaveText = el("p", "confirm-text", "未保存の変更があります。破棄して移動しますか？");
  const leaveActions = el("div", "form-actions");
  const discard = button("破棄して移動", "discard");
  const keep = button("編集を続ける", "keep-editing");
  leaveActions.append(discard, keep);
  leave.append(leaveText, leaveActions);
  let pendingDest = backHash;
  const leaveTo = (dest) => {
    session = null;
    clearGuard();
    window.location.hash = dest;
  };
  discard.addEventListener("click", () => leaveTo(pendingDest));
  keep.addEventListener("click", () => {
    leave.hidden = true;
  });
  const requestLeave = (dest) => {
    if (!isDirty()) {
      leaveTo(dest);
      return;
    }
    pendingDest = dest;
    leave.hidden = false;
    leave.scrollIntoView({ block: "nearest" });
  };
  setGuard({
    isDirty,
    allow: (hash) => {
      if (hash.startsWith("#/initial/") || hash === formHash) return true;
      const route = resolveRoute(hash);
      return route?.screen.name === "thumbnail" && safeThumbnailReturn(route.param, route.query.get("ret")) === formHash;
    },
    onBlocked: requestLeave,
  });

  // 手順名
  const nameInput = el("input", "text-input");
  nameInput.type = "text";
  nameInput.dataset.role = "name";
  nameInput.autocomplete = "off";
  nameInput.value = draft.name;
  const nameF = field("手順名", nameInput, "name");
  nameInput.addEventListener("input", () => {
    draft.name = nameInput.value;
    showError(nameF.err, "");
  });

  // 所属グループ
  const groupSel = el("select", "text-input");
  groupSel.dataset.role = "group";
  const groups = store.listGroups();
  if (!groups.some((g) => g.id === draft.groupId)) draft.groupId = "";
  const ph = el("option", "", "選択してください");
  ph.value = "";
  groupSel.append(ph);
  for (const g of groups) {
    const o = el("option", "", g.name);
    o.value = g.id;
    groupSel.append(o);
  }
  groupSel.value = draft.groupId;
  const groupF = field("所属グループ", groupSel, "group");
  groupSel.addEventListener("change", () => {
    draft.groupId = groupSel.value;
    showError(groupF.err, "");
  });

  // コマンド
  const cmdArea = el("textarea", "text-input command-input");
  cmdArea.dataset.role = "command";
  cmdArea.rows = 4;
  cmdArea.value = draft.command;
  cmdArea.spellcheck = false;
  cmdArea.autocapitalize = "off";
  cmdArea.setAttribute("autocorrect", "off");
  cmdArea.setAttribute("autocomplete", "off");
  const cmdF = field("コマンド", cmdArea, "command");

  const copyRow = el("div", "copy-row");
  const copyBtn = button("コピー", "copy");
  const copyResult = el("span", "copy-result");
  copyResult.dataset.role = "copy-result";
  copyResult.setAttribute("role", "status");
  copyRow.append(copyBtn, copyResult);
  copyBtn.addEventListener("click", async () => {
    copyResult.textContent = "";
    const selectionStart = cmdArea.selectionStart;
    const selectionEnd = cmdArea.selectionEnd;
    const selectionDirection = cmdArea.selectionDirection;
    const restoreFocus = document.activeElement === cmdArea;
    const r = await copyText(cmdArea.value);
    if (cmdArea.isConnected) {
      cmdArea.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      if (restoreFocus) cmdArea.focus({ preventScroll: true });
    }
    copyResult.textContent = r.message;
    copyResult.dataset.state = r.ok ? "ok" : "ng";
  });

  const check = el("p", "cmd-check");
  check.dataset.role = "check";

  // 専用コマンドキーボード
  const keyboard = createCommandKeyboard({
    textarea: cmdArea,
    getText: () => draft.command,
    onTextChange: (value) => {
      draft.command = value;
      showError(cmdF.err, "");
      update();
    },
  });
  const kb = keyboard.element;

  function update() {
    const d = describeCommand(draft.command);
    check.textContent = d.text;
    check.dataset.state = d.state;
    keyboard.refresh(draft.command);
  }
  const syncCommand = () => {
    draft.command = cmdArea.value;
    showError(cmdF.err, "");
    update();
  };
  cmdArea.addEventListener("input", syncCommand);
  cmdArea.addEventListener("compositionend", syncCommand);

  // コメント
  const commentArea = el("textarea", "text-input");
  commentArea.dataset.role = "comment";
  commentArea.rows = 3;
  commentArea.value = draft.comment;
  const commentF = field("コメント（任意）", commentArea, "comment");
  commentArea.addEventListener("input", () => {
    draft.comment = commentArea.value;
  });

  // 習得状況
  const statusBtn = button("", "status", "btn status-btn");
  const paintStatus = () => {
    const st = store.STATUSES[draft.status];
    statusBtn.textContent = st.label;
    statusBtn.className = `btn status-btn status-${st.key}`;
    statusBtn.setAttribute("aria-label", `習得状況: ${st.label}（タップで変更）`);
  };
  paintStatus();
  statusBtn.addEventListener("click", () => {
    draft.status = (draft.status + 1) % store.STATUSES.length;
    paintStatus();
  });
  const statusRow = el("div", "field");
  statusRow.append(el("span", "field-label", "習得状況"), statusBtn);

  // 初期状態設定
  const initRow = el("div", "field initial-row");
  initRow.append(el("span", "field-label", "初期状態"));
  const modeLabel = store.INITIAL_MODES.find((m) => m.key === draft.initial.mode)?.label ?? "";
  const modeText = el("span", "initial-mode", modeLabel);
  modeText.dataset.role = "initial-mode";
  const target = editId ?? "new"; // 新規登録中は保存済みIDが無いので "new" を渡す（手順IDとしては扱わない）
  const initLink = link("設定", `#/initial/${encodeURIComponent(target)}?ret=${encodeURIComponent(formHash.replace(/^#/, ""))}`, "btn");
  initLink.dataset.role = "initial-link";
  initLink.addEventListener("click", markResume);
  initRow.append(modeText, initLink);
  const thumbnailRow = el("div", "field thumbnail-form-row");
  thumbnailRow.append(el("span", "field-label", "サムネイル"));
  const thumbnailLink = link("サムネイルの設定", `#/thumbnail/${encodeURIComponent(target)}?ret=${encodeURIComponent(formHash.replace(/^#/, ""))}`, "btn");
  thumbnailLink.dataset.role = "thumbnail-settings-link";
  thumbnailLink.addEventListener("click", markResume);
  thumbnailRow.append(thumbnailLink);
  const initErr = el("p", "field-error");
  initErr.dataset.role = "error-initial";
  initErr.hidden = true;
  initErr.setAttribute("role", "alert");
  const storeErr = el("p", "form-error");
  storeErr.dataset.role = "store-error";
  storeErr.hidden = true;
  storeErr.setAttribute("role", "alert");

  // 保存・キャンセル・削除
  const actions = el("div", "form-actions form-main-actions");
  const save = button("保存", "save", "btn btn-primary");
  const cancel = button("キャンセル", "cancel");
  actions.append(save, cancel);
  cancel.addEventListener("click", () => requestLeave(backHash));
  save.addEventListener("click", () => {
    storeErr.textContent = "";
    storeErr.hidden = true;
    const v = store.validateAlgorithm(draft, editId);
    showError(nameF.err, v.errors.name);
    showError(groupF.err, v.errors.group);
    showError(cmdF.err, v.errors.command);
    showError(initErr, v.errors.initial);
    if (!v.ok) return;
    const r = editId === null ? store.addAlgorithm(draft) : store.updateAlgorithm(editId, draft);
    if (!r.ok) {
      showError(nameF.err, r.errors?.name);
      storeErr.textContent = r.error ?? "保存できませんでした。変更は反映されていません。もう一度お試しください。";
      storeErr.hidden = false;
      return;
    }
    leaveTo(backHash);
  });

  main.append(leave, nameF.wrap, groupF.wrap, cmdF.wrap, copyRow, check, kb, commentF.wrap, statusRow, initRow, thumbnailRow, initErr, storeErr, actions);

  if (editId !== null) {
    const delWrap = el("div", "field");
    const del = button("削除", "delete");
    const confirm = el("div", "confirm");
    confirm.dataset.role = "delete-confirm";
    confirm.setAttribute("role", "alertdialog");
    confirm.hidden = true;
    const original = store.getAlgorithm(editId);
    confirm.append(el("p", "confirm-text", `「${original.name}」を削除します。よろしいですか？`));
    const deleteErr = el("p", "form-error");
    deleteErr.dataset.role = "delete-error";
    deleteErr.hidden = true;
    deleteErr.setAttribute("role", "alert");
    const ca = el("div", "form-actions");
    const ok = button("削除する", "confirm-delete");
    const no = button("キャンセル", "cancel-delete");
    ca.append(ok, no);
    confirm.append(deleteErr, ca);
    del.addEventListener("click", () => {
      confirm.hidden = false;
    });
    no.addEventListener("click", () => {
      confirm.hidden = true;
    });
    ok.addEventListener("click", () => {
      const r = store.deleteAlgorithm(editId);
      if (!r.ok) {
        deleteErr.textContent = r.error ?? r.errors?.general ?? "削除を保存できませんでした。もう一度お試しください。";
        deleteErr.hidden = false;
        return;
      }
      leaveTo(backHash);
    });
    delWrap.append(del, confirm);
    main.append(delWrap);
  }

  update();
}
