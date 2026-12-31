// STEP 3-4: 再生制御の UI。検証用に STEP 3-3 とは別のプレイヤーを使う。
import { TwistyPlayer } from "cubing/twisty";
import { PlaybackController, SPEEDS } from "./playback.js";
import { initManualEditor } from "./manual-ui.js";

const DEFAULT_COMMAND = "R U R' U'\nF R2 U x y' M2";
const DEBUG = new URLSearchParams(location.search).has("debug");

function $(selector) {
  return document.querySelector(selector);
}

export async function initPlaybackPanel({ kpuzzle, setupAlg }) {
  const els = {
    container: $("#pb-player-container"),
    counter: $("#pb-counter"),
    current: $("#pb-current"),
    view: $("#pb-command-view"),
    input: $("#pb-command-input"),
    status: $("#pb-status"),
    play: $("#pb-play"),
    pause: $("#pb-pause"),
    reset: $("#pb-reset"),
    stepBack: $("#pb-step-back"),
    stepForward: $("#pb-step-forward"),
    loop: $("#pb-loop"),
    reverse: $("#pb-reverse"),
    speeds: $("#pb-speeds"),
    startA: $("#pb-start-a"),
    startB: $("#pb-start-b"),
    startC: $("#pb-start-c"),
    startD: $("#pb-start-d"),
    initialInput: $("#pb-initial-input"),
    initialStatus: $("#pb-initial-status"),
    setup: $("#pb-setup"),
  };

  const player = new TwistyPlayer({
    puzzle: "3x3x3",
    alg: "",
    background: "none",
    controlPanel: "none",
    experimentalSetupAlg: setupAlg,
  });
  player.classList.add("cube-player");
  els.container.append(player);
  player.jumpToStart();

  const controller = new PlaybackController({ player, kpuzzle, setupAlg });
  const manual = initManualEditor({ controller, root: $("#pb-manual-block") });
  const speedButtons = new Map();
  for (const speed of SPEEDS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary speed-button";
    button.textContent = `${speed}倍`;
    button.dataset.speed = String(speed);
    button.setAttribute("aria-pressed", String(speed === 1));
    button.addEventListener("click", () => {
      controller.setSpeed(speed);
    });
    speedButtons.set(speed, button);
    els.speeds.append(button);
  }

  // 元の入力文字列は textContent としてそのまま表示し、手に当たる部分だけ <span> で包む。
  const tokenSpans = [];
  function renderCommandView(parsed) {
    els.view.textContent = "";
    tokenSpans.length = 0;
    let cursor = 0;
    for (const [sourceIndex, move] of parsed.moves.entries()) {
      if (move.index > cursor) {
        els.view.append(document.createTextNode(parsed.original.slice(cursor, move.index)));
      }
      const span = document.createElement("span");
      span.className = "pb-token";
      span.dataset.sourceIndex = String(sourceIndex);
      span.dataset.line = String(move.line);
      span.dataset.column = String(move.column);
      span.textContent = parsed.original.slice(move.index, move.index + move.text.length);
      els.view.append(span);
      tokenSpans.push(span);
      cursor = move.index + move.text.length;
    }
    if (cursor < parsed.original.length) {
      els.view.append(document.createTextNode(parsed.original.slice(cursor)));
    }
  }

  // 初期状態コマンドのリアルタイム入力チェック表示（登録コマンドとは独立）。
  function renderInitialStatus() {
    const parsed = controller.initialParsed;
    const active = controller.startMethod === "C";
    let text;
    if (!parsed.ok) {
      const first = parsed.errors[0];
      text = `初期状態コマンドが不正です（${first.line}行${first.column}文字目「${first.char}」: ${first.message}）${active ? "。再生できません。" : "。開始方法Cでは再生できません。"}`;
    } else if (parsed.moveCount === 0) {
      text = "初期状態コマンドは空です（初期方向の完成状態と同じ）";
    } else {
      text = `初期状態コマンド: ${parsed.moveCount}手（再生の手数・強調には含みません）`;
    }
    els.initialStatus.textContent = text;
    els.initialStatus.classList.toggle("error", !parsed.ok);
  }

  function render(state) {
    els.counter.dataset.current = String(state.started);
    els.counter.dataset.total = String(state.total);
    els.counter.textContent = state.loaded ? `${state.started} / ${state.total} 手` : "- / - 手";
    els.current.textContent = state.loaded
      ? state.started === 0
        ? "開始前"
        : `${state.currentText}${state.midMove ? "（実行中）" : "（完了）"}`
      : "-";
    tokenSpans.forEach((span, index) => {
      const active = index === state.sourceIndex;
      span.classList.toggle("current", active);
      span.classList.toggle("moving", active && state.midMove);
    });
    const usable = state.loaded;
    for (const button of [els.play, els.pause, els.reset, els.stepBack, els.stepForward]) {
      button.disabled = !usable;
    }
    els.reverse.disabled = false;
    els.loop.checked = state.loop;
    els.reverse.checked = state.reverse;
    els.startA.setAttribute("aria-pressed", String(state.startMethod === "A"));
    els.startB.setAttribute("aria-pressed", String(state.startMethod === "B"));
    els.startC.setAttribute("aria-pressed", String(state.startMethod === "C"));
    els.startD.setAttribute("aria-pressed", String(state.startMethod === "D"));
    manual.render();
    renderInitialStatus();
    if (DEBUG) {
      els.setup.textContent = controller.setupText;
    }
    for (const [speed, button] of speedButtons) {
      button.setAttribute("aria-pressed", String(speed === state.speed));
    }
    const mode = `${{ A: "完成状態から", B: "完成状態へ", C: "初期状態コマンドから", D: "手動色指定から" }[state.startMethod]} / ${state.reverse ? "逆手順" : "通常"}`;
    const initialBlocked = state.startMethod === "C" && !state.initialValid;
    const manualBlocked = state.startMethod === "D" && !controller.manualSetup;
    els.status.textContent = usable
      ? `${mode} / ${state.speed}倍 / ${state.playing ? "再生中" : "停止中"}${state.loop ? " / 繰り返し" : ""}${state.loop && state.loopCount ? `（${state.loopCount + 1}回目）` : ""}`
      : initialBlocked
        ? "初期状態コマンドが不正です。再生できません。"
        : manualBlocked
          ? "指定した色配置が不正です。再生できません。"
          : "手順が空か不正です。再生できません。";
    els.status.classList.toggle("error", !usable);
  }

  controller.subscribe(render);

  async function load() {
    const result = await controller.load(els.input.value);
    renderCommandView(result.parsed);
    render(controller.state());
    return result;
  }

  els.input.addEventListener("input", () => {
    load();
  });
  els.play.addEventListener("click", () => controller.play());
  els.pause.addEventListener("click", () => controller.pause());
  els.reset.addEventListener("click", () => controller.reset());
  els.stepBack.addEventListener("click", () => controller.stepBack());
  els.stepForward.addEventListener("click", () => controller.stepForward());
  els.loop.addEventListener("change", () => controller.setLoop(els.loop.checked));
  els.reverse.addEventListener("change", async () => {
    await controller.setReverse(els.reverse.checked);
    renderCommandView(controller.parsed);
    render(controller.state());
  });

  async function changeStartMethod(method) {
    await controller.setStartMethod(method);
    renderCommandView(controller.parsed);
    render(controller.state());
  }
  els.startA.addEventListener("click", () => changeStartMethod("A"));
  els.startB.addEventListener("click", () => changeStartMethod("B"));
  els.startC.addEventListener("click", () => changeStartMethod("C"));
  els.startD.addEventListener("click", () => changeStartMethod("D"));
  manual.setOnChange(() => {
    renderCommandView(controller.parsed);
    render(controller.state());
  });
  els.initialInput.addEventListener("input", async () => {
    await controller.setInitialCommand(els.initialInput.value);
    renderCommandView(controller.parsed);
    render(controller.state());
  });

  els.input.value = DEFAULT_COMMAND;
  await load();

  // 検証コードが画面の表示内容を読むための窓口。
  const view = {
    manual,
    input: els.input,
    initialInput: els.initialInput,
    initialStatusText: () => els.initialStatus.textContent,
    initialStatusIsError: () => els.initialStatus.classList.contains("error"),
    counterText: () => els.counter.textContent,
    counterCurrent: () => Number(els.counter.dataset.current),
    counterTotal: () => Number(els.counter.dataset.total),
    viewText: () => els.view.textContent,
    highlighted() {
      const result = [];
      let offset = 0;
      for (const node of els.view.childNodes) {
        if (node.nodeType === 1 && node.classList.contains("current")) {
          result.push({
            sourceIndex: Number(node.dataset.sourceIndex),
            line: Number(node.dataset.line),
            column: Number(node.dataset.column),
            text: node.textContent,
            offset,
            moving: node.classList.contains("moving"),
          });
        }
        offset += node.textContent.length;
      }
      return result;
    },
    button: (name) => els[name],
    speedButton: (speed) => speedButtons.get(speed),
    async setCommand(text, { reverse = controller.reverse, startMethod = controller.startMethod, initialCommand = controller.initialCommand } = {}) {
      els.input.value = text;
      els.initialInput.value = initialCommand;
      const result = await controller.load(text, { reverse, startMethod, initialCommand });
      renderCommandView(result.parsed);
      render(controller.state());
      return result;
    },
    async reload() {
      return load();
    },
  };

  return { player, controller, view };
}
