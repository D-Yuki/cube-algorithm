// STEP 3-5: 初期状態の自動生成（開始方法 A/B）の自動検証。
// 期待値は再生側のコード（buildSequence / invertSteps）を使わず、このファイル内の素朴な実装と
// cubing.js の KPattern、および reference.js の独立した3D期待値モデルから作る。
import { Alg } from "cubing/alg";
import { applyMoves } from "./reference.js";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TOKEN = /[RLFUDBrlfudbMESxyz](?:'|2)?/g;
const tokensOf = (text) => [...text.matchAll(TOKEN)].map((match) => match[0]);
const invToken = (token) => token[0] + (token.length === 1 ? "'" : token[1] === "'" ? "" : "2");
const playedTokens = (text, reverse) => (reverse ? tokensOf(text).reverse().map(invToken) : tokensOf(text));
const inverseTokens = (list) => [...list].reverse().map(invToken);
const toMove = (token) => ({ symbol: token[0], modifier: token.slice(1) });

// 検証対象コマンド。name は報告用。
const COMMANDS = [
  { name: "基本回転", text: "R U F D L B" },
  { name: "逆回転", text: "R' U' F' D' L' B'" },
  { name: "180度回転", text: "R2 U2 F2 D2 L2 B2" },
  { name: "小文字2層", text: "r u f d l b r' u2 l2" },
  { name: "スライス", text: "M E S M' E' S' M2 E2 S2" },
  { name: "全体回転", text: "x y z x' y' z' x2 y2 z2" },
  { name: "全体回転を末尾に含む", text: "R U x y'" },
  { name: "全種混在", text: "r U R' U' M' x y z2 D2 l' B S E'" },
  { name: "OLL(Sune)", text: "R U R' U R U2 R'" },
  { name: "PLL(T-perm)", text: "R U R' U' R' F R2 U' R' U' R U R' F'" },
  { name: "PLL(Y-perm)", text: "F R U' R' U' R U R' F' R U R' U' R' F R F'" },
  { name: "空白・改行・タブ", text: "R  U\n\tR'   U'\nF2" },
  { name: "空白なし", text: "RUR'U'" },
  { name: "初期状態へ戻る(R U R' U')x6", text: "R U R' U' R U R' U' R U R' U' R U R' U' R U R' U' R U R' U'" },
  { name: "初期状態へ戻る(R R')", text: "R R'" },
  { name: "初期状態へ戻る(x x x x)", text: "x x x x" },
];
const SHORT = "R U R'"; // 実再生・1手送り用（3手）

const EXPECTED_FACE_COLORS = { U: "#00ff00", D: "#66aaff", F: "#ffffff", B: "#ffff00", R: "#ffcb00", L: "#ff0000" };
const TOLERANCE = 0.02;

function waitFor(predicate, timeoutMs = 20000, interval = 10) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const tick = () => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
      } else if (performance.now() - startedAt > timeoutMs) {
        reject(new Error("waitFor: タイムアウト"));
      } else {
        setTimeout(tick, interval);
      }
    };
    tick();
  });
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const samePositions = (a, b) => a.length === b.length && a.every((point, i) => distance(point, b[i]) <= TOLERANCE);

function snapshot(puzzleObject) {
  puzzleObject.updateMatrixWorld(true);
  const positions = [];
  puzzleObject.traverse((node) => {
    if (node.isMesh && node.matrixWorld) {
      const e = node.matrixWorld.elements;
      positions.push([e[12], e[13], e[14]]);
    }
  });
  return positions;
}

// 各面のステッカー色（面上のステッカー 0.45 <= |最大座標| <= 0.6 のみ。ヒント表示は除外）。
function faceColors(puzzleObject) {
  const faces = { U: new Map(), D: new Map(), F: new Map(), B: new Map(), R: new Map(), L: new Map() };
  puzzleObject.updateMatrixWorld(true);
  puzzleObject.traverse((node) => {
    if (!node.isMesh || !node.material) {
      return;
    }
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    const material = materials.find((item) => item?.color);
    const e = node.matrixWorld?.elements;
    if (!material || !e) {
      return;
    }
    const hex = `#${material.color.getHexString()}`;
    const [x, y, z] = [e[12], e[13], e[14]];
    const maxAxis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    if (hex === "#000000" || maxAxis < 0.45 || maxAxis > 0.6) {
      return;
    }
    const near = (value) => Math.abs(Math.abs(value) - maxAxis) < 0.0001;
    const face = near(y) ? (y > 0 ? "U" : "D") : near(z) ? (z > 0 ? "F" : "B") : near(x) ? (x > 0 ? "R" : "L") : null;
    if (face) {
      faces[face].set(hex, (faces[face].get(hex) ?? 0) + 1);
    }
  });
  return faces;
}

export function initStartStateVerification({ player, controller, view, kpuzzle, setupAlg }) {
  const button = document.querySelector("#ss-run-all-button");
  const summary = document.querySelector("#ss-summary");
  const results = document.querySelector("#ss-results");
  const solved = kpuzzle.defaultPattern().applyAlg(setupAlg);

  let checks = [];
  let group = "";

  const check = (name, pass, detail = "") => {
    checks.push({ group, name, pass: Boolean(pass), detail: String(detail) });
    return Boolean(pass);
  };

  const patternOf = (base, list) => base.applyAlg(new Alg(list.join(" ")));
  const expectedStart = (text, method, reverse) =>
    method === "A" ? solved : patternOf(solved, inverseTokens(playedTokens(text, reverse)));
  const expectedEnd = (text, method, reverse) =>
    method === "B" ? solved : patternOf(solved, playedTokens(text, reverse));

  const combos = [];
  for (const method of ["A", "B"]) {
    for (const reverse of [false, true]) {
      combos.push({ method, reverse, label: `${method}/${reverse ? "逆" : "通常"}` });
    }
  }

  const load = (text, { method, reverse }) => view.setCommand(text, { startMethod: method, reverse });

  async function jumpEnd() {
    await controller.pause();
    controller.model.timestampRequest.set("end");
    await controller.model.detailedTimelineInfo.get();
    return controller.model.currentPattern.get();
  }

  // ---- 1. 初期状態の生成と開始・終了状態（KPattern） ----
  async function groupPatterns() {
    for (const command of COMMANDS) {
      for (const combo of combos) {
        const label = `${command.name} [${combo.label}]`;
        await load(command.text, combo);
        const state = await controller.freshState();
        const wantStart = expectedStart(command.text, combo.method, combo.reverse);
        const problems = [];
        if (!state.pattern.isIdentical(wantStart)) {
          problems.push("開始状態が期待と不一致");
        }
        if (!controller.startPattern.isIdentical(wantStart)) {
          problems.push("startPatternが期待と不一致");
        }
        if (!state.atStart || state.timestamp !== 0 || state.playing || state.stepping || state.midMove || state.started !== 0) {
          problems.push(`開始時にアニメーション/再生状態(ts=${state.timestamp}, playing=${state.playing})`);
        }
        const inverse = inverseTokens(playedTokens(command.text, combo.reverse)).join(" ");
        const wantSetup = combo.method === "B" ? `${setupAlg} ${inverse}` : setupAlg;
        if (controller.setupText !== wantSetup) {
          problems.push(`生成手順が不一致(${controller.setupText})`);
        }
        const end = await jumpEnd();
        const wantEnd = expectedEnd(command.text, combo.method, combo.reverse);
        if (!end.isIdentical(wantEnd)) {
          problems.push("終了状態が期待と不一致");
        }
        if (combo.method === "B" && !end.isIdentical(controller.solvedPattern)) {
          problems.push("Bの終了状態が完成状態(初期方向)でない");
        }
        await controller.reset();
        const back = await controller.freshState();
        if (!back.pattern.isIdentical(wantStart) || !back.atStart) {
          problems.push("リセット後が開始状態でない");
        }
        check(label, problems.length === 0, problems.join(" / ") || "開始・終了とも期待どおり");
      }
    }
  }

  // ---- 2. 初期方向（U=緑,F=白）と適用順序 ----
  async function groupOrientation() {
    check("Aの完成状態は設定された初期方向の完成状態", controller.solvedPattern.isIdentical(solved) && !solved.isIdentical(kpuzzle.defaultPattern()));
    check("初期方向の設定手順は 'x y2'", setupAlg === "x y2");

    for (const command of COMMANDS) {
      const played = playedTokens(command.text, false);
      const inverse = inverseTokens(played);
      const correct = patternOf(solved, inverse); // 正しい順序: 初期方向 → 逆手順
      const wrong = patternOf(kpuzzle.defaultPattern(), inverse).applyAlg(setupAlg); // 誤った順序: 逆手順 → 初期方向
      const correctEnds = patternOf(correct, played).isIdentical(solved);
      const wrongEnds = patternOf(wrong, played).isIdentical(solved);
      const identity = patternOf(solved, played).isIdentical(solved);
      // 誤順序の開始状態が正しいものと異なる場合は、再生後に完成状態へ戻らないこと。
      // 手順が初期方向と可換（順序を入れ替えても同じ開始状態）の場合は区別できない。
      const distinguishable = !wrong.isIdentical(correct);
      check(
        `${command.name}: 正順序は完成に戻り、誤順序は（区別できる場合）戻らない`,
        correctEnds && (!distinguishable || !wrongEnds),
        `正=${correctEnds} 誤=${wrongEnds} 順序で開始状態が変わる=${distinguishable} 手順自体が初期状態に戻る=${identity}`,
      );
      await load(command.text, { method: "B", reverse: false });
      const actual = (await controller.freshState()).pattern;
      check(`${command.name}: 実際の開始状態は「初期方向→逆手順」の順で生成`, actual.isIdentical(correct) && (!distinguishable || !actual.isIdentical(wrong)));
    }

    // 全体回転を含む場合に、逆手順を先に作ってから初期方向を掛ける誤りと区別できる具体例。
    for (const text of ["x y z", "R U x y'", "y2 R"]) {
      const played = tokensOf(text);
      const wrong = patternOf(kpuzzle.defaultPattern(), inverseTokens(played)).applyAlg(setupAlg);
      check(`全体回転を含む具体例 ${text}: 誤順序では完成に戻らない`, !patternOf(wrong, played).isIdentical(solved));
    }
  }

  // ---- 3. 3D の表示と内部状態の一致 ----
  async function group3d() {
    player.scrollIntoView({ block: "center" });
    let puzzleObject = null;
    try {
      puzzleObject = await Promise.race([
        player.experimentalCurrentThreeJSPuzzleObject(),
        delay(10000).then(() => null),
      ]);
    } catch {
      puzzleObject = null;
    }
    if (!check("3D オブジェクトを取得できる", puzzleObject, "表示領域に入っていないと取得できません")) {
      return;
    }
    const render = async () => {
      await delay(80);
      return snapshot(puzzleObject);
    };
    const showEnd = async () => {
      await controller.pause();
      controller.model.timestampRequest.set("end");
      await controller.model.detailedTimelineInfo.get();
      return render();
    };

    await load("R", { method: "A", reverse: false });
    const solved3d = await render();
    const colorsOf = (map) =>
      Object.fromEntries(Object.entries(map).map(([face, counts]) => [face, [...counts.entries()]]));
    const sameColors = (map) =>
      Object.entries(EXPECTED_FACE_COLORS).every(([face, hex]) => map[face].size === 1 && map[face].get(hex) === 9);
    const initialColors = faceColors(puzzleObject);
    check("A開始: U=緑・F=白（R=橙,L=赤,D=青,B=黄）で各面9枚が単色", sameColors(initialColors), JSON.stringify(colorsOf(initialColors)));

    for (const command of COMMANDS) {
      for (const combo of combos) {
        await load(command.text, combo);
        const start = await render();
        const played = playedTokens(command.text, combo.reverse);
        const wantStart = applyMoves(solved3d, combo.method === "B" ? inverseTokens(played).map(toMove) : []);
        const end = await showEnd();
        const wantEnd = combo.method === "B" ? solved3d : applyMoves(solved3d, played.map(toMove));
        const problems = [];
        if (!samePositions(start, wantStart)) {
          problems.push("3D開始状態が期待と不一致");
        }
        if (!samePositions(end, wantEnd)) {
          problems.push("3D終了状態が期待と不一致");
        }
        if (combo.method === "B") {
          const colors = faceColors(puzzleObject);
          if (!sameColors(colors)) {
            problems.push(`B終了の面色が完成状態でない ${JSON.stringify(colorsOf(colors))}`);
          }
        }
        await controller.reset();
        check(`${command.name} [${combo.label}] 3D`, problems.length === 0, problems.join(" / ") || "3Dも期待どおり");
      }
    }
  }

  // ---- 4. 実再生・1手送り・1手戻し（短いコマンド） ----
  async function groupPlayback() {
    controller.setLoop(false);
    controller.setSpeed(2);
    for (const combo of combos) {
      const label = combo.label;
      await load(SHORT, combo);
      const played = playedTokens(SHORT, combo.reverse);
      const start = expectedStart(SHORT, combo.method, combo.reverse);
      view.button("play").click();
      await waitFor(() => controller.playing);
      await controller.whenIdle();
      await delay(100);
      const state = await controller.freshState();
      check(
        `${label}: 通常再生の終了状態`,
        state.pattern.isIdentical(expectedEnd(SHORT, combo.method, combo.reverse)) && state.atEnd && !state.playing && (combo.method === "A" || state.pattern.isIdentical(solved)),
        `ts=${state.timestamp}`,
      );
      view.button("reset").click();
      await controller.whenIdle();
      const reset = await controller.freshState();
      check(`${label}: リセットで開始状態へ`, reset.pattern.isIdentical(start) && reset.atStart && !reset.playing);

      let ok = true;
      let detail = "";
      for (let i = 1; i <= played.length; i++) {
        view.button("stepForward").click();
        await controller.whenIdle();
        const s = await controller.freshState();
        if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i) {
          ok = false;
          detail = `進む${i}手目で不一致`;
        }
      }
      check(`${label}: 1手進むで1手ずつ進み最後に終了状態`, ok && (await controller.freshState()).pattern.isIdentical(expectedEnd(SHORT, combo.method, combo.reverse)), detail);
      ok = true;
      detail = "";
      for (let i = played.length - 1; i >= 0; i--) {
        view.button("stepBack").click();
        await controller.whenIdle();
        const s = await controller.freshState();
        if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i) {
          ok = false;
          detail = `戻る→${i}手目で不一致`;
        }
      }
      check(`${label}: 1手戻るで開始状態まで戻る`, ok && (await controller.freshState()).atStart, detail);
    }
  }

  // ---- 5. 切替・リセット・繰り返し ----
  async function groupSwitching() {
    controller.setLoop(false);
    controller.setSpeed(1);
    const text = COMMANDS[9].text; // T-perm
    const startOf = (method, reverse) => expectedStart(text, method, reverse);
    const midPlayState = async (label, startedMethod, startedReverse) => {
      await load(text, { method: startedMethod, reverse: startedReverse });
      view.button("play").click();
      await waitFor(() => controller.playing && controller.state().started >= 2, 8000);
      return label;
    };

    for (const [from, to] of [["A", "B"], ["B", "A"]]) {
      await midPlayState("", from, false);
      view.button(to === "A" ? "startA" : "startB").click();
      await controller.whenIdle();
      await delay(300);
      const s = await controller.freshState();
      check(
        `再生中に開始方法 ${from}→${to} へ切替: 停止し新しい初期状態へ（その後も動かない）`,
        !s.playing && s.atStart && s.timestamp === 0 && s.pattern.isIdentical(startOf(to, false)) && controller.startMethod === to,
        `playing=${s.playing} ts=${s.timestamp}`,
      );
      check(
        `開始方法ボタンの表示(${to})`,
        view.button("startA").getAttribute("aria-pressed") === String(to === "A") && view.button("startB").getAttribute("aria-pressed") === String(to === "B"),
      );
    }

    for (const method of ["A", "B"]) {
      await midPlayState("", method, false);
      const reversed = view.button("reverse");
      reversed.checked = true;
      reversed.dispatchEvent(new Event("change"));
      await controller.whenIdle();
      await delay(300);
      const s = await controller.freshState();
      check(
        `再生中に ${method} で通常→逆手順へ切替: 停止し新しい初期状態へ`,
        !s.playing && s.atStart && s.timestamp === 0 && s.pattern.isIdentical(startOf(method, true)) && controller.reverse,
        `playing=${s.playing} ts=${s.timestamp}`,
      );
    }
    view.button("reverse").checked = false;
    view.button("reverse").dispatchEvent(new Event("change"));
    await controller.whenIdle();

    // Bの逆手順の開始状態 = 元の手順を完成状態に適用した状態（逆の逆は元の手順）
    await load(text, { method: "B", reverse: true });
    check(
      "B+逆手順の開始状態は「初期方向の完成状態に元の手順を適用した状態」",
      (await controller.freshState()).pattern.isIdentical(patternOf(solved, tokensOf(text))),
    );
    // B+通常の終了状態と B+逆手順の開始状態は対応する（元手順を実行→完成）。
    await load(text, { method: "B", reverse: false });
    const normalStart = (await controller.freshState()).pattern;
    check("B+通常の開始状態は元の手順の逆を完成状態に適用した状態", normalStart.isIdentical(patternOf(solved, inverseTokens(tokensOf(text)))));

    // 一時停止 → リセット
    for (const method of ["A", "B"]) {
      await load(text, { method, reverse: false });
      view.button("play").click();
      await waitFor(() => controller.playing && controller.state().started >= 3, 8000);
      view.button("pause").click();
      await controller.whenIdle();
      view.button("reset").click();
      await controller.whenIdle();
      const s = await controller.freshState();
      check(`${method}: 途中で一時停止してリセット → 方法の初期状態`, s.atStart && !s.playing && s.pattern.isIdentical(startOf(method, false)));
    }

    // 繰り返し: 毎回、選択した方法の初期状態に戻る
    controller.setSpeed(2);
    for (const method of ["A", "B"]) {
      await load(SHORT, { method, reverse: false });
      controller.setLoop(true);
      view.button("play").click();
      await waitFor(() => controller.loopStarts.length >= 3, 30000);
      const starts = controller.loopStarts.slice(0, 3);
      view.button("pause").click();
      controller.setLoop(false);
      await controller.whenIdle();
      check(`${method}: 繰り返し3周とも初期状態から再開`, starts.length === 3 && starts.every((item) => item.identical), JSON.stringify(starts));
      await controller.reset();
    }
    controller.setLoop(false);
  }

  // ---- 6. 既存機能・元コマンド・不正入力 ----
  async function groupExisting() {
    const text = "R U R' U'\nF R2 U x y' M2";
    controller.setSpeed(1);
    await load(text, { method: "B", reverse: false });
    check("元のコマンド文字列は変更されず、そのまま表示・保持される", view.input.value === text && controller.parsed.original === text && view.viewText() === text);

    for (const speed of [0.25, 0.5, 1, 1.5, 2]) {
      view.speedButton(speed).click();
      const tempo = await controller.model.tempoScale.get();
      check(`B: 速度 ${speed}倍 に切替`, controller.speed === speed && tempo === speed && view.speedButton(speed).getAttribute("aria-pressed") === "true", `tempo=${tempo}`);
    }
    controller.setSpeed(2);

    const tokens = tokensOf(text);
    const start = expectedStart(text, "B", false);
    for (let i = 1; i <= 3; i++) {
      view.button("stepForward").click();
      await controller.whenIdle();
      const s = await controller.freshState();
      const [mark] = view.highlighted();
      check(
        `B: ${i}手進むで強調と手数表示が同期`,
        s.pattern.isIdentical(patternOf(start, tokens.slice(0, i))) && view.highlighted().length === 1 && mark.sourceIndex === i - 1 && mark.text === tokens[i - 1] && view.counterCurrent() === i,
        JSON.stringify(mark),
      );
    }
    view.button("reset").click();
    await controller.whenIdle();
    check("B: リセット後は強調なし・0手", view.highlighted().length === 0 && view.counterCurrent() === 0);

    // 空・不正コマンド
    for (const [name, bad] of [["空", ""], ["不正(R3)", "R3"]]) {
      await load(bad, { method: "B", reverse: false });
      const s = await controller.freshState();
      check(`B: ${name}コマンドでは再生不可で、設定済みの完成状態のまま`, !controller.loaded && controller.setupText === setupAlg && s.pattern.isIdentical(solved) && view.button("play").disabled);
    }

    // 元の状態に戻す
    await load("R U R' U'\nF R2 U x y' M2", { method: "A", reverse: false });
    check("検証後は開始方法Aに戻した", controller.startMethod === "A");
  }

  async function runAll() {
    checks = [];
    results.innerHTML = "";
    summary.classList.remove("error");
    button.disabled = true;
    const savedLoop = controller.loop;
    const savedSpeed = controller.speed;
    const steps = [
      ["初期状態の生成と開始・終了状態(KPattern)", groupPatterns],
      ["初期方向(U=緑,F=白)と適用順序", groupOrientation],
      ["3Dと内部状態の一致", group3d],
      ["実再生・1手送り・1手戻し", groupPlayback],
      ["切替・リセット・繰り返し", groupSwitching],
      ["既存機能・元コマンド不変・不正入力", groupExisting],
    ];
    let failure = null;
    const startedAt = performance.now();
    try {
      for (const [index, [name, step]] of steps.entries()) {
        summary.textContent = `検証中… ${index + 1}/${steps.length}（これまで ${checks.length} 項目）`;
        group = name;
        await step();
      }
    } catch (error) {
      failure = error;
      console.error(error);
    }

    const passed = checks.filter((item) => item.pass).length;
    const groups = [...new Set(checks.map((item) => item.group))].map((name) => {
      const items = checks.filter((item) => item.group === name);
      return { name, total: items.length, passed: items.filter((item) => item.pass).length, items };
    });
    const allPassed = !failure && passed === checks.length && groups.length === steps.length;
    summary.textContent = failure
      ? `検証中にエラー: ${failure.message}（ここまで ${passed}/${checks.length} 合格）`
      : `${allPassed ? "全項目合格" : "不合格あり"}: ${passed}/${checks.length} 項目（${Math.round((performance.now() - startedAt) / 1000)}秒）`;
    summary.classList.toggle("error", !allPassed);

    for (const item of groups) {
      const details = document.createElement("details");
      details.open = item.passed !== item.total;
      const title = document.createElement("summary");
      title.textContent = `${item.name}: ${item.passed}/${item.total} 合格`;
      details.append(title);
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      const table = document.createElement("table");
      for (const entry of item.items) {
        const row = document.createElement("tr");
        if (!entry.pass) {
          row.className = "fail-row";
        }
        for (const text of [entry.pass ? "OK" : "NG", entry.name, entry.detail]) {
          const cell = document.createElement("td");
          cell.textContent = text;
          row.append(cell);
        }
        table.append(row);
      }
      wrap.append(table);
      details.append(wrap);
      results.append(details);
    }

    window.__step35Results = {
      allPassed,
      total: checks.length,
      passed,
      error: failure ? String(failure.message) : null,
      groups: groups.map(({ name, total, passed: groupPassed }) => ({ name, total, passed: groupPassed })),
      failures: checks.filter((item) => !item.pass),
      checks,
    };
    controller.setLoop(savedLoop);
    controller.setSpeed(savedSpeed);
    button.disabled = false;
  }

  button.addEventListener("click", runAll);
  button.disabled = false;
}

// STEP 3-6 の検証でも再利用する共通ヘルパー。
export { delay, tokensOf, invToken, playedTokens, inverseTokens, toMove, waitFor, snapshot, faceColors, samePositions, EXPECTED_FACE_COLORS };
