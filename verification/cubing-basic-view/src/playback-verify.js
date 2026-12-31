// STEP 3-4: 再生制御の自動検証。
// 期待値は再生側のコード（buildSequence / locate）を使わず、このファイル内の素朴な実装と
// cubing.js の KPattern（初期状態 + 期待する手順の適用結果）から作り、実際の cubing.js の状態と照合する。
import { Alg } from "cubing/alg";
import { SPEEDS } from "./playback.js";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TOKEN = /[RLFUDBrlfudbMESxyz](?:'|2)?/g;
const naiveTokens = (text) => [...text.matchAll(TOKEN)].map((match) => ({ text: match[0], index: match.index }));
const naiveInverse = (token) => token[0] + (token.length === 1 ? "'" : token[1] === "'" ? "" : "2");
const lineColumn = (text, index) => {
  const before = text.slice(0, index);
  return { line: before.split("\n").length, column: index - (before.lastIndexOf("\n") + 1) + 1 };
};

const COMMANDS = {
  main: "R U R' U'\nF R2 U x y' M2", // 10手。R2（180度）と x/y'（全体回転）、M2（中間層180度）を含む
  short: "R U", // 2手。速度・繰り返し用（所要 2000ms）
  reverse: "R U R' U2 F x", // 6手。逆手順用
  spaced: "R  U\n\tR'   U'\nF2", // 連続空白・タブ・改行
  tight: "RUR'U'", // 空白なし
  padded: "  R U  \n\n F  \n", // 先頭・末尾・空行
};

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

export function initPlaybackVerification({ controller, view, kpuzzle, setupAlg }) {
  const button = document.querySelector("#pb-run-all-button");
  const summary = document.querySelector("#pb-summary");
  const results = document.querySelector("#pb-results");
  const initial = kpuzzle.defaultPattern().applyAlg(setupAlg);

  let checks = [];
  let group = "";
  let currentText = "";
  let currentReverse = false;

  const check = (name, pass, detail = "") => {
    checks.push({ group, name, pass: Boolean(pass), detail: String(detail) });
    return Boolean(pass);
  };

  const expectedTexts = (text, reverse) => {
    const tokens = naiveTokens(text).map((token) => token.text);
    return reverse ? tokens.reverse().map(naiveInverse) : tokens;
  };
  const prefixPattern = (texts, count) => initial.applyAlg(new Alg(texts.slice(0, count).join(" ")));

  async function useCommand(text, { reverse = false, speed = 2, loop = false } = {}) {
    controller.setLoop(loop);
    controller.setSpeed(speed);
    await view.setCommand(text, { reverse });
    currentText = text;
    currentReverse = reverse;
  }

  const click = (name) => view.button(name).click();

  // 停止位置（手の境界）での状態を、期待パターン・位置導出・画面表示のすべてで確認する。
  async function assertAt(label, count) {
    const texts = expectedTexts(currentText, currentReverse);
    const tokens = naiveTokens(currentText);
    const total = texts.length;
    const state = await controller.freshState();
    const problems = [];
    if (!state.pattern.isIdentical(prefixPattern(texts, count))) {
      problems.push("KPatternが期待状態と不一致");
    }
    if (state.done !== count || state.midMove) {
      problems.push(`位置導出が${count}手完了でない(done=${state.done}, mid=${state.midMove})`);
    }
    if (state.playing || state.stepping) {
      problems.push("再生が止まっていない");
    }
    if (view.counterCurrent() !== count || view.counterTotal() !== total) {
      problems.push(`表示が ${view.counterCurrent()}/${view.counterTotal()}`);
    }
    const highlighted = view.highlighted();
    if (count === 0) {
      if (highlighted.length !== 0) {
        problems.push("開始前なのに強調がある");
      }
    } else {
      const sourceIndex = currentReverse ? total - count : count - 1;
      const expected = tokens[sourceIndex];
      const position = lineColumn(currentText, expected.index);
      const [mark] = highlighted;
      if (highlighted.length !== 1) {
        problems.push(`強調が${highlighted.length}個`);
      } else if (
        mark.sourceIndex !== sourceIndex ||
        mark.text !== expected.text ||
        mark.offset !== expected.index ||
        mark.line !== position.line ||
        mark.column !== position.column ||
        view.viewText().slice(mark.offset, mark.offset + mark.text.length) !== expected.text
      ) {
        problems.push(`強調位置不一致(実際=${JSON.stringify(mark)} 期待=${sourceIndex}:${expected.text}@${expected.index})`);
      }
    }
    return check(label, problems.length === 0, problems.join(" / ") || `${count}/${total}手`);
  }

  const settle = () => controller.whenIdle();

  async function forwardAndBack(label, text, reverse) {
    await useCommand(text, { reverse });
    const total = naiveTokens(text).length;
    await assertAt(`${label}: 読込直後(0手)`, 0);
    for (let k = 1; k <= total; k++) {
      click("stepForward");
      await settle();
      await assertAt(`${label}: 1手進む → ${k}手`, k);
    }
    for (let k = total - 1; k >= 0; k--) {
      click("stepBack");
      await settle();
      await assertAt(`${label}: 1手戻る → ${k}手`, k);
    }
  }

  async function groupApi() {
    group = "1. API・読み込み・自動再生なし";
    await useCommand(COMMANDS.main);
    const model = controller.model;
    const indexer = await model.indexer.get();
    check("indexer.numAnimatedLeaves / indexToMoveStartTimestamp / timeRange が使える", typeof indexer.numAnimatedLeaves === "function" && typeof indexer.indexToMoveStartTimestamp === "function");
    const tokens = naiveTokens(COMMANDS.main);
    check("手数 = コマンドの手数（R2・x・y'・M2を各1手）", indexer.numAnimatedLeaves() === tokens.length && controller.total === tokens.length, `${indexer.numAnimatedLeaves()}手`);
    const increasing = controller.boundaries.every((value, index, array) => index === 0 || value > array[index - 1]);
    check("手の境界時刻が単調増加（N+1個）", increasing && controller.boundaries.length === tokens.length + 1, controller.boundaries.join(","));
    const leafProblems = [];
    tokens.forEach((token, index) => {
      const leaf = indexer.getAnimLeaf(index);
      if (leaf.toString() !== token.text) {
        leafProblems.push(`${index}:${leaf}≠${token.text}`);
      }
      const duration = controller.boundaries[index + 1] - controller.boundaries[index];
      const expected = token.text.endsWith("2") ? 1500 : 1000;
      if (duration !== expected) {
        leafProblems.push(`${token.text}の所要=${duration}ms≠${expected}`);
      }
    });
    check("各手が1つのアニメーション単位（180度回転も全体回転も1手）", leafProblems.length === 0, leafProblems.join(" / "));
    check("再生用データが期待どおり（空白区切り1手ずつ）", controller.sequence.alg === expectedTexts(COMMANDS.main, false).join(" "), controller.sequence.alg);

    await assertAt("読み込み直後は開始状態（初期状態・0手）", 0);
    const before = await controller.freshState();
    await delay(1200);
    const after = await controller.freshState();
    check("再生ボタンを押すまで自動再生されない（1.2秒後も停止・開始位置）", !after.playing && after.timestamp === before.timestamp && after.atStart && after.pattern.isIdentical(initial), `t=${after.timestamp}`);
  }

  async function groupStepping() {
    group = "2. 1手進む・1手戻る（全手で期待状態と照合）";
    await forwardAndBack("通常(10手)", COMMANDS.main, false);

    // 範囲外
    await useCommand(COMMANDS.main);
    click("stepBack");
    click("stepBack");
    click("stepBack");
    await settle();
    await assertAt("先頭で1手戻るを3回押しても0手のまま", 0);
    for (let k = 0; k < 10; k++) {
      click("stepForward");
    }
    await settle();
    await assertAt("10回連打で最後(10手)に到達", 10);
    click("stepForward");
    click("stepForward");
    click("stepForward");
    await settle();
    await assertAt("最後で1手進むを3回押しても10手のまま", 10);
    click("stepBack");
    await settle();
    await assertAt("最後から1手戻る → 9手", 9);

    // 1手の数え方
    await useCommand(COMMANDS.main);
    for (let k = 0; k < 5; k++) {
      click("stepForward");
    }
    await settle();
    const r2Before = await controller.freshState();
    click("stepForward");
    await settle();
    const r2After = await controller.freshState();
    check("R2(180度)は1回の1手進むで進む（5手→6手）", r2Before.done === 5 && r2After.done === 6 && controller.sequence.steps[5].text === "R2");
    await assertAt("R2適用後の状態が期待どおり", 6);
    click("stepForward");
    await settle();
    const rotationBefore = controller.sequence.steps[7].text;
    click("stepForward");
    await settle();
    check("全体回転 x は1手として数える（7手→8手）", rotationBefore === "x" && (await controller.freshState()).done === 8);
    await assertAt("x適用後の状態が期待どおり", 8);
    click("stepForward");
    await settle();
    await assertAt("y' を1手として数える（9手）", 9);
  }

  async function groupPauseResume() {
    group = "3. 再生・一時停止・再開・リセット";
    await useCommand(COMMANDS.main, { speed: 2 });
    const total = 10;
    click("play");
    await delay(300);
    const playing = await controller.freshState();
    check("再生ボタンで再生が始まる（再生中・位置が進む）", playing.playing && playing.timestamp > 0, `t=${Math.round(playing.timestamp)}ms`);
    const moving = playing.moveInfo.currentMoves[0];
    const highlighted = view.highlighted();
    check(
      "再生中の強調・手数表示が cubing.js の実行中の手と一致",
      Boolean(moving) && highlighted.length === 1 && highlighted[0].text === moving.move.toString() && view.counterCurrent() === playing.moveInfo.patternIndex + 1,
      `cubing=${moving?.move} / 強調=${highlighted[0]?.text} / 表示=${view.counterCurrent()}`,
    );
    click("pause");
    await delay(150);
    const paused1 = await controller.freshState();
    await delay(500);
    const paused2 = await controller.freshState();
    check("一時停止で停止し、位置が動かない", !paused1.playing && !paused2.playing && paused1.timestamp === paused2.timestamp, `t=${Math.round(paused1.timestamp)}→${Math.round(paused2.timestamp)}`);
    check("一時停止中は手の途中（実行中）として表示が維持される", paused2.midMove && view.counterCurrent() === paused2.started, `started=${paused2.started}`);
    click("play");
    await delay(200);
    const resumed = await controller.freshState();
    check("再開で停止位置から続く（巻き戻らない）", resumed.playing && resumed.timestamp > paused2.timestamp, `${Math.round(paused2.timestamp)}→${Math.round(resumed.timestamp)}`);
    await waitFor(() => controller.state().atEnd && !controller.state().playing, 20000);
    await delay(100);
    const finished = await controller.freshState();
    check("途中停止・再開を経て最後まで再生すると全手適用状態になる", finished.pattern.isIdentical(prefixPattern(expectedTexts(COMMANDS.main, false), total)) && finished.done === total, `done=${finished.done}`);
    await assertAt("再生完了後の表示（10手・最後の手を強調）", total);
    await delay(600);
    check("再生完了後に自動で再開しない（繰り返しOFF）", !(await controller.freshState()).playing && controller.state().userPlaying === false);

    // 途中停止からの1手送り
    await useCommand(COMMANDS.main, { speed: 2 });
    click("play");
    await delay(300);
    click("pause");
    await delay(150);
    const mid = await controller.freshState();
    click("stepForward");
    await settle();
    check("手の途中で停止 → 1手進むは、その手を完了させる位置へ進む", mid.midMove && mid.started === 1, `停止時 started=${mid.started}`);
    await assertAt("途中停止からの1手進む → 1手完了", 1);
    click("play");
    await delay(300);
    click("pause");
    await delay(150);
    const mid2 = await controller.freshState();
    click("stepBack");
    await settle();
    check("手の途中で停止 → 1手戻るは、その手の開始位置へ戻る", mid2.midMove, `停止時 started=${mid2.started}`);
    await assertAt("途中停止からの1手戻る → その手の開始位置", mid2.started - 1);

    // リセット
    await useCommand(COMMANDS.main, { speed: 2 });
    click("play");
    await delay(600);
    click("reset");
    await settle();
    await assertAt("再生中のリセットで開始状態(0手・初期パターン)に戻る", 0);
    await delay(600);
    await assertAt("リセット後に遅れて再生・位置変更されない", 0);
    await useCommand(COMMANDS.main, { speed: 2 });
    for (let k = 0; k < 4; k++) {
      click("stepForward");
    }
    await settle();
    click("reset");
    await settle();
    await assertAt("途中位置(4手)からのリセットで開始状態へ戻る", 0);
    click("play");
    await delay(200);
    check("リセット後の再生が開始状態から始まる", (await controller.freshState()).moveInfo.patternIndex === 0 && view.counterCurrent() === 1);
    click("reset");
    await settle();
  }

  async function groupSpeeds() {
    group = "4. 速度5段階（所要時間を実測）";
    await useCommand(COMMANDS.short, { speed: 1 });
    const duration = controller.boundaries[2] - controller.boundaries[0];
    for (const speed of SPEEDS) {
      click("reset");
      await settle();
      view.speedButton(speed).click();
      const tempo = await controller.model.tempoScale.get();
      check(`${speed}倍: tempoScale が ${speed} に設定される`, tempo === speed && view.speedButton(speed).getAttribute("aria-pressed") === "true", `tempoScale=${tempo}`);
      const startedAt = performance.now();
      click("play");
      await waitFor(() => controller.state().atEnd, 30000, 5);
      const elapsed = performance.now() - startedAt;
      const expected = duration / speed;
      const tolerance = Math.max(expected * 0.15, 150);
      await settle();
      const end = await controller.freshState();
      check(`${speed}倍: 実測 ${Math.round(elapsed)}ms ≈ 期待 ${Math.round(expected)}ms (±${Math.round(tolerance)}ms)`, Math.abs(elapsed - expected) <= tolerance, `比=${(elapsed / expected).toFixed(3)}`);
      check(`${speed}倍: 終了状態が期待どおり`, end.pattern.isIdentical(prefixPattern(expectedTexts(COMMANDS.short, false), 2)));
    }
    let rejected = false;
    try {
      controller.setSpeed(3);
    } catch {
      rejected = true;
    }
    check("対象外の速度(3倍)は受け付けない", rejected && controller.speed === 2, `speed=${controller.speed}`);
    click("reset");
    await settle();
  }

  async function groupRepeat() {
    group = "5. 繰り返し再生（毎回初期状態から）";
    await useCommand(COMMANDS.short, { speed: 2, loop: true });
    const restartTimestamps = [];
    let lastCount = 0;
    const unsubscribe = controller.subscribe((state) => {
      if (state.loopCount !== lastCount) {
        lastCount = state.loopCount;
        restartTimestamps.push(state.timestamp);
      }
    });
    click("play");
    await waitFor(() => controller.loopCount >= 3, 30000, 20);
    click("pause");
    await delay(150);
    unsubscribe();
    check("繰り返しで3周以上再生された", controller.loopCount >= 3, `loopCount=${controller.loopCount}`);
    check("各周の開始時点の KPattern が初期状態と一致", controller.loopStarts.length >= 3 && controller.loopStarts.every((item) => item.identical), JSON.stringify(controller.loopStarts));
    check("各周の再開は先頭(timestamp≒0)から", restartTimestamps.length >= 3 && restartTimestamps.every((value) => value < 100), restartTimestamps.map(Math.round).join(","));
    const paused = await controller.freshState();
    check("繰り返し中の一時停止で停止する", !paused.playing && !controller.state().userPlaying);
    await delay(1200);
    check("停止後は周回が進まない", controller.loopCount === lastCount && !(await controller.freshState()).playing);

    click("reset");
    await settle();
    check("リセットで周回数が0に戻る", controller.loopCount === 0 && controller.loopStarts.length === 0);
    click("play");
    await delay(300);
    view.button("loop").click(); // 繰り返しをOFFにすると、今回の再生で終了する
    await waitFor(() => controller.state().atEnd, 10000, 10);
    await delay(1500);
    const stopped = await controller.freshState();
    check("繰り返しOFFにすると最後で止まる（再開しない）", !stopped.playing && stopped.done === 2 && stopped.pattern.isIdentical(prefixPattern(expectedTexts(COMMANDS.short, false), 2)), `done=${stopped.done}`);
    check("繰り返しOFF時にチェックボックス表示が連動", view.button("loop").checked === false && controller.loop === false);
    click("reset");
    await settle();
  }

  async function groupReverse() {
    group = "6. 逆手順再生";
    const forward = expectedTexts(COMMANDS.reverse, false);
    const reversed = expectedTexts(COMMANDS.reverse, true);
    await useCommand(COMMANDS.reverse, { reverse: true });
    const originalSnapshot = JSON.stringify(controller.parsed.moves);
    const originalText = view.input.value;

    check("逆手順は「順序を逆にして各回転を反転」した並びになる", controller.sequence.alg === reversed.join(" "), controller.sequence.alg);
    const cubingInverse = new Alg(forward.join(" ")).invert().toString().replaceAll("2'", "2"); // cubing.js は U2 の反転を U2' と表記する（同じ回転）
    check("cubing.js の Alg.invert() の結果と一致", controller.sequence.alg === cubingInverse, cubingInverse);
    check("180度回転(U2)は反転しても U2 のまま", controller.sequence.steps.some((step) => step.text === "U2"));
    const algebraic = initial.applyAlg(new Alg(forward.join(" "))).applyAlg(new Alg(controller.sequence.alg));
    check("通常→逆手順を続けて適用すると初期状態に戻る（代数的確認）", algebraic.isIdentical(initial));
    check("画面の元コマンド表示は元の文字列のまま（反転されない）", view.viewText() === COMMANDS.reverse && view.input.value === COMMANDS.reverse);

    await forwardAndBack("逆手順(6手)", COMMANDS.reverse, true);

    await useCommand(COMMANDS.reverse, { reverse: true });
    click("play");
    await delay(300);
    click("pause");
    await delay(150);
    const mid = await controller.freshState();
    const moving = mid.moveInfo.currentMoves[0];
    check("逆手順の再生中の強調が、実際に動いている手(反転後)に対応する元の手を指す", Boolean(moving) && view.highlighted().length === 1 && view.highlighted()[0].sourceIndex === 5 && moving.move.toString() === reversed[0], `cubing=${moving?.move}`);
    click("play");
    await waitFor(() => controller.state().atEnd && !controller.state().playing, 30000);
    await delay(100);
    const end = await controller.freshState();
    check(
      "逆手順を最後まで再生した状態が、初期状態に逆アルゴリズムを適用した状態と一致",
      end.pattern.isIdentical(initial.applyAlg(new Alg(forward.join(" ")).invert())) && end.done === 6,
    );
    await assertAt("逆手順の再生完了表示（6手・元コマンドの先頭手を強調）", 6);

    check("再生後も保存コマンド(入力文字列・解析結果)は変更されない", view.input.value === originalText && controller.parsed.original === COMMANDS.reverse && JSON.stringify(controller.parsed.moves) === originalSnapshot);

    // 再生中の切替
    click("reset");
    await settle();
    click("play");
    await delay(300);
    view.button("reverse").checked = false;
    view.button("reverse").dispatchEvent(new Event("change"));
    await delay(400);
    await settle();
    const toggled = await controller.freshState();
    check("再生中に逆手順を解除すると停止して開始位置から通常手順になる", !toggled.playing && toggled.done === 0 && controller.sequence.alg === forward.join(" ") && controller.reverse === false, controller.sequence.alg);
    await assertAt("通常に戻した後の状態(0手・強調なし)", 0);
    await delay(600);
    await assertAt("切替後に自動再生されない", 0);
    check("切替を往復しても保存コマンドは変更されない", view.input.value === originalText && JSON.stringify(controller.parsed.moves) === originalSnapshot);
  }

  async function groupHighlight() {
    group = "7. 強調・手数表示の同期（空白・改行）";
    await forwardAndBack("連続空白・タブ・改行を含むコマンド", COMMANDS.spaced, false);
    await forwardAndBack("空白なし(RUR'U')", COMMANDS.tight, false);
    await forwardAndBack("先頭末尾の空白・空行", COMMANDS.padded, false);
    await forwardAndBack("改行を含む逆手順", COMMANDS.spaced, true);
    await useCommand(COMMANDS.spaced);
    check("強調用の表示テキストが入力文字列と完全に同一（空白・改行を保持）", view.viewText() === COMMANDS.spaced);
  }

  async function groupRapid() {
    group = "8. 連続操作・競合";
    const texts = expectedTexts(COMMANDS.main, false);

    await useCommand(COMMANDS.main, { speed: 2 });
    for (let k = 0; k < 7; k++) {
      click("stepForward");
    }
    await settle();
    await assertAt("1手進むを7連打 → ちょうど7手", 7);

    const taps = ["F", "F", "F", "B", "F", "F", "B", "B", "B", "F", "B", "B", "B", "B", "B"];
    let position = 7;
    for (const tap of taps) {
      click(tap === "F" ? "stepForward" : "stepBack");
      position = Math.min(10, Math.max(0, position + (tap === "F" ? 1 : -1)));
    }
    await settle();
    await assertAt(`進む/戻るの連打(${taps.join("")}) → ${position}手`, position);

    await useCommand(COMMANDS.main, { speed: 2 });
    for (let k = 0; k < 20; k++) {
      click("play");
      await delay(7);
      click("reset");
      await delay(7);
    }
    await settle();
    await delay(800);
    await assertAt("再生とリセットを20回交互に連打 → 開始状態で停止", 0);

    await useCommand(COMMANDS.main, { speed: 2 });
    for (let k = 0; k < 20; k++) {
      click(k % 2 === 0 ? "play" : "pause");
      await delay(11);
    }
    click("pause");
    await settle();
    const afterToggle = await controller.freshState();
    const consistent = !afterToggle.playing && !afterToggle.stepping && view.counterCurrent() === afterToggle.started && (afterToggle.midMove || afterToggle.pattern.isIdentical(prefixPattern(texts, afterToggle.done)));
    check("再生/一時停止を20回連打 → 停止し、表示・状態が一貫", consistent, `started=${afterToggle.started} done=${afterToggle.done} mid=${afterToggle.midMove}`);
    click("play");
    await waitFor(() => controller.state().atEnd && !controller.state().playing, 30000);
    await delay(100);
    check("連打後も最後まで正しく再生できる", (await controller.freshState()).pattern.isIdentical(prefixPattern(texts, 10)));

    await useCommand(COMMANDS.main, { speed: 2 });
    click("stepForward");
    await delay(120);
    click("reset");
    await settle();
    await delay(600);
    await assertAt("1手送りの途中でリセット → 開始状態", 0);

    await useCommand(COMMANDS.main, { speed: 2 });
    click("play");
    click("play");
    click("play");
    await delay(300);
    const triple = await controller.freshState();
    check("再生の連打（3回）でも単一の再生として進む", triple.playing && triple.timestamp < 1000 && controller.loopCount === 0, `t=${Math.round(triple.timestamp)}`);
    click("pause");
    click("pause");
    await settle();
    check("一時停止の連打でも停止したまま", !(await controller.freshState()).playing);
    click("reset");
    click("reset");
    await settle();
    await assertAt("リセットの連打でも開始状態", 0);

    await useCommand(COMMANDS.short, { speed: 0.5 });
    click("play");
    await delay(300);
    view.speedButton(2).click();
    await waitFor(() => controller.state().atEnd, 30000, 10);
    await settle();
    check("再生中の速度変更後も最後まで再生され、終了状態が期待どおり", (await controller.freshState()).pattern.isIdentical(prefixPattern(expectedTexts(COMMANDS.short, false), 2)) && controller.speed === 2);

    await useCommand(COMMANDS.main, { speed: 2 });
    click("play");
    await delay(300);
    await view.setCommand(COMMANDS.short);
    await delay(600);
    await settle();
    const swapped = await controller.freshState();
    check("再生中に別コマンドを読み込むと停止し、新しい手順の開始位置になる", !swapped.playing && swapped.done === 0 && swapped.total === 2 && swapped.pattern.isIdentical(initial), `total=${swapped.total}`);
  }

  async function groupInvalid() {
    group = "9. 不正・空のコマンド";
    for (const [name, text] of [
      ["不正な記号(Q)を含む", "R U Q"],
      ["空", ""],
      ["空白のみ", "  \n "],
    ]) {
      await view.setCommand(text);
      click("play");
      click("stepForward");
      await delay(500);
      const state = await controller.freshState();
      check(`${name}: 読み込み不可・再生も1手進むも何も起きない`, !controller.loaded && !state.playing && state.timestamp === 0 && view.button("play").disabled && view.button("stepForward").disabled, `loaded=${controller.loaded}`);
    }
    await useCommand(COMMANDS.main);
    await assertAt("正しいコマンドに戻すと再び操作できる", 0);
  }

  async function runAll() {
    checks = [];
    results.innerHTML = "";
    summary.classList.remove("error");
    button.disabled = true;
    const savedLoop = controller.loop;
    const savedSpeed = controller.speed;
    const steps = [groupApi, groupStepping, groupPauseResume, groupSpeeds, groupRepeat, groupReverse, groupHighlight, groupRapid, groupInvalid];
    let failure = null;
    const startedAt = performance.now();
    try {
      for (const [index, step] of steps.entries()) {
        summary.textContent = `検証中… ${index + 1}/${steps.length}（これまで ${checks.length} 項目）`;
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

    window.__step34Results = {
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
