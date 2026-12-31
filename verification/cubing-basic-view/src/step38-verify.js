// STEP 3-8: 確定仕様 Q67〜Q75 と、スマホ実機検証の準備項目の自動検証。
// 期待値は cubestate.js の独立モデルと、手順から作った KPattern から作る。
import { Alg } from "cubing/alg";
import { COLOR_INFO, analyzeColors, patternToColors, simulateColors } from "./cubestate.js";
import { parseCommand } from "./notation.js";
import { delay, inverseTokens, playedTokens, tokensOf, waitFor } from "./startstate-verify.js";

const MAIN = "R U R' U' F2";
const INIT = "R U' F2";
const FACE_TOKENS = ["R", "U", "R'", "F2", "D'", "L", "B2", "U'", "F"];
// 初期方向 U=緑(2), L=赤(3), F=白(0), R=橙(1), B=黄(5), D=青(4)。色IDは 0白 1橙 2緑 3赤 4青 5黄。
const EXPECTED_CENTERS = [2, 3, 0, 1, 5, 4];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function initStep38Verification({ controller, view, kpuzzle, setupAlg }) {
  const button = document.querySelector("#s8-run-all-button");
  const summary = document.querySelector("#s8-summary");
  const results = document.querySelector("#s8-results");
  const solved = kpuzzle.defaultPattern().applyAlg(setupAlg);
  const solvedColorsOriented = patternToColors(solved);
  const patternOf = (base, tokens) => base.applyAlg(new Alg(tokens.join(" ")));
  const click = (name) => view.button(name).click();
  const center = (face) => face * 9 + 4;

  let checks = [];
  let group = "";
  const check = (name, pass, detail = "") => {
    checks.push({ group, name, pass: Boolean(pass), detail: String(detail) });
    return Boolean(pass);
  };

  const rand = mulberry32(38383838);
  const randomFaceTokens = () => Array.from({ length: 8 + Math.floor(rand() * 10) }, () => FACE_TOKENS[Math.floor(rand() * FACE_TOKENS.length)]);

  const settle = async () => {
    await controller.whenIdle();
    await delay(200);
    await controller.whenIdle();
  };
  const fire = (element, type) => element.dispatchEvent(new Event(type, { bubbles: true }));
  const startPlaying = async () => {
    click("play");
    await waitFor(() => controller.playing && controller.state().started >= 1, 10000);
  };
  const zoomTab = (f) => document.querySelectorAll("#pb-manual-face-tabs button")[f];
  const zoomCell = (cell) => document.querySelectorAll("#pb-manual-zoom .zoom-cell")[cell];

  async function toColorsState(tokens) {
    const colors = simulateColors(solvedColorsOriented, tokens);
    await controller.setManualColors(colors);
    return { colors, pattern: patternOf(solved, tokens) };
  }

  // ---- Q67 / Q68: センター固定・初期表示 ----
  async function groupCenter() {
    controller.setLoop(false);
    controller.setSpeed(1);
    // 再現性: STEP 3-7 等の先行検証で記録された計測値を除外し、このテスト内の初回/2回目だけを見る。
    controller.solverLog.length = 0;
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "D", initialCommand: "", reverse: false });
    await settle();
    check("センターの固定色は初期方向（U緑・L赤・F白・R橙・B黄・D青）から導出される", same(controller.fixedCenterColors, EXPECTED_CENTERS), controller.fixedCenterColors.join(","));
    check("Q68: 手動色指定の初期表示は初期方向の完成状態", same(controller.manualColors, solvedColorsOriented));
    const first = await controller.freshState();
    check("Q68: 開始方法Dの初期表示（3D）も初期方向の完成状態", first.pattern.isIdentical(solved) && controller.loaded);
    const expectedHex = COLOR_INFO.map((c) => c.hex);
    check(
      "展開図の中央マスは固定色で表示され6面とも編集不可（disabled）",
      [0, 1, 2, 3, 4, 5].every((f) => view.manual.cell(center(f)).disabled && view.manual.cell(center(f)).getAttribute("aria-disabled") === "true" && controller.manualColors[center(f)] === EXPECTED_CENTERS[f] && view.manual.cell(center(f)).style.background !== ""),
    );
    check("中央以外の48マスは編集可能", [...Array(54).keys()].filter((i) => i % 9 !== 4).every((i) => !view.manual.cell(i).disabled));
    check("色パレットは6色", expectedHex.length === 6);

    // 中央マスのタップ・内部API
    for (let f = 0; f < 6; f++) {
      view.manual.paletteButton((EXPECTED_CENTERS[f] + 1) % 6).click();
      view.manual.cell(center(f)).click();
      view.manual.cell(center(f)).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
    await settle();
    check("中央マスをタップしても色は変わらない", same(controller.manualColors, solvedColorsOriented) && controller.loaded);
    const rejected = [];
    for (let f = 0; f < 6; f++) {
      rejected.push(await controller.setManualCell(center(f), (EXPECTED_CENTERS[f] + 2) % 6));
    }
    check("内部の1マス設定APIも中央を拒否する（状態を変えない）", rejected.every((r) => r === false) && same(controller.manualColors, solvedColorsOriented));

    // 拡大編集（スマホ用）
    check("拡大編集の面タブは6つ、9マスのうち中央は編集不可", document.querySelectorAll("#pb-manual-face-tabs button").length === 6 && document.querySelectorAll("#pb-manual-zoom .zoom-cell").length === 9);
    const zoomOk = [];
    for (let f = 0; f < 6; f++) {
      zoomTab(f).click();
      await delay(10);
      zoomOk.push(zoomCell(4).disabled && [0, 1, 2, 3, 5, 6, 7, 8].every((c) => !zoomCell(c).disabled) && zoomTab(f).getAttribute("aria-pressed") === "true");
    }
    check("どの面の拡大編集でも中央は編集不可・他の8マスは編集可能", zoomOk.every(Boolean), zoomOk.join(","));
    zoomTab(2).click();
    view.manual.paletteButton(3).click();
    zoomCell(0).click();
    await settle();
    check("拡大編集のタップで色が設定され、展開図と内部状態に反映される", controller.manualColors[2 * 9] === 3 && view.manual.cell(2 * 9).style.background.length > 0);
    zoomCell(4).click();
    await settle();
    check("拡大編集の中央をタップしても変わらず、中央は固定色のまま", same([0, 1, 2, 3, 4, 5].map((f) => controller.manualColors[center(f)]), EXPECTED_CENTERS));
    view.manual.resetButton.click();
    await settle();
    check("完成状態へ戻すボタンで初期方向の完成状態に戻る", same(controller.manualColors, solvedColorsOriented) && controller.loaded);

    // 中央が異なる配置が（内部検証用に）入っていても、UI経由の1マス設定で中央は固定色へ揃う
    const rotatedCenters = simulateColors(solvedColorsOriented, ["x"]);
    await controller.setManualColors(rotatedCenters);
    check("内部検証用: 中央が異なる配置も判定可能（24通りの内部検証は維持）", !same([0, 1, 2, 3, 4, 5].map((f) => controller.manualColors[center(f)]), EXPECTED_CENTERS) && controller.manualAnalysis !== null);
    await controller.setManualCell(0, solvedColorsOriented[0]);
    check("UI経由の1マス設定では中央が初期方向の固定色へ揃う", same([0, 1, 2, 3, 4, 5].map((f) => controller.manualColors[center(f)]), EXPECTED_CENTERS));
    await controller.resetManualColors();
    await settle();

    // 計測用ランダム状態
    controller.solverLog.length = 0;
    const logBefore = controller.solverLog.length;
    document.querySelector("#pb-manual-random").click();
    await settle();
    check(
      "計測用ランダム状態: 有効な状態になり、中央は固定色・3Dに反映・ソルバー時間が記録される",
      controller.loaded && controller.manualAnalysis?.ok && same([0, 1, 2, 3, 4, 5].map((f) => controller.manualColors[center(f)]), EXPECTED_CENTERS) && controller.solverLog.length >= logBefore + 1 && (await controller.freshState()).pattern.isIdentical(controller.manualAnalysis.pattern),
      `log=${controller.solverLog.length}`,
    );
    const timing = document.querySelector("#pb-manual-timing").textContent;
    check("ソルバー処理時間（初回）が画面に表示される", timing.includes("初回") && timing.includes("2回目は未計測") && timing.includes("ms"), timing);
    document.querySelector("#pb-manual-random").click();
    await settle();
    const repeatTiming = document.querySelector("#pb-manual-timing").textContent;
    check("ソルバー処理時間（2回目・直近）も画面に表示される", controller.solverLog.length >= logBefore + 2 && repeatTiming.includes("2回目") && repeatTiming.includes("直近") && repeatTiming.includes("ms"), repeatTiming);
    await controller.resetManualColors();
    await settle();
  }

  // ---- Q69: 内部コマンドの非表示 ----
  async function groupHidden() {
    const section = document.querySelector("#playback");
    const hiddenRows = [document.querySelector("#debug-pb-setup-row"), document.querySelector("#debug-setup-row")];
    check("通常表示（?debug なし）では内部生成コマンドの行が非表示", hiddenRows.every((row) => row.hidden) && !location.search.includes("debug"));
    const cases = [
      { name: "A 完成状態から", method: "A", reverse: false, init: "" },
      { name: "B 完成状態へ", method: "B", reverse: false, init: "" },
      { name: "B 完成状態へ・逆手順", method: "B", reverse: true, init: "" },
      { name: "C 初期状態コマンド", method: "C", reverse: false, init: INIT },
      { name: "D 手動色指定", method: "D", reverse: false, init: "" },
    ];
    await toColorsState(["R", "U", "F2", "D'", "L", "B2", "R'", "U", "F"]);
    for (const item of cases) {
      await view.setCommand("R U R' U' F2 D L'", { startMethod: item.method, initialCommand: item.init, reverse: item.reverse });
      await settle();
      const text = section.innerText;
      check(
        `${item.name}: 内部の生成コマンドは画面に表示されない（内部データは保持）`,
        controller.setupText.length > setupAlg.length - 1 && !text.includes(controller.setupText) && !text.includes("生成手順") && !view.manual.statusText().includes("生成手順"),
        controller.setupText,
      );
    }
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
  }

  // ---- Q70: 途中で切り替えたら停止し、新しい初期状態へ戻る ----
  async function groupSwitchStops() {
    controller.setLoop(false);
    controller.setSpeed(1);
    const base = await toColorsState(["R", "U", "R'", "F2", "D'", "L", "B2"]);
    await view.setCommand(MAIN, { startMethod: "D", initialCommand: INIT, reverse: false });
    await settle();
    const actions = [
      {
        name: "開始方法 D→C",
        run: () => click("startC"),
        expect: () => patternOf(solved, tokensOf(INIT)),
      },
      {
        name: "逆手順の切替（C のまま）",
        run: () => {
          view.button("reverse").checked = true;
          fire(view.button("reverse"), "change");
        },
        expect: () => patternOf(solved, tokensOf(INIT)),
      },
      {
        name: "初期状態コマンドの変更（C）",
        run: () => {
          view.initialInput.value = "F2 U";
          fire(view.initialInput, "input");
        },
        expect: () => patternOf(solved, ["F2", "U"]),
      },
      {
        name: "開始方法 C→B",
        run: () => click("startB"),
        expect: () => patternOf(solved, inverseTokens(playedTokens(MAIN, true))),
      },
      {
        name: "開始方法 B→D（指定色配置）",
        run: () => click("startD"),
        expect: () => base.pattern,
      },
      {
        name: "色配置のリセット（D）",
        run: () => view.manual.resetButton.click(),
        expect: () => solved,
      },
      {
        name: "登録コマンドの変更",
        run: () => {
          view.input.value = "R U";
          fire(view.input, "input");
        },
        expect: () => solved,
      },
    ];
    for (const action of actions) {
      await startPlaying();
      action.run();
      await settle();
      const s = await controller.freshState();
      check(`${action.name}: 再生が停止し、新しい初期状態（開始位置）へ戻る`, !s.playing && !controller.userPlaying && s.atStart && s.timestamp === 0 && s.pattern.isIdentical(action.expect()), `playing=${s.playing} ts=${s.timestamp}`);
    }
    view.button("reverse").checked = false;
    fire(view.button("reverse"), "change");
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
    await settle();
  }

  // ---- Q71: 逆手順でも指定した初期状態を維持 ----
  async function groupReverseKeepsInitial() {
    controller.setLoop(false);
    controller.setSpeed(2);
    const base = await toColorsState(["R", "U", "R'", "F2", "D'", "L", "B2", "U'"]);
    const cases = [
      { name: "C 初期状態コマンド", method: "C", init: INIT, start: patternOf(solved, tokensOf(INIT)) },
      { name: "D 手動色指定", method: "D", init: "", start: base.pattern },
    ];
    for (const item of cases) {
      for (const reverse of [false, true]) {
        await view.setCommand(MAIN, { startMethod: item.method, initialCommand: item.init, reverse });
        await settle();
        const s = await controller.freshState();
        check(`${item.name} ${reverse ? "逆手順" : "通常"}: 開始状態は指定した初期状態のまま`, s.pattern.isIdentical(item.start) && s.atStart, "");
        click("play");
        await waitFor(() => controller.state().atEnd && !controller.userPlaying, 30000);
        await delay(100);
        const end = await controller.freshState();
        check(`${item.name} ${reverse ? "逆手順" : "通常"}: 再生終了時の状態 = 初期状態 + 実際に再生する手順`, end.pattern.isIdentical(patternOf(item.start, playedTokens(MAIN, reverse))), "");
      }
    }
    controller.setSpeed(1);
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
  }

  // ---- Q72: 空の初期状態コマンド = 完成状態 ----
  async function groupEmptyInitial() {
    controller.setLoop(false);
    for (const [name, text] of [["空", ""], ["半角空白・改行のみ", "  \n\t"], ["全角空白のみ", "\u3000\u3000"]]) {
      await view.setCommand(MAIN, { startMethod: "C", initialCommand: text, reverse: false });
      await settle();
      const s = await controller.freshState();
      check(`C + 初期状態コマンド${name}: 初期方向の完成状態として再生可能`, controller.loaded && s.pattern.isIdentical(solved) && !view.initialStatusIsError() && view.initialStatusText().includes("空"), view.initialStatusText());
    }
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
  }

  // ---- Q73: 開始方法を切り替えても入力済みの内容を保持 ----
  async function groupRetain() {
    controller.setLoop(false);
    const base = await toColorsState(["F", "U", "R2", "B'", "D", "L"]);
    const invalidInit = "R3 ( )";
    for (const init of [INIT, invalidInit]) {
      await view.setCommand(MAIN, { startMethod: "C", initialCommand: init, reverse: false });
      for (const method of ["A", "B", "D", "C", "D", "A"]) {
        click({ A: "startA", B: "startB", C: "startC", D: "startD" }[method]);
        await settle();
        check(
          `初期状態コマンド「${init}」: 開始方法 ${method} へ切替後も入力欄・内部値・色配置を保持`,
          view.initialInput.value === init && controller.initialCommand === init && same(controller.manualColors, base.colors),
          "",
        );
      }
    }
    // 不正な色配置も保持される
    const broken = [...base.colors];
    broken[0] = (broken[0] + 1) % 6;
    await controller.setManualColors(broken);
    for (const method of ["A", "D", "C", "B"]) {
      click({ A: "startA", B: "startB", C: "startC", D: "startD" }[method]);
      await settle();
      check(`不正な色配置も開始方法 ${method} へ切替後に保持される`, same(controller.manualColors, broken));
    }
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
  }

  // ---- Q74 / Q75: 全角空白・曲線アポストロフィ ----
  function asciiOf(text) {
    return text.replaceAll("\u3000", " ").replaceAll("\u2019", "'");
  }

  async function groupNormalize() {
    controller.setLoop(false);
    controller.setSpeed(1);
    // 解析結果が ASCII 等価な入力と一致（位置・手数・文字数）
    const alphabet = ["R", "U", "F", "x", "M", "r", "'", "2", " ", "\u3000", "\u2019", "\n", "Q", "(", "\t", "Ｒ", "’", "3"];
    let mismatches = 0;
    let detail = "";
    for (let i = 0; i < 1500; i++) {
      const length = Math.floor(rand() * 18);
      const text = Array.from({ length }, () => alphabet[Math.floor(rand() * alphabet.length)]).join("");
      const a = parseCommand(text);
      const b = parseCommand(asciiOf(text));
      const pos = (list) => list.map((m) => `${m.index}:${m.line}:${m.column}`).join("|");
      const ok =
        a.original === text &&
        a.ok === b.ok &&
        a.moveCount === b.moveCount &&
        a.playbackAlg === b.playbackAlg &&
        pos(a.moves) === pos(b.moves) &&
        pos(a.errors) === pos(b.errors) &&
        a.moves.every((m, k) => m.text === b.moves[k].text && m.text.length === (text.slice(m.index, m.index + m.text.length)).length) &&
        a.normalized.length === text.length;
      if (!ok) {
        mismatches++;
        detail ||= JSON.stringify(text);
      }
    }
    check("ランダム1500入力: 正規化しても手数・再生手順・エラー位置・強調位置が ASCII 等価入力と一致、元の文字列は不変", mismatches === 0, detail);

    const typed = "R\u2019\u3000U\u3000\u3000F2";
    const r = await view.setCommand(typed, { startMethod: "A", initialCommand: "", reverse: false });
    await settle();
    check(
      "再生: 全角空白・曲線アポストロフィ入りコマンドを読み込める（元の文字列は保持・手数3）",
      r.ok && controller.loaded && controller.total === 3 && controller.parsed.original === typed && view.input.value === typed && view.viewText() === typed && controller.parsed.playbackAlg === "R' U F2",
      `total=${controller.total}`,
    );
    const expectedHighlights = [
      { text: "R\u2019", offset: 0 },
      { text: "U", offset: 3 },
      { text: "F2", offset: 6 },
    ];
    for (let k = 1; k <= 3; k++) {
      click("stepForward");
      await waitFor(() => controller.state().done === k && !controller.state().stepping, 10000);
      await delay(60);
      const hl = view.highlighted();
      check(
        `${k}手目の強調位置が元の入力文字列と一致（${JSON.stringify(expectedHighlights[k - 1].text)}）`,
        hl.length === 1 && hl[0].text === expectedHighlights[k - 1].text && hl[0].offset === expectedHighlights[k - 1].offset && hl[0].sourceIndex === k - 1 && view.counterText() === `${k} / 3 手`,
        JSON.stringify(hl),
      );
    }
    const end = await controller.freshState();
    check("再生結果は ASCII の「R' U F2」と同じ状態", end.pattern.isIdentical(patternOf(solved, ["R'", "U", "F2"])));
    click("reset");
    await settle();

    // 初期状態コマンド（開始方法C）
    await view.setCommand(MAIN, { startMethod: "C", initialCommand: "R\u2019\u3000U\u3000F2", reverse: false });
    await settle();
    const s = await controller.freshState();
    check(
      "初期状態コマンドにも全角空白・曲線アポストロフィを使える（元の文字列は保持）",
      controller.loaded && !view.initialStatusIsError() && view.initialInput.value === "R\u2019\u3000U\u3000F2" && s.pattern.isIdentical(patternOf(solved, ["R'", "U", "F2"])),
      view.initialStatusText(),
    );

    // エラー位置が元の入力と一致
    const bad = "R\u2019\u3000Q\n\u3000F X";
    await view.setCommand(MAIN, { startMethod: "C", initialCommand: bad, reverse: false });
    await settle();
    const errs = controller.initialParsed.errors.map((e) => `${e.char}@${e.line}:${e.column}`).join(",");
    check("初期状態コマンドのエラー位置は元の入力文字列で数える（全角空白・曲線アポストロフィの後でもずれない）", errs === "Q@1:4,X@2:4" && view.initialStatusIsError() && view.initialStatusText().includes("1行4文字目「Q」"), `${errs} / ${view.initialStatusText()}`);
    const badMain = await view.setCommand("R\u2019\u3000Q U", { startMethod: "A", initialCommand: "", reverse: false });
    check("登録コマンドの不正位置も元の入力文字列で数える・再生不可", !badMain.ok && badMain.parsed.errors.length === 1 && badMain.parsed.errors[0].column === 4 && !controller.loaded && view.button("play").disabled);
    // 修飾子規則は変わらない
    const rules = [
      ["R2\u2019（2の後の曲線アポストロフィ）", "R2\u2019", false],
      ["先頭の曲線アポストロフィ", "\u2019R", false],
      ["曲線アポストロフィ2連続", "R\u2019\u2019", false],
      ["全角空白区切り・ASCIIアポストロフィ", "R'\u3000U'", true],
      ["全角英字は引き続き不正", "Ｒ", false],
    ];
    for (const [name, text, ok] of rules) {
      check(`規則は ASCII と同じ: ${name}`, parseCommand(text).ok === ok);
    }
    await view.setCommand(MAIN, { startMethod: "A", initialCommand: "", reverse: false });
  }

  // ---- スマホ向け表示・エラー表示 ----
  async function groupPhone() {
    const meta = document.querySelector('meta[name="viewport"]')?.content ?? "";
    check("viewport メタタグが device-width", meta.includes("width=device-width"), meta);
    check(
      "横スクロールが不要（ページ幅が画面幅を超えない）",
      document.documentElement.scrollWidth <= window.innerWidth + 1,
      `scrollWidth=${document.documentElement.scrollWidth} innerWidth=${window.innerWidth}`,
    );
    const net = document.querySelector("#pb-manual-net").getBoundingClientRect();
    const zoom = zoomCell(0).getBoundingClientRect();
    check("拡大編集のマスは展開図の1マスより大きく、タップしやすい（44px以上）", zoom.width >= 44 && zoom.height >= 44 && net.width / 12 < zoom.width, `zoom=${zoom.width.toFixed(0)}px net/12=${(net.width / 12).toFixed(0)}px`);
    const errorLog = document.querySelector("#error-log");
    check("検証用のエラー表示欄があり、エラーがなければ非表示", Boolean(errorLog) && errorLog.hidden, errorLog?.textContent ?? "");
  }

  async function runAll() {
    checks = [];
    results.innerHTML = "";
    summary.classList.remove("error");
    button.disabled = true;
    const savedLoop = controller.loop;
    const savedSpeed = controller.speed;
    const steps = [
      ["Q67/Q68: センター固定・初期表示・拡大編集・ソルバー時間", groupCenter],
      ["Q69: 内部生成コマンドは通常表示しない", groupHidden],
      ["Q70: 途中で切り替えると停止し新しい初期状態へ戻る", groupSwitchStops],
      ["Q71: 逆手順でも指定した初期状態を維持", groupReverseKeepsInitial],
      ["Q72: 空の初期状態コマンドは完成状態", groupEmptyInitial],
      ["Q73: 開始方法を切り替えても入力内容を保持", groupRetain],
      ["Q74/Q75: 全角空白・曲線アポストロフィ", groupNormalize],
      ["スマホ向け表示・エラー表示", groupPhone],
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

    window.__step38Results = {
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
