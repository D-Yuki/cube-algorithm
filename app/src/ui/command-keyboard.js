import { el } from "./dom.js";
import { parseCommand, SYMBOL_GROUPS } from "../core/notation.js";
import {
  deleteAtSelection,
  findEditableMove,
  insertNewlineAtSelection,
  insertSymbolAtSelection,
  toggleModifierAtSelection,
} from "../core/command-edit.js";

// 専用コマンドキーボードと入力チェック表示の共通処理（STEP 6-1〜6-4）。
const SYMBOLS = new Set(SYMBOL_GROUPS.flatMap((g) => g.symbols));

// 回転記号を追加する。直前が空白・改行以外なら区切りの半角空白を挿入する。
export function appendSymbol(cmd, symbol) {
  return insertSymbolAtSelection(cmd, symbol).value;
}

// 修飾記号（' または 2）は、カーソル位置の1手に対して切り替える。
export function canAppendModifier(cmd) {
  return findEditableMove(cmd, cmd.length) !== null;
}

export function appendModifier(cmd, modifier) {
  return toggleModifierAtSelection(cmd, modifier).value;
}

export function appendNewline(cmd, selectionStart = cmd.length, selectionEnd = selectionStart) {
  return insertNewlineAtSelection(cmd, selectionStart, selectionEnd).value;
}

// カーソル位置の1手または選択範囲を削除する。
export function deleteLastMove(cmd) {
  return deleteAtSelection(cmd).value;
}

// 入力チェック結果の表示文を作る。empty は空欄のときの文言。
export function describeCommand(text, emptyMessage = "コマンドが未入力です") {
  const r = parseCommand(text);
  if (text.trim() === "") return { state: "empty", ok: true, text: `手数 0手 ／ ${emptyMessage}` };
  if (r.ok) return { state: "ok", ok: true, text: `手数 ${r.moveCount}手 ／ 入力チェック: 問題なし` };
  const e = r.errors[0];
  return {
    state: "error",
    ok: false,
    text: `手数 ${r.moveCount}手 ／ 入力エラー ${r.errors.length}件: ${e.line}行${e.column}文字目「${e.char}」${e.message}`,
  };
}

// 専用コマンドキーボード（22ボタン: R L F U D B / r l f u d b / M E S x y z / ' 2 改行 削除）。
// 各textareaと下書きの更新処理を受け取り、refresh(text) で修飾キーの状態を更新する。
export function createCommandKeyboard({ textarea, getText, onTextChange }) {
  const kb = el("div", "kbd");
  kb.dataset.role = "keyboard";
  textarea.setAttribute("inputmode", "none");
  textarea.addEventListener("pointerdown", () => textarea.removeAttribute("inputmode"));
  let lastSelection = { start: textarea.value.length, end: textarea.value.length };
  let composing = false;
  const buttons = [];
  const currentSelection = () => document.activeElement === textarea
    ? { start: textarea.selectionStart, end: textarea.selectionEnd }
    : lastSelection;
  const refreshModifierKeys = (text = getText()) => {
    const range = currentSelection();
    const canModify = findEditableMove(text, range.start, range.end) !== null;
    for (const key of buttons) if (key.extra === "modifier") key.b.disabled = !canModify;
  };
  const rememberSelection = () => {
    lastSelection = { start: textarea.selectionStart, end: textarea.selectionEnd };
    refreshModifierKeys();
  };
  for (const eventName of ["click", "focus", "input", "keyup", "pointerup", "select", "blur"]) {
    textarea.addEventListener(eventName, rememberSelection);
  }
  textarea.addEventListener("compositionstart", () => {
    composing = true;
  });
  textarea.addEventListener("compositionend", () => {
    composing = false;
    rememberSelection();
  });
  textarea.addEventListener("beforeinput", (event) => {
    if (event.isComposing || event.inputType === "insertCompositionText") composing = true;
  });

  const applyKey = (fn, symbol, keyId) => {
    if (composing || textarea.isComposing) return;
    const text = getText();
    const range = currentSelection();
    let result;
    if (symbol) result = insertSymbolAtSelection(text, symbol, range.start, range.end);
    else if (keyId === "delete") result = deleteAtSelection(text, range.start, range.end);
    else if (keyId === "prime" || keyId === "2") result = toggleModifierAtSelection(text, keyId === "prime" ? "'" : "2", range.start, range.end);
    else if (keyId === "newline") result = insertNewlineAtSelection(text, range.start, range.end);
    else {
      const value = fn(text);
      result = { value, selectionStart: value.length, selectionEnd: value.length };
    }
    if (result.value === text) return;
    textarea.value = result.value;
    textarea.setSelectionRange(result.selectionStart, result.selectionEnd);
    lastSelection = { start: result.selectionStart, end: result.selectionEnd };
    onTextChange(result.value);
  };

  // 入力欄のフォーカスを奪うと、スマホの通常キーボードが閉じて画面が動く。
  kb.addEventListener("mousedown", (e) => e.preventDefault());
  kb.addEventListener("pointerdown", (e) => {
    textarea.setAttribute("inputmode", "none");
    e.preventDefault();
  });
  const addKey = (row, label, keyId, aria, fn, extra, symbol = null) => {
    const b = el("button", "btn kbd-btn", label);
    b.type = "button";
    b.dataset.role = "key";
    b.dataset.key = keyId;
    b.setAttribute("aria-label", aria);
    b.addEventListener("click", () => applyKey(fn, symbol, keyId));
    row.append(b);
    buttons.push({ b, extra });
  };
  const rows = [
    ["R", "L", "F", "U", "D", "B"],
    ["r", "l", "f", "u", "d", "b"],
    ["M", "E", "S", "x", "y", "z"],
  ];
  for (const symbols of rows) {
    const row = el("div", "kbd-row");
    for (const s of symbols) addKey(row, s, s, `${s} を追加`, (c) => appendSymbol(c, s), null, s);
    kb.append(row);
  }
  const last = el("div", "kbd-row kbd-row-aux");
  addKey(last, "'", "prime", "逆回転（'）を追加", (c) => appendModifier(c, "'"), "modifier");
  addKey(last, "2", "2", "180度回転（2）を追加", (c) => appendModifier(c, "2"), "modifier");
  addKey(last, "改行", "newline", "改行を追加", appendNewline);
  addKey(last, "削除", "delete", "カーソル位置の1手または選択範囲を削除", deleteLastMove);
  kb.append(last);
  return {
    element: kb,
    refresh(text) {
      refreshModifierKeys(text);
    },
  };
}
