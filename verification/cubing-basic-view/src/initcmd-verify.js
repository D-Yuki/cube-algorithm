// STEP 3-6: 開始方法C「初期状態のコマンド指定」の自動検証。
// 期待値は再生側のコードを使わず、このファイル内の素朴な実装と KPattern、
// reference.js の独立した3D期待値モデルから作る。
import { Alg } from "cubing/alg";
import { applyMoves } from "./reference.js";
import { parseCommand } from "./notation.js";
import {
  EXPECTED_FACE_COLORS,
  delay,
  faceColors,
  inverseTokens,
  playedTokens,
  samePositions,
  snapshot,
  toMove,
  tokensOf,
  waitFor,
} from "./startstate-verify.js";

const SYMS = "RLFUDBrlfudbMESxyz".split("");
const LONG = Array.from({ length: 60 }, (_, i) => SYMS[(i * 7 + 3) % SYMS.length] + ["", "'", "2"][(i * 5) % 3]).join(" ");

const INITS = [
  { name: "基本回転", text: "R U F D L B" },
  { name: "逆回転", text: "R' U' F' D' L' B'" },
  { name: "180度回転", text: "R2 U2 F2 D2 L2 B2" },
  { name: "小文字2層", text: "r u' f2 l' d b2" },
  { name: "中間層", text: "M E' S2 M2 E S'" },
  { name: "全体回転", text: "x y' z2 x2" },
  { name: "混在", text: "r U R' x M' D2 S y' l B'" },
  { name: "空白・改行・タブ", text: "R  U\n\tF'\n  D2   " },
  { name: "空白なし", text: "RUF'D2" },
  { name: "長い(60手)", text: LONG },
  { name: "空", text: "" },
];
const MAINS = [
  { name: "R U R' U'", text: "R U R' U'" },
  { name: "全体回転・中間層を含む", text: "F R2 U x y' M2" },
  { name: "T-perm", text: "R U R' U' R' F R2 U' R' U' R U R' F'" },
];
const SHORT = "R U R'";
const SHORT_INIT = "F' x U2";
const DEFAULT_MAIN = "R U R' U'\nF R2 U x y' M2";

const INVALID_INITS = [
  ["R3", "R3"],
  ["Rw", "Rw"],
  ["括弧", "R U (R)"],
  ["R2'", "R2'"],
  ["全角", "ＲＵ"],
  // 変更理由: Q75 確定により、曲線アポストロフィ入り(R’ U)は不正ではなく有効入力になったため削除。
  ["曲線引用符の後ろに不正記号", "R’ Q"],
  ["コメント", "R # c"],
  ["未対応記号", "X"],
  ["2R", "2R"],
  ["2行目の不正", "R U\nF Q"],
];

export function initInitialCommandVerification({ player, controller, view, kpuzzle, setupAlg }) {
  const button = document.querySelector("#ic-run-all-button");
  const summary = document.querySelector("#ic-summary");
  const results = document.querySelector("#ic-results");
  const solved = kpuzzle.defaultPattern().applyAlg(setupAlg);

  let checks = [];
  let group = "";
  const check = (name, pass, detail = "") => {
    checks.push({ group, name, pass: Boolean(pass), detail: String(detail) });
    return Boolean(pass);
  };

  const patternOf = (base, list) => base.applyAlg(new Alg(list.join(" ")));
  const startC = (init) => patternOf(solved, tokensOf(init));
  const click = (name) => view.button(name).click();
  const useC = (main, init, reverse = false) => view.setCommand(main, { startMethod: "C", initialCommand: init, reverse });

  async function jumpEnd() {
    await controller.pause();
    controller.model.timestampRequest.set("end");
    await controller.model.detailedTimelineInfo.get();
    return controller.model.currentPattern.get();
  }

  // 入力欄への実際の入力（リアルタイム入力チェック経路）を再現する。
  async function typeInitial(text) {
    view.initialInput.value = text;
    view.initialInput.dispatchEvent(new Event("input"));
    await controller.whenIdle();
    await delay(60);
  }

  // ---- 1. 適用順序と開始・終了状態 ----
  async function groupOrder() {
    const normalStarts = new Map();
    for (const init of INITS) {
      for (const main of MAINS) {
        for (const reverse of [false, true]) {
          const label = `初期[${init.name}] × 登録[${main.name}] × ${reverse ? "逆手順" : "通常"}`;
          await useC(main.text, init.text, reverse);
          const state = await controller.freshState();
          const played = playedTokens(main.text, reverse);
          const wantStart = startC(init.text);
          const wantEnd = patternOf(wantStart, played);
          const problems = [];
          if (!state.pattern.isIdentical(wantStart) || !controller.startPattern.isIdentical(wantStart)) {
            problems.push("開始状態が「初期方向→初期状態コマンド」と不一致");
          }
          if (!state.atStart || state.timestamp !== 0 || state.playing || state.midMove || state.started !== 0) {
            problems.push(`生成時にアニメーション/再生(ts=${state.timestamp})`);
          }
          const initTokens = tokensOf(init.text);
          const wantSetup = initTokens.length ? `${setupAlg} ${initTokens.join(" ")}` : setupAlg;
          if (controller.setupText !== wantSetup) {
            problems.push(`生成手順が不一致(${controller.setupText})`);
          }
          if (state.total !== played.length) {
            problems.push(`手数に初期状態が含まれている(total=${state.total})`);
          }
          const key = `${init.name}|${main.name}`;
          if (reverse) {
            if (!normalStarts.get(key)?.isIdentical(state.pattern)) {
              problems.push("逆手順で開始状態が変わった");
            }
          } else {
            normalStarts.set(key, state.pattern);
          }
          const end = await jumpEnd();
          if (!end.isIdentical(wantEnd)) {
            problems.push("終了状態が「開始状態→登録コマンド」と不一致");
          }
          // 負の対照: 登録コマンドを先に、初期状態コマンドを後に適用する誤った順序
          const wrongEnd = patternOf(patternOf(solved, played), tokensOf(init.text));
          const distinguishable = !wrongEnd.isIdentical(wantEnd);
          if (distinguishable && end.isIdentical(wrongEnd)) {
            problems.push("誤った適用順序と一致している");
          }
          // 負の対照: 初期方向より先に初期状態コマンドを適用する誤った順序
          const wrongStart = patternOf(kpuzzle.defaultPattern(), tokensOf(init.text)).applyAlg(setupAlg);
          if (!wrongStart.isIdentical(wantStart) && state.pattern.isIdentical(wrongStart)) {
            problems.push("初期方向より先に初期状態を適用している");
          }
          await controller.reset();
          const back = await controller.freshState();
          if (!back.pattern.isIdentical(wantStart) || !back.atStart) {
            problems.push("リセット後が初期状態でない");
          }
          check(label, problems.length === 0, problems.join(" / ") || `順序区別可=${distinguishable}`);
        }
      }
    }
  }

  // ---- 2. 3D と内部状態の一致 ----
  async function group3d() {
    player.scrollIntoView({ block: "center" });
    let puzzleObject = null;
    try {
      puzzleObject = await Promise.race([player.experimentalCurrentThreeJSPuzzleObject(), delay(10000).then(() => null)]);
    } catch {
      puzzleObject = null;
    }
    if (!check("3D オブジェクトを取得できる", puzzleObject)) {
      return;
    }
    const render = async () => {
      await delay(80);
      return snapshot(puzzleObject);
    };
    await useC("R", "");
    const solved3d = await render();
    const colors = faceColors(puzzleObject);
    check(
      "空の初期状態コマンド: 初期方向の完成状態（U=緑・F=白、各面9枚単色）",
      Object.entries(EXPECTED_FACE_COLORS).every(([face, hex]) => colors[face].size === 1 && colors[face].get(hex) === 9),
    );
    for (const init of INITS) {
      for (const main of MAINS.slice(0, 2)) {
        for (const reverse of [false, true]) {
          await useC(main.text, init.text, reverse);
          const start = await render();
          const wantStart = applyMoves(solved3d, tokensOf(init.text).map(toMove));
          await controller.pause();
          controller.model.timestampRequest.set("end");
          await controller.model.detailedTimelineInfo.get();
          const end = await render();
          const wantEnd = applyMoves(wantStart, playedTokens(main.text, reverse).map(toMove));
          const problems = [];
          if (!samePositions(start, wantStart)) {
            problems.push("3D開始状態が期待と不一致");
          }
          if (!samePositions(end, wantEnd)) {
            problems.push("3D終了状態が期待と不一致");
          }
          await controller.reset();
          check(`3D 初期[${init.name}] × 登録[${main.name}] × ${reverse ? "逆手順" : "通常"}`, problems.length === 0, problems.join(" / "));
        }
      }
    }
  }

  // ---- 3. 実再生・1手送り・1手戻し・リセット・繰り返し ----
  async function groupPlayback() {
    controller.setLoop(false);
    controller.setSpeed(2);
    for (const reverse of [false, true]) {
      const label = reverse ? "逆手順" : "通常";
      await useC(SHORT, SHORT_INIT, reverse);
      const played = playedTokens(SHORT, reverse);
      const start = startC(SHORT_INIT);

      click("play");
      await waitFor(() => controller.playing);
      await controller.whenIdle();
      await delay(100);
      let s = await controller.freshState();
      check(`${label}: 再生の終了状態 = 初期状態 + 登録コマンド`, s.pattern.isIdentical(patternOf(start, played)) && s.atEnd && !s.playing);
      click("reset");
      await controller.whenIdle();
      s = await controller.freshState();
      check(`${label}: リセットで指定した初期状態へ`, s.pattern.isIdentical(start) && s.atStart && !s.playing);

      let ok = true;
      let detail = "";
      for (let i = 1; i <= played.length; i++) {
        click("stepForward");
        await controller.whenIdle();
        s = await controller.freshState();
        const [mark] = view.highlighted();
        if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i || view.counterTotal() !== played.length) {
          ok = false;
          detail = `進む${i}手目で不一致`;
        }
        const sourceIndex = reverse ? played.length - i : i - 1;
        if (!mark || mark.sourceIndex !== sourceIndex) {
          ok = false;
          detail += ` 強調不一致(${JSON.stringify(mark)})`;
        }
      }
      check(`${label}: 1手進む（初期状態は手数・強調に含まれない）`, ok, detail);
      ok = true;
      detail = "";
      for (let i = played.length - 1; i >= 0; i--) {
        click("stepBack");
        await controller.whenIdle();
        s = await controller.freshState();
        if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i) {
          ok = false;
          detail = `戻る→${i}手目で不一致`;
        }
      }
      s = await controller.freshState();
      check(`${label}: 1手戻るで指定した初期状態まで戻る`, ok && s.atStart && s.pattern.isIdentical(start), detail);

      controller.setLoop(true);
      click("play");
      await waitFor(() => controller.loopStarts.length >= 3, 30000);
      const starts = controller.loopStarts.slice(0, 3);
      click("pause");
      controller.setLoop(false);
      await controller.whenIdle();
      check(`${label}: 繰り返し3周とも指定した初期状態から再開`, starts.length === 3 && starts.every((item) => item.identical), JSON.stringify(starts));
      await controller.reset();
    }

    // 通常 ⇄ 逆手順を再生中に切り替えても、指定した初期状態を維持する
    await useC(SHORT, SHORT_INIT, false);
    click("play");
    await waitFor(() => controller.playing && controller.state().started >= 1, 8000);
    const reverseBox = view.button("reverse");
    reverseBox.checked = true;
    reverseBox.dispatchEvent(new Event("change"));
    await controller.whenIdle();
    await delay(300);
    let s = await controller.freshState();
    check(
      "再生中に通常→逆手順へ切替: 停止し、指定した初期状態を維持",
      !s.playing && s.atStart && s.timestamp === 0 && s.pattern.isIdentical(startC(SHORT_INIT)) && controller.reverse && controller.startMethod === "C",
    );
    reverseBox.checked = false;
    reverseBox.dispatchEvent(new Event("change"));
    await controller.whenIdle();
    s = await controller.freshState();
    check("逆手順→通常へ戻しても同じ初期状態", s.pattern.isIdentical(startC(SHORT_INIT)) && s.atStart && !s.playing);
  }

  // ---- 4. 開始方法 A/B/C の切替と入力値の保持 ----
  async function groupSwitching() {
    controller.setLoop(false);
    controller.setSpeed(1);
    const main = MAINS[2].text;
    const init = "R U' F2 x M";
    await useC(main, init);
    const expectedStart = {
      A: solved,
      B: patternOf(solved, inverseTokens(playedTokens(main, false))),
      C: startC(init),
    };
    const buttonOf = { A: "startA", B: "startB", C: "startC" };
    const order = ["A", "C", "B", "C", "A", "B", "C"];
    for (const [i, method] of order.entries()) {
      if (i > 0) {
        click("play");
        await waitFor(() => controller.playing && controller.state().started >= 2, 8000);
      }
      view.button(buttonOf[method]).click();
      await controller.whenIdle();
      await delay(300);
      const s = await controller.freshState();
      check(
        `切替 → ${method}: 停止して ${method} の初期状態へ・入力済みの初期状態コマンドを保持`,
        !s.playing &&
          s.atStart &&
          s.timestamp === 0 &&
          s.pattern.isIdentical(expectedStart[method]) &&
          controller.startMethod === method &&
          view.initialInput.value === init &&
          controller.initialCommand === init &&
          view.button(buttonOf[method]).getAttribute("aria-pressed") === "true",
        `ts=${s.timestamp} playing=${s.playing}`,
      );
    }

    // リアルタイム入力: Cでは開始状態が即時更新、A/Bでは開始状態は変わらず入力値だけ保持
    await typeInitial("R2 F'");
    let s = await controller.freshState();
    check("C: 初期状態コマンドを入力すると開始状態がリアルタイムで更新", s.pattern.isIdentical(startC("R2 F'")) && view.initialStatusText().includes("2手") && !view.initialStatusIsError());
    view.button("startA").click();
    await controller.whenIdle();
    await typeInitial("U D'");
    s = await controller.freshState();
    check("A: 初期状態コマンドを編集しても開始状態は完成状態のまま・入力値は保持", s.pattern.isIdentical(solved) && controller.initialCommand === "U D'" && view.initialInput.value === "U D'");
    view.button("startB").click();
    await controller.whenIdle();
    s = await controller.freshState();
    check("B: 初期状態コマンドの影響を受けない・入力値は保持", s.pattern.isIdentical(expectedStart.B) && view.initialInput.value === "U D'");
    view.button("startC").click();
    await controller.whenIdle();
    s = await controller.freshState();
    check("Cへ戻すと保持していた初期状態コマンドが適用される", s.pattern.isIdentical(startC("U D'")) && s.atStart);

    // 空の初期状態コマンド = 初期方向の完成状態と同等
    await typeInitial("");
    s = await controller.freshState();
    const a = await useC(main, "", false);
    check(
      "C: 空の初期状態コマンドは初期方向の完成状態と同等（開始状態・生成手順とも一致、再生可能）",
      a.ok && s.pattern.isIdentical(solved) && controller.setupText === setupAlg && controller.loaded && !view.initialStatusIsError(),
    );
    const endEmpty = await jumpEnd();
    check("C(空): 終了状態は完成状態 + 登録コマンド", endEmpty.isIdentical(patternOf(solved, tokensOf(main))));
    await controller.reset();
  }

  // ---- 5. 入力チェック ----
  async function groupValidation() {
    controller.setLoop(false);
    const main = "R U R' U'";
    for (const [name, bad] of INVALID_INITS) {
      await useC(main, "");
      await typeInitial(bad);
      const s = await controller.freshState();
      const message = view.initialStatusText();
      const reference = parseCommand(bad);
      const first = reference.errors[0];
      click("play");
      click("stepForward");
      await delay(400);
      const after = await controller.freshState();
      check(
        `C + 不正[${name}]: 再生禁止・エラー表示（位置付き）`,
        !controller.loaded &&
          view.button("play").disabled &&
          view.button("stepForward").disabled &&
          !after.playing &&
          after.timestamp === 0 &&
          view.initialStatusIsError() &&
          message.includes(`${first.line}行${first.column}文字目`) &&
          s.pattern.isIdentical(solved),
        `${message} / loaded=${controller.loaded}`,
      );
      view.button("startA").click();
      await controller.whenIdle();
      const sa = await controller.freshState();
      check(`A + 不正な初期状態コマンド[${name}]: Aは影響を受けず再生可能（エラーは表示のまま）`, controller.loaded && sa.pattern.isIdentical(solved) && !view.button("play").disabled && view.initialStatusIsError());
      view.button("startB").click();
      await controller.whenIdle();
      check(`B + 不正な初期状態コマンド[${name}]: Bは影響を受けず再生可能`, controller.loaded && !view.button("play").disabled);
      view.button("startC").click();
      await controller.whenIdle();
      check(`Cへ戻すと再び再生禁止[${name}]`, !controller.loaded && view.button("play").disabled);
      await typeInitial("R U");
      const fixed = await controller.freshState();
      check(`[${name}] 正しい入力へ直すと再び再生可能になり、開始状態が反映`, controller.loaded && !view.button("play").disabled && fixed.pattern.isIdentical(startC("R U")) && !view.initialStatusIsError());
    }

    // 初期状態コマンドは正しいが登録コマンドが不正/空
    for (const [name, text] of [["空", ""], ["不正(R3)", "R3"]]) {
      await useC(text, "R U");
      check(`C + 初期状態は正常・登録コマンド${name}: 再生禁止`, !controller.loaded && view.button("play").disabled && !view.initialStatusIsError());
    }
    await useC(main, "");
  }

  // ---- 6. 独立管理・既存パーサー再利用・元の文字列の不変 ----
  async function groupIndependence() {
    const main = "R U R' U'\nF R2 U x y' M2";
    const init = "  r U2\n\tx   M' ";
    await useC(main, init);
    check("登録コマンドの表示に初期状態コマンドは含まれない", view.viewText() === main && !view.viewText().includes("r U2"));
    check("手数は登録コマンドのみ（10手）", view.counterTotal() === 10 && controller.total === 10);
    check("入力欄の文字列は元のまま（空白・改行・タブを含む）", view.input.value === main && view.initialInput.value === init && controller.initialCommand === init && controller.parsed.original === main);
    check(
      "初期状態コマンドの解析は STEP 3-3 の parseCommand と同一結果",
      JSON.stringify(controller.initialParsed) === JSON.stringify(parseCommand(init)) && controller.initialParsed.original === init,
    );
    click("stepForward");
    await controller.whenIdle();
    const [mark] = view.highlighted();
    check("1手進むの強調は登録コマンドの1手目（初期状態の手は強調されない）", view.highlighted().length === 1 && mark.sourceIndex === 0 && mark.text === "R" && mark.offset === 0);
    click("reset");
    await controller.whenIdle();
    check("リセット後は強調なし・0手", view.highlighted().length === 0 && view.counterCurrent() === 0);
    await typeInitial("F B'");
    check("初期状態コマンドを編集しても登録コマンドは変更されない", view.input.value === main && controller.parsed.original === main && view.viewText() === main);
    await view.setCommand(DEFAULT_MAIN, { startMethod: "A", initialCommand: "", reverse: false });
    check("検証後は開始方法A・初期状態コマンド空へ戻した", controller.startMethod === "A" && controller.initialCommand === "");
  }

  async function runAll() {
    checks = [];
    results.innerHTML = "";
    summary.classList.remove("error");
    button.disabled = true;
    const savedLoop = controller.loop;
    const savedSpeed = controller.speed;
    const steps = [
      ["初期方向→初期状態コマンド→登録コマンドの適用順序", groupOrder],
      ["3Dと内部状態の一致", group3d],
      ["通常/逆手順・1手送り/戻し・リセット・繰り返し", groupPlayback],
      ["開始方法A/B/Cの切替と入力値の保持", groupSwitching],
      ["入力チェック（不正・空）", groupValidation],
      ["独立管理・パーサー再利用・文字列不変", groupIndependence],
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

    window.__step36Results = {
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
