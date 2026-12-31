import { TwistyPlayer } from "cubing/twisty";
import { cube3x3x3 } from "cubing/puzzles";
import { MODIFIERS, SYMBOL_GROUPS, parseCommand } from "./notation.js";
import { LAYER_DESCRIPTIONS } from "./reference.js";
import { ALL_SYMBOLS, PARSE_CASES, SEQUENCE_CASES, createVerifier } from "./verify.js";
import { initPlaybackPanel } from "./playback-ui.js";
import { initPlaybackVerification } from "./playback-verify.js";
import { initStartStateVerification } from "./startstate-verify.js";
import { initInitialCommandVerification } from "./initcmd-verify.js";
import { initManualVerification } from "./manual-verify.js";
import { initStep38Verification } from "./step38-verify.js";
import "./style.css";

// STEP 3-8: スマホ実機検証用のエラー表示（ページ上部に表示）。
const errorLog = document.querySelector("#error-log");
const reportError = (label, detail) => {
  errorLog.hidden = false;
  errorLog.textContent += `[${new Date().toLocaleTimeString()}] ${label}: ${detail}\n`;
};
window.addEventListener("error", (event) => reportError("エラー", `${event.message} (${event.filename?.split("/").pop() ?? ""}:${event.lineno ?? ""})`));
window.addEventListener("unhandledrejection", (event) => reportError("未処理のPromise拒否", event.reason?.message ?? String(event.reason)));

// 内部生成コマンドは通常のユーザー向け表示から除外（Q69）。?debug=1 のときだけ技術検証用に表示する。
if (new URLSearchParams(location.search).has("debug")) {
  document.querySelector("#debug-setup-row").hidden = false;
  document.querySelector("#debug-pb-setup-row").hidden = false;
}

const setupAlg = "x y2";
const container = document.querySelector("#player-container");
const status = document.querySelector("#status");
const setupAlgElement = document.querySelector("#setup-alg");
const faceColorList = document.querySelector("#face-colors");
const moveGroups = document.querySelector("#move-groups");
const runAllButton = document.querySelector("#run-all-button");
const resetButton = document.querySelector("#reset-solved-button");
const playCommandButton = document.querySelector("#play-command-button");
const summary = document.querySelector("#summary");
const resultsElement = document.querySelector("#results");
const commandInput = document.querySelector("#command-input");
const parseOutput = document.querySelector("#parse-output");

const colorNames = {
  "#ffffff": "白",
  "#ffff00": "黄",
  "#00ff00": "緑",
  "#66aaff": "青",
  "#ff0000": "赤",
  "#ffcb00": "橙",
};

const BAND_NAMES = { outer: "外側", middle: "中間", inner: "反対側" };

let busy = false;

function dominantColor(colorMap) {
  let best = null;
  for (const [hex, count] of colorMap.entries()) {
    if (!best || count > best.count) {
      best = { hex, count };
    }
  }
  return best ? best.hex : null;
}

function faceByPosition(x, y, z) {
  const maxAxis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (maxAxis < 0.45) {
    return null;
  }

  const near = (value) => Math.abs(Math.abs(value) - maxAxis) < 0.0001;

  if (near(y)) {
    return y > 0 ? "U" : "D";
  }
  if (near(z)) {
    return z > 0 ? "F" : "B";
  }
  if (near(x)) {
    return x > 0 ? "R" : "L";
  }
  return null;
}

function readFaceColorMap(puzzleObject) {
  const faces = { U: new Map(), D: new Map(), F: new Map(), B: new Map(), R: new Map(), L: new Map() };

  puzzleObject.updateMatrixWorld(true);
  puzzleObject.traverse((node) => {
    if (!node.isMesh || !node.material) {
      return;
    }

    const materials = Array.isArray(node.material) ? node.material : [node.material];
    const material = materials.find((item) => item?.color);
    if (!material) {
      return;
    }

    const hex = `#${material.color.getHexString()}`;
    if (hex === "#000000") {
      return;
    }

    const elements = node.matrixWorld?.elements;
    if (!elements) {
      return;
    }

    const face = faceByPosition(elements[12] ?? 0, elements[13] ?? 0, elements[14] ?? 0);
    if (!face) {
      return;
    }

    const counts = faces[face];
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  });

  return Object.fromEntries(Object.entries(faces).map(([face, counts]) => [face, dominantColor(counts)]));
}

function renderFaceColors(faceColors) {
  faceColorList.innerHTML = "";
  for (const face of ["U", "F", "R", "L", "D", "B"]) {
    const colorHex = faceColors[face] ?? "-";
    const row = document.createElement("li");
    row.textContent = `${face}: ${colorNames[colorHex] ?? colorHex}`;
    faceColorList.append(row);
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  if (className) {
    node.className = className;
  }
  return node;
}

function renderTable(headers, rows) {
  const wrapper = element("div", undefined, "table-wrap");
  const table = element("table");
  const head = element("tr");
  headers.forEach((header) => head.append(element("th", header)));
  const thead = element("thead");
  thead.append(head);
  table.append(thead);

  const body = element("tbody");
  rows.forEach(({ cells, pass }) => {
    const row = element("tr", undefined, pass ? "" : "fail-row");
    cells.forEach((cell) => row.append(element("td", cell)));
    body.append(row);
  });
  table.append(body);
  wrapper.append(table);
  return wrapper;
}

function renderSection(title, results, headers, toCells) {
  const passed = results.filter((item) => item.pass).length;
  const details = element("details");
  details.open = passed !== results.length;
  details.append(element("summary", `${title}: ${passed}/${results.length} 合格`));
  details.append(
    renderTable(
      headers,
      results.map((item) => ({ cells: toCells(item), pass: item.pass })),
    ),
  );
  resultsElement.append(details);
  return { title, passed, total: results.length };
}

const mark = (value) => (value ? "OK" : "NG");

function describeMove(result) {
  const bands = result.movedBands.map((band) => BAND_NAMES[band]).join("+") || "なし";
  const expected = result.expectedBands.map((band) => BAND_NAMES[band]).join("+");
  return `${LAYER_DESCRIPTIONS[result.layers]}（観測: ${bands} / 期待: ${expected}）`;
}

function summarizeMove(result) {
  const opposite = result.matchesOpposite === null ? "-" : result.matchesOpposite ? "一致(NG)" : "不一致(OK)";
  return `${result.text}: ${result.pass ? "合格" : "不合格"} / 層=${describeMove(result)} / 期待位置=${mark(result.matchesExpected)} / 逆方向との区別=${opposite}`;
}

async function runAll(verifier, player) {
  busy = true;
  runAllButton.disabled = true;
  playCommandButton.disabled = true;
  resultsElement.innerHTML = "";
  summary.classList.remove("error");

  try {
    const moveResults = [];
    for (const symbol of ALL_SYMBOLS) {
      for (const modifier of MODIFIERS) {
        moveResults.push(await verifier.checkMove(symbol, modifier));
        summary.textContent = `個別検証中… ${moveResults.length}/54`;
      }
    }

    const returnResults = [];
    for (const symbol of ALL_SYMBOLS) {
      returnResults.push(await verifier.checkReturn(symbol));
      summary.textContent = `戻り検証中… ${returnResults.length}/18`;
    }

    const lowercaseResults = verifier.checkLowercaseEquivalence();
    const sequenceResults = [];
    for (const testCase of SEQUENCE_CASES) {
      sequenceResults.push(await verifier.checkSequence(testCase));
    }
    const parseResults = PARSE_CASES.map((testCase) => verifier.checkParse(testCase));
    const controlResults = await verifier.checkControls();

    const sections = [
      renderSection("54種の個別検証（層・方向・位置）", moveResults, ["コマンド", "cubing.js受理", "回転対象の層", "位置一致", "逆方向と区別", "初期状態", "結果"], (r) => [
        r.text,
        mark(r.accepted),
        describeMove(r),
        mark(r.matchesExpected),
        r.matchesOpposite === null ? "-" : mark(!r.matchesOpposite),
        mark(r.startsFromInitial),
        mark(r.pass),
      ]),
      renderSection("元の状態に戻る検証（記号ごと）", returnResults, ["記号", "4回", "通常+逆", "180度2回", "結果"], (r) => [
        r.symbol,
        ...r.results.map((item) => `パターン${mark(item.patternReturns)} / 3D${mark(item.sceneReturns)}`),
        mark(r.pass),
      ]),
      renderSection("小文字=2層回転の等価性（cubing.jsパターン比較）", lowercaseResults, ["小文字", "等価な標準記法", "結果"], (r) => [r.text, r.expressed, mark(r.pass)]),
      renderSection("複数コマンドの連続実行", sequenceResults, ["名前", "手数", "3D位置", "パターン", "結果"], (r) => [
        r.name,
        String(r.moveCount ?? "-"),
        mark(r.sceneMatches),
        mark(r.patternMatches),
        mark(r.pass),
      ]),
      renderSection("空白・改行・不正記号の解析", parseResults, ["ケース", "入力(JSON表記)", "期待", "解析結果", "cubing.js単体", "結果"], (r) => [
        r.name,
        JSON.stringify(r.input),
        r.expectedOk ? "受理" : "拒否",
        r.detail,
        r.cubingAlone,
        mark(r.pass),
      ]),
      renderSection("検証ロジックの対照確認", controlResults, ["内容", "結果"], (r) => [r.name, mark(r.pass)]),
    ];

    const allPassed = sections.every((section) => section.passed === section.total);
    summary.textContent = `${allPassed ? "全項目合格" : "不合格あり"}: ${sections.map((s) => `${s.title.split("（")[0]} ${s.passed}/${s.total}`).join(" / ")}`;
    summary.classList.toggle("error", !allPassed);
    window.__step33Results = {
      allPassed,
      sections,
      moves: moveResults,
      returns: returnResults,
      lowercase: lowercaseResults,
      sequences: sequenceResults,
      parse: parseResults,
      controls: controlResults,
    };
  } catch (error) {
    summary.textContent = `自動検証中にエラー: ${error.message}`;
    summary.classList.add("error");
    console.error(error);
  } finally {
    player.alg = "";
    player.jumpToStart();
    busy = false;
    runAllButton.disabled = false;
    playCommandButton.disabled = false;
  }
}

function renderParse(parsed) {
  parseOutput.innerHTML = "";
  const add = (term, value) => {
    parseOutput.append(element("dt", term), element("dd", value));
  };

  add("元の入力（保持）", JSON.stringify(parsed.original));
  add("解析結果", parsed.ok ? `受理（${parsed.moveCount}手）` : `不正（${parsed.errors.length}件）`);
  add("再生用データ", parsed.ok ? parsed.playbackAlg || "(空)" : "-");
  if (!parsed.ok) {
    add("エラー", parsed.errors.map((error) => `「${error.char}」${error.line}行${error.column}列: ${error.message}`).join("\n"));
  }
  commandInput.setAttribute("aria-invalid", String(!parsed.ok));
}

async function initialize() {
  const player = new TwistyPlayer({
    puzzle: "3x3x3",
    alg: "",
    background: "none",
    experimentalSetupAlg: setupAlg,
  });

  player.classList.add("cube-player");
  container.append(player);
  player.jumpToStart();
  setupAlgElement.textContent = setupAlg;

  const puzzleObject = await player.experimentalCurrentThreeJSPuzzleObject();
  renderFaceColors(readFaceColorMap(puzzleObject));

  const kpuzzle = await cube3x3x3.kpuzzle();
  const verifier = await createVerifier({ player, puzzleObject, kpuzzle, setupAlg });

  for (const group of SYMBOL_GROUPS) {
    const section = element("div", undefined, "move-group");
    section.append(element("h3", group.label));
    const grid = element("div", undefined, "move-grid");

    for (const symbol of group.symbols) {
      for (const modifier of MODIFIERS) {
        const text = `${symbol}${modifier}`;
        const button = element("button", text, "move-button");
        button.type = "button";
        button.dataset.move = text;
        button.addEventListener("click", async () => {
          if (busy) {
            return;
          }
          busy = true;
          try {
            const result = await verifier.checkMove(symbol, modifier);
            button.classList.remove("pass", "fail");
            button.classList.add(result.pass ? "pass" : "fail");
            status.textContent = summarizeMove(result);
            status.classList.toggle("error", !result.pass);
            player.jumpToStart();
            player.play();
          } finally {
            busy = false;
          }
        });
        grid.append(button);
      }
    }

    section.append(grid);
    moveGroups.append(section);
  }

  resetButton.addEventListener("click", () => {
    if (busy) {
      return;
    }
    player.pause();
    player.alg = "";
    player.jumpToStart();
    status.classList.remove("error");
    status.textContent = "初期状態（U=緑、F=白）へ戻しました。";
  });

  runAllButton.addEventListener("click", () => {
    if (!busy) {
      runAll(verifier, player);
    }
  });

  commandInput.addEventListener("input", () => renderParse(parseCommand(commandInput.value)));
  playCommandButton.addEventListener("click", () => {
    if (busy) {
      return;
    }
    const parsed = parseCommand(commandInput.value);
    renderParse(parsed);
    if (!parsed.ok || parsed.moveCount === 0) {
      status.classList.add("error");
      status.textContent = parsed.ok ? "手順が空のため再生しません。" : "不正な記号があるため再生しません。";
      return;
    }
    status.classList.remove("error");
    status.textContent = `${parsed.moveCount}手を再生します: ${parsed.playbackAlg}`;
    player.alg = parsed.playbackAlg;
    player.jumpToStart();
    player.play();
  });

  renderParse(parseCommand(commandInput.value));
  runAllButton.disabled = false;
  playCommandButton.disabled = false;
  status.textContent = "準備完了。U=緑、F=白の初期方向です。";
  window.__step33Ready = true;

  const playback = await initPlaybackPanel({ kpuzzle, setupAlg });
  initPlaybackVerification({ ...playback, kpuzzle, setupAlg });
  initStartStateVerification({ ...playback, kpuzzle, setupAlg });
  initInitialCommandVerification({ ...playback, kpuzzle, setupAlg });
  initManualVerification({ ...playback, kpuzzle, setupAlg });
  initStep38Verification({ ...playback, kpuzzle, setupAlg });
  window.__step34Ready = true;
  window.__step35Ready = true;
  window.__step36Ready = true;
  window.__step37Ready = true;
  window.__step38Ready = true;
}

initialize().catch((error) => {
  status.textContent = `cubing.js の初期化に失敗しました: ${error.message}`;
  status.classList.add("error");
  console.error(error);
});
