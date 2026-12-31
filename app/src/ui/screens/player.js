import { el, link, button } from "../dom.js";
import { parseCommand } from "../../core/notation.js";
import { createPlaybackEngine } from "../../core/playback.js";
import * as store from "../../data/store.js";
import { setCleanup } from "../screen-cleanup.js";

// 初期状態は選択方式・登録設定・初期方向から再生engineが生成する。

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
export const START_METHODS = [
  { key: "solved-start", label: "完成状態から開始" },
  { key: "solved-end", label: "完成状態で終了" },
  { key: "registered", label: "登録済みの初期状態から開始" },
];

// 現在の1手を強調表示できる構造: 原文は textContent のまま保持し、手に当たる部分だけ span で包む。
// span の data-source-index は parseCommand の moves の添字（STEP 7 で再生位置と同期する）。
export function renderCommandView(target, command) {
  const parsed = parseCommand(command);
  target.textContent = "";
  let cursor = 0;
  for (const [i, move] of parsed.moves.entries()) {
    if (move.index > cursor) target.append(document.createTextNode(command.slice(cursor, move.index)));
    const span = el("span", "move-token", command.slice(move.index, move.index + move.text.length));
    span.dataset.sourceIndex = String(i);
    target.append(span);
    cursor = move.index + move.text.length;
  }
  if (cursor < command.length) target.append(document.createTextNode(command.slice(cursor)));
  return parsed;
}

function notFound(main) {
  const to = link("全手順へ", "#/all", "btn");
  to.dataset.role = "to-all";
  main.append(el("p", "note", "指定された手順は存在しません（削除された可能性があります）。"), to);
  return "手順が見つかりません";
}

function playButton(role, icon, label, aria) {
  const b = el("button", "btn play-btn");
  b.type = "button";
  b.dataset.role = role;
  b.disabled = true;
  b.setAttribute("aria-label", aria);
  const i = el("span", "play-icon", icon);
  i.setAttribute("aria-hidden", "true");
  const t = el("span", "play-label", label);
  b.append(i, t);
  return b;
}

// 再生と一時停止は同じボタンで切り替える。STEP 7 で再生状態に応じて呼び出す。
function paintPlayPause(b, playing) {
  b.dataset.playing = String(playing);
  b.querySelector(".play-icon").textContent = playing ? "⏸" : "▶";
  b.querySelector(".play-label").textContent = playing ? "一時停止" : "再生";
  b.setAttribute("aria-label", playing ? "一時停止" : "再生");
}

function paintToggle(b, labelText, on) {
  b.setAttribute("aria-checked", String(on));
  b.textContent = `${labelText}: ${on ? "ON" : "OFF"}`;
}

function section(titleText) {
  const s = el("section", "play-section");
  if (titleText) s.append(el("h2", "section-title", titleText));
  return s;
}

function toggleSwitch(role, labelText, onChange) {
  const b = el("button", "btn toggle-btn");
  b.type = "button";
  b.dataset.role = role;
  b.setAttribute("role", "switch");
  const paint = (on) => {
    b.setAttribute("aria-checked", String(on));
    b.textContent = `${labelText}: ${on ? "ON" : "OFF"}`;
  };
  paint(false);
  b.addEventListener("click", () => {
    const next = b.getAttribute("aria-checked") !== "true";
    paint(next);
    onChange(next);
  });
  return b;
}

// 戻り値は画面タイトル（手順名）
export function renderPlayer(main, id) {
  const algo = store.getAlgorithm(id);
  if (!algo) return notFound(main);
  const group = store.getGroup(algo.groupId);
  const parsed = parseCommand(algo.command);

  let playbackReady = false;
  let selectedStartMethod = "registered";

  // 2. 所属グループ名・手数・習得状況
  const meta = el("div", "play-meta");
  const groupName = el("span", "play-group", group?.name ?? "");
  groupName.dataset.role = "group-name";
  const moves = el("span", "play-moves", parsed.ok ? `${parsed.moveCount}手` : "コマンド不正");
  moves.dataset.role = "move-count";
  const status = el("button", "btn status-btn");
  status.type = "button";
  status.dataset.role = "status";
  const statusError = el("p", "form-error");
  statusError.dataset.role = "status-error";
  statusError.hidden = true;
  statusError.setAttribute("role", "alert");
  const paintStatus = () => {
    const st = store.STATUSES[store.getAlgorithm(id).status];
    status.textContent = st.label;
    status.className = `btn status-btn status-${st.key}`;
    status.setAttribute("aria-label", `${algo.name}の習得状況: ${st.label}（タップで変更）`);
  };
  paintStatus();
  status.addEventListener("click", () => {
    const r = store.cycleStatus(id);
    if (r.ok) {
      statusError.hidden = true;
      statusError.textContent = "";
      paintStatus();
    } else {
      statusError.textContent = r.error ?? r.errors?.general ?? "習得状況を保存できませんでした。もう一度お試しください。";
      statusError.hidden = false;
    }
  });
  meta.append(groupName, moves, status);

  // 3. 3Dキューブ表示領域
  const stage = el("div", "cube-stage");
  stage.dataset.role = "cube-stage";
  const stageStatus = el("p", "cube-status", "3D表示を読み込み中…");
  stageStatus.dataset.role = "cube-status";
  stageStatus.dataset.state = "loading";
  stageStatus.setAttribute("role", "status");
  stage.append(stageStatus);

  // 4. 視点リセット
  const settings = store.getSettings();
  const playback = createPlaybackEngine(stage);
  const resetViewBtn = button("視点リセット", "reset-view");
  resetViewBtn.disabled = true; // 3D表示の準備ができるまで無効
  resetViewBtn.addEventListener("click", () => playback.resetView());
  const viewRow = el("div", "play-row");
  viewRow.append(resetViewBtn);

  setCleanup(() => playback.dispose());
  if (!parsed.ok || parsed.moveCount === 0) {
    stageStatus.dataset.state = "error";
    stageStatus.textContent = parsed.ok ? "コマンドが空のため3D表示できません。" : "コマンドが不正なため3D表示できません。登録コマンドを修正してください。";
  } else {
    playback
      .load(algo.command, { initial: algo.initial, orientation: settings.orientation, startMethod: "registered" })
      .then((result) => {
        if (result.stale || !stage.isConnected) return;
        if (!result.ok) {
          stageStatus.dataset.state = "error";
          stageStatus.textContent = result.error ?? "再生エンジンを初期化できませんでした。ページを再読み込みしてください。";
          return;
        }
        stageStatus.hidden = true;
        stageStatus.dataset.state = "ready";
        playbackReady = true;
        resetViewBtn.disabled = false;
        renderPlayback(playback.state());
      })
      .catch(() => {
        if (!stage.isConnected) return;
        playback.dispose();
        playbackReady = false;
        stageStatus.hidden = false;
        stageStatus.dataset.state = "error";
        stageStatus.textContent = "再生エンジンを初期化できませんでした。ページを再読み込みしてください。";
        renderPlayback(playback.state());
      });
  }

  // 5. コマンドと現在の再生位置
  const cmdSec = section("コマンド");
  const position = el("p", "play-position", `現在位置: 0 / ${parsed.moveCount} 手`);
  position.dataset.role = "position";
  const cmd = el("pre", "play-command");
  cmd.dataset.role = "command";
  renderCommandView(cmd, algo.command);
  cmdSec.append(position, cmd);

  // 6. 再生操作
  const ctrlSec = section();
  const controls = el("div", "play-controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "再生操作");
  const back = playButton("step-back", "|◀", "1手戻る", "1手戻る");
  const playPause = playButton("play-pause", "▶", "再生", "再生");
  paintPlayPause(playPause, false);
  const forward = playButton("step-forward", "▶|", "1手進む", "1手進む");
  const reset = playButton("play-reset", "↺", "リセット", "リセット");
  controls.append(back, playPause, forward, reset);
    const startNote = el("p", "note", "開始状態は完成状態です。");
  startNote.dataset.role = "start-method-note";
  ctrlSec.append(controls, startNote);

  // 7. 再生速度
  const speedSec = section("再生速度");
  const speeds = el("div", "play-speeds");
  speeds.setAttribute("role", "group");
  speeds.setAttribute("aria-label", "再生速度");
  const speedBtns = [];
  for (const v of SPEEDS) {
    const b = button(`${v}倍`, `speed-${v}`, "btn speed-btn");
    b.dataset.speed = String(v);
    b.disabled = true;
    b.addEventListener("click", () => playback.setSpeed(v));
    speedBtns.push({ b, v });
    speeds.append(b);
  }
  speedSec.append(speeds);

  // 8・9. 繰り返し再生・逆手順再生（ON/OFFの選択のみ。原文は変更しない）
  const optSec = section();
  const opts = el("div", "play-options");
  const loopBtn = toggleSwitch("loop", "繰り返し再生", (on) => playback.setLoop(on));
  const reverseBtn = toggleSwitch("reverse", "逆手順再生", async (on) => {
    try {
      const result = await playback.setReverse(on);
      if (!result.ok && !result.stale) paintToggle(reverseBtn, "逆手順再生", playback.state().reverse);
    } catch {
      paintToggle(reverseBtn, "逆手順再生", playback.state().reverse);
    }
  });
  loopBtn.disabled = true;
  reverseBtn.disabled = true;
  opts.append(
    loopBtn,
    reverseBtn,
  );
  optSec.append(opts);

  // 10. 開始方法
  const startSec = section("開始方法");
  const startGroup = el("div", "play-start");
  startGroup.setAttribute("role", "radiogroup");
  startGroup.setAttribute("aria-label", "開始方法");
  const initialMethod = store.INITIAL_MODES.find((m) => m.key === algo.initial.mode)?.label ?? "";
  const startInputs = [];
  for (const m of START_METHODS) {
    const label = el("label", "start-option");
    const input = el("input");
    input.type = "radio";
    input.name = "start-method";
    input.value = m.key;
    input.dataset.role = `start-${m.key}`;
    input.disabled = true;
    input.checked = m.key === "registered";
    const text = el("span", "start-text", m.key === "registered" ? `${m.label}（設定方式: ${initialMethod}）` : m.label);
    label.append(input, text);
    startGroup.append(label);
    startInputs.push({ input, method: m.key });
  }
  startSec.append(startGroup);

  const controlButtons = [back, playPause, forward, reset];
  function renderPlayback(state) {
    const activeStartMethod = state.loaded ? state.startMethod : selectedStartMethod;
    position.textContent = `現在位置: ${state.started} / ${state.total} 手`;
    controls.dataset.loopCount = String(state.loopCount);
    controls.dataset.playing = String(state.playing);
    for (const token of cmd.querySelectorAll(".move-token")) {
      const current = Number(token.dataset.sourceIndex) === state.sourceIndex;
      token.classList.toggle("current", current);
      token.classList.toggle("moving", current && state.midMove);
    }
    paintPlayPause(playPause, state.playing);
    for (const control of controlButtons) control.disabled = !playbackReady || !state.loaded;
    for (const { b, v } of speedBtns) {
      b.disabled = !playbackReady || !state.loaded;
      b.setAttribute("aria-pressed", String(v === state.speed));
    }
    loopBtn.disabled = !playbackReady || !state.loaded;
    reverseBtn.disabled = !playbackReady || !state.loaded;
    for (const { input, method } of startInputs) {
      input.disabled = !playbackReady || !state.loaded;
      input.checked = activeStartMethod === method;
    }
    startNote.textContent = state.setupError
      ? `開始状態を生成できません: ${state.setupError}`
      : activeStartMethod === "solved-start"
        ? "設定した初期方向の完成状態から開始します。"
        : activeStartMethod === "solved-end"
          ? "実際に再生する手順の後に完成状態となるよう初期状態を生成します。"
          : `登録済みの初期状態から開始します（設定方式: ${initialMethod}）。`;
    paintToggle(loopBtn, "繰り返し再生", state.loop);
    paintToggle(reverseBtn, "逆手順再生", state.reverse);
  }

  playback.subscribe(renderPlayback);
  main.append(meta, statusError, stage, viewRow, cmdSec, ctrlSec, speedSec, optSec, startSec);
  renderPlayback(playback.state());
  playPause.addEventListener("click", () => playback.state().playing ? playback.pause() : playback.play());
  back.addEventListener("click", () => playback.stepBack());
  forward.addEventListener("click", () => playback.stepForward());
  reset.addEventListener("click", () => playback.reset());
  startInputs.forEach(({ input, method }) => input.addEventListener("change", async () => {
    if (!input.checked) return;
    selectedStartMethod = method;
    await playback.setStartMethod(method);
  }));
  return algo.name;
}
