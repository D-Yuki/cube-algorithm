// STEP 3-4: 再生制御。
// 再生位置の唯一の情報源は cubing.js の timestamp（ミリ秒）。ここでは手ごとの境界時刻
// （indexer から取得）を使って「何手目か」を導出するだけで、独自の位置変数は持たない。
// 元のコマンド文字列は一切変更せず、再生用データ（sequence）を別に作る。
import { parseCommand, toPlaybackText } from "./notation.js";
import { analyzeColors, patternToColors, solveSetupAlg } from "./cubestate.js";

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
export const BOUNDARY_EPSILON = 0.5; // ms。境界時刻とみなす許容差

// cubing.js 0.66.1 の AnimationTypes.ts に定義された値（Direction.Forwards=1, Backwards=-1,
// BoundaryType.Move="move", EntireTimeline="entire-timeline"）。公開エクスポートが無いためリテラルで指定する。
const FORWARDS = 1;
const BACKWARDS = -1;
const UNTIL_MOVE = "move";
const UNTIL_ENTIRE_TIMELINE = "entire-timeline";

const INVERSE_MODIFIER = { "": "'", "'": "", "2": "2" };

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 通常 / 逆手順の再生用データを作る。逆手順は「順序を逆にし、各回転を反転」。
// sourceIndex は元コマンド（parseCommand().moves）の何番目の手かを表す。
export function buildSequence(parsed, reverse) {
  const source = parsed.moves.map((move, sourceIndex) => ({ move, sourceIndex }));
  const ordered = reverse ? source.reverse() : source;
  const steps = ordered.map(({ move, sourceIndex }) => ({
    text: toPlaybackText(move.symbol, reverse ? INVERSE_MODIFIER[move.modifier] : move.modifier),
    sourceIndex,
  }));
  return { reverse, steps, alg: steps.map((step) => step.text).join(" ") };
}

// 再生する手順の逆手順（順序を逆にし、各回転を反転）。開始方法Bの初期状態生成に使う。
export function invertSteps(steps) {
  return [...steps].reverse().map((step) => step.text[0] + INVERSE_MODIFIER[step.text.slice(1)]);
}

export const START_METHODS = ["A", "B", "C", "D"];

// 時刻 t の位置を導出する。
// started: 開始済みの手数（実行中の手を含む）。表示・強調の「現在の手」はこの手。
// done:    完了済みの手数。
export function locate(boundaries, t) {
  const total = boundaries.length - 1;
  let started = 0;
  for (let k = 0; k < total; k++) {
    if (boundaries[k] < t - BOUNDARY_EPSILON) {
      started = k + 1;
    }
  }
  let boundaryIndex = -1;
  for (let k = 0; k <= total; k++) {
    if (Math.abs(t - boundaries[k]) <= BOUNDARY_EPSILON) {
      boundaryIndex = k;
    }
  }
  const midMove = boundaryIndex < 0;
  return { started, done: midMove ? started - 1 : boundaryIndex, midMove };
}

export class PlaybackController {
  #player;
  #model;
  #solvedPattern;
  #setupAlg;
  #kpuzzle;
  #manualKey = null;
  #queue = Promise.resolve();
  #listeners = new Set();
  #info = null;
  #endHandled = false;
  #generation = 0;

  parsed = null;
  sequence = null;
  boundaries = [];
  loaded = false;
  userPlaying = false;
  stepTarget = null;
  playing = false;
  loop = false;
  reverse = false;
  speed = 1;
  loopCount = 0;
  loopStarts = [];
  // 開始方法 A: 設定された初期方向の完成状態から。B: 再生終了時に完成状態となる状態から。
  startMethod = "A";
  // 開始方法 C: 初期方向の完成状態に「初期状態コマンド」を適用した状態から。登録コマンドとは独立して保持する。
  initialCommand = "";
  initialParsed = parseCommand("");
  setupText = "";
  startPattern = null;
  // 開始方法 D: 54マスの色の直接指定。色IDは 0..5（白・橙・緑・赤・青・黄）、未設定は null。
  // 登録コマンド・初期状態コマンドとは独立に保持し、開始方法を切り替えても失われない。
  manualColors = [];
  manualAnalysis = null;
  manualSetup = null; // 妥当な場合のみ、完成状態に適用すると指定の状態になる手順（experimentalSetupAlg）
  manualSolveMs = 0;
  // ソルバー処理時間の記録（STEP 3-8 実機検証用）。色配置が変わって再計算したときだけ追記する。
  solverLog = [];
  manualError = "";

  constructor({ player, kpuzzle, setupAlg }) {
    this.#player = player;
    this.#model = player.experimentalModel;
    this.#setupAlg = setupAlg;
    this.#kpuzzle = kpuzzle;
    this.#solvedPattern = kpuzzle.defaultPattern().applyAlg(setupAlg);
    this.manualColors = patternToColors(this.#solvedPattern);
    this.manualAnalysis = analyzeColors(this.manualColors, kpuzzle);
    this.startPattern = this.#solvedPattern;
    this.setupText = setupAlg;
    this.#model.detailedTimelineInfo.addFreshListener((info) => this.#onTimeline(info));
    this.#model.playingInfo.addFreshListener((info) => {
      this.playing = info.playing;
    });
  }

  // 現在の開始状態（開始方法Aでは完成状態、Bでは逆手順を適用済みの状態）。
  get initialPattern() {
    return this.startPattern;
  }

  // 初期方向を適用した完成状態。
  get solvedPattern() {
    return this.#solvedPattern;
  }

  get model() {
    return this.#model;
  }

  get total() {
    return this.loaded ? this.boundaries.length - 1 : 0;
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // 現在位置の導出結果（UI 用の同期スナップショット）。
  state() {
    const info = this.#info;
    const located = this.loaded && info ? locate(this.boundaries, info.timestamp) : { started: 0, done: 0, midMove: false };
    return {
      loaded: this.loaded,
      total: this.total,
      timestamp: info?.timestamp ?? 0,
      started: located.started,
      done: located.done,
      midMove: located.midMove,
      atStart: info?.atStart ?? true,
      atEnd: info?.atEnd ?? false,
      playing: this.playing,
      userPlaying: this.userPlaying,
      stepping: this.stepTarget !== null,
      reverse: this.reverse,
      startMethod: this.startMethod,
      initialCommand: this.initialCommand,
      initialValid: this.initialParsed.ok,
      manualValid: Boolean(this.manualAnalysis?.ok),
      loop: this.loop,
      speed: this.speed,
      loopCount: this.loopCount,
      // 現在の手が元コマンドの何番目か（未開始なら -1）
      sourceIndex: this.loaded && located.started >= 1 ? this.sequence.steps[located.started - 1].sourceIndex : -1,
      currentText: this.loaded && located.started >= 1 ? this.sequence.steps[located.started - 1].text : "",
    };
  }

  #emit() {
    const state = this.state();
    for (const listener of this.#listeners) {
      listener(state);
    }
  }

  // cubing.js から読み直した最新状態（テスト・検証用）。
  async freshState() {
    const info = await this.#model.detailedTimelineInfo.get();
    const playingInfo = await this.#model.playingInfo.get();
    const pattern = await this.#model.currentPattern.get();
    const moveInfo = await this.#model.currentMoveInfo.get();
    return { ...this.state(), timestamp: info.timestamp, atStart: info.atStart, atEnd: info.atEnd, playing: playingInfo.playing, pattern, moveInfo };
  }

  // 直列化: 操作は受け付けた順に1つずつ実行する（連打・競合対策）。
  #enqueue(task) {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => {});
    return run;
  }

  #onTimeline(info) {
    this.#info = info;
    if (!this.loaded) {
      return;
    }
    const target = this.stepTarget;
    if (target) {
      const reached = target.dir > 0 ? info.timestamp >= target.ts - BOUNDARY_EPSILON : info.timestamp <= target.ts + BOUNDARY_EPSILON;
      if (reached) {
        this.#enqueue(() => this.#finishStep(target));
      }
    }
    if (info.atEnd && !target && this.userPlaying && !this.#endHandled) {
      this.#endHandled = true;
      const generation = this.#generation;
      this.#enqueue(() => this.#handleEnd(generation));
    } else if (!info.atEnd) {
      this.#endHandled = false;
    }
    this.#emit();
  }

  // 一時停止し、進行中の animFrame が終わるのを待つ。停止後に遅れて timestamp が書き換わるのを防ぐ。
  async #pauseAndFlush() {
    this.#player.pause();
    await delay(40);
  }

  async #jumpTo(target) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.#pauseAndFlush();
      this.#model.timestampRequest.set(target);
      const info = await this.#model.detailedTimelineInfo.get();
      const ok = target === "start" ? info.atStart : target === "end" ? info.atEnd : Math.abs(info.timestamp - target) <= BOUNDARY_EPSILON;
      if (ok) {
        this.#info = info;
        return info;
      }
    }
    throw new Error(`timestamp を ${target} に設定できませんでした`);
  }

  // play() 内の非同期処理が playing=true を反映するまで待つ（直後の pause/reset に追い越されないため）。
  async #startPlay(options) {
    await new Promise((resolve) => {
      const listener = (info) => {
        if (info.playing) {
          this.#model.playingInfo.removeFreshListener(listener);
          resolve();
        }
      };
      this.#model.playingInfo.addFreshListener(listener);
      this.#player.controller.animationController.play(options);
      setTimeout(() => {
        this.#model.playingInfo.removeFreshListener(listener);
        resolve();
      }, 500);
    });
  }

  async #finishStep(target) {
    if (this.stepTarget !== target) {
      return;
    }
    this.stepTarget = null;
    await this.#jumpTo(target.ts);
    this.#emit();
  }

  async #handleEnd(generation) {
    if (generation !== this.#generation || !this.userPlaying) {
      return;
    }
    if (!this.loop) {
      this.userPlaying = false;
      this.#emit();
      return;
    }
    // 繰り返し: 毎回、初期状態に戻してから再生する。
    await this.#jumpTo("start");
    this.loopCount += 1;
    const pattern = await this.#model.currentPattern.get();
    this.loopStarts.push({ loop: this.loopCount + 1, identical: pattern.isIdentical(this.startPattern) });
    if (generation !== this.#generation || !this.userPlaying || !this.loop) {
      return;
    }
    this.#endHandled = false;
    await this.#startPlay({ direction: FORWARDS, untilBoundary: UNTIL_ENTIRE_TIMELINE });
    this.#emit();
  }

  // 手順の読み込み。再生は開始しない。
  load(text, { reverse = this.reverse, startMethod = this.startMethod, initialCommand = this.initialCommand } = {}) {
    return this.#enqueue(async () => {
      if (!START_METHODS.includes(startMethod)) {
        throw new RangeError(`未対応の開始方法です: ${startMethod}`);
      }
      this.initialCommand = initialCommand;
      this.initialParsed = parseCommand(initialCommand);
      if (startMethod === "D") {
        await this.#prepareManual();
      }
      this.#generation += 1;
      this.loaded = false;
      this.stepTarget = null;
      this.userPlaying = false;
      this.#endHandled = false;
      this.loopCount = 0;
      this.loopStarts = [];
      this.reverse = reverse;
      this.startMethod = startMethod;
      await this.#pauseAndFlush();

      const parsed = parseCommand(text);
      this.parsed = parsed;
      this.sequence = null;
      this.boundaries = [];
      if (!parsed.ok || parsed.moveCount === 0 || (startMethod === "C" && !this.initialParsed.ok) || (startMethod === "D" && this.manualSetup === null)) {
        this.setupText = this.#setupAlg;
        this.startPattern = this.#solvedPattern;
        this.#player.experimentalSetupAlg = this.setupText;
        this.#player.alg = "";
        await this.#jumpTo("start");
        this.#emit();
        return { ok: false, parsed };
      }

      this.sequence = buildSequence(parsed, reverse);
      // 初期状態の生成: 初期方向を設定する全体回転を先に、その後に「再生する手順の逆」を適用する。
      // experimentalSetupAlg は開始位置に静的に適用されるため、生成処理はアニメーションされない。
      const inverse = startMethod === "B" ? invertSteps(this.sequence.steps).join(" ") : "";
      // 開始方法C: 初期方向 → 初期状態コマンド の順。登録コマンドを逆手順にしても初期状態は変えない。
      const generated = startMethod === "C" ? this.initialParsed.playbackAlg : inverse;
      if (startMethod === "D") {
        // 開始方法D: 54マスの色で指定した状態そのもの（初期方向の手順は付けない）。
        this.setupText = this.manualSetup;
        this.startPattern = this.#kpuzzle.defaultPattern().applyAlg(this.manualSetup);
      } else {
        this.setupText = generated ? `${this.#setupAlg} ${generated}` : this.#setupAlg;
        this.startPattern = this.#solvedPattern.applyAlg(generated);
      }
      this.#player.experimentalSetupAlg = this.setupText;
      this.#player.alg = this.sequence.alg;
      await this.#jumpTo("start");

      const indexer = await this.#model.indexer.get();
      const timeRange = await this.#model.timeRange.get();
      const total = indexer.numAnimatedLeaves();
      if (total !== this.sequence.steps.length) {
        throw new Error(`手数が一致しません: cubing.js=${total} / 解析=${this.sequence.steps.length}`);
      }
      const boundaries = [timeRange.start];
      for (let k = 1; k < total; k++) {
        boundaries.push(indexer.indexToMoveStartTimestamp(k));
      }
      boundaries.push(timeRange.end);
      this.boundaries = boundaries;
      this.#info = await this.#model.detailedTimelineInfo.get();
      this.loaded = true;
      this.#emit();
      return { ok: true, parsed };
    });
  }

  setReverse(reverse) {
    return this.load(this.parsed?.original ?? "", { reverse });
  }

  setStartMethod(startMethod) {
    return this.load(this.parsed?.original ?? "", { startMethod });
  }

  setInitialCommand(initialCommand) {
    return this.load(this.parsed?.original ?? "", { initialCommand });
  }

  // 54マスの色を設定する。妥当性は同期的に判定し、開始方法Dのときだけセットアップ手順を生成して反映する。
  setManualColors(colors) {
    this.manualColors = [...colors];
    this.manualAnalysis = analyzeColors(this.manualColors, this.#kpuzzle);
    return this.load(this.parsed?.original ?? "");
  }

  // 設定された初期方向の完成状態のセンター色（Q67: 手動色指定ではこの色で固定）。
  get fixedCenterColors() {
    const solved = patternToColors(this.#solvedPattern);
    return Array.from({ length: 6 }, (_, f) => solved[f * 9 + 4]);
  }

  // ユーザー操作用の1マス設定。センターマスは編集不可なので拒否する（状態を変えない）。
  // 内部検証用の setManualColors はセンターが異なる配置も受けて判定できるままにする。
  async setManualCell(index, color) {
    if (index % 9 === 4) {
      return false;
    }
    const colors = [...this.manualColors];
    colors.splice(index, 1, color);
    // UI経由では常にセンターを初期方向の色へ揃える。
    this.fixedCenterColors.forEach((c, f) => colors.splice(f * 9 + 4, 1, c));
    await this.setManualColors(colors);
    return true;
  }

  // 設定された初期方向（U=緑・F=白）の完成状態の色配置へ戻す。
  resetManualColors() {
    return this.setManualColors(patternToColors(this.#solvedPattern));
  }

  // 妥当な色配置のセットアップ手順を（必要なときだけ）生成する。同じ色配置ではキャッシュを使う。
  async #prepareManual() {
    const key = this.manualColors.join(",");
    if (this.#manualKey === key) {
      return;
    }
    this.manualAnalysis = analyzeColors(this.manualColors, this.#kpuzzle);
    this.manualSetup = null;
    this.manualError = "";
    this.manualSolveMs = 0;
    if (this.manualAnalysis.ok) {
      const startedAt = performance.now();
      try {
        this.manualSetup = await solveSetupAlg(this.manualAnalysis);
        this.manualSolveMs = performance.now() - startedAt;
        this.solverLog.push({ ms: this.manualSolveMs });
        const built = this.#kpuzzle.defaultPattern().applyAlg(this.manualSetup);
        if (!built.isIdentical(this.manualAnalysis.pattern)) {
          this.manualSetup = null;
          this.manualError = "生成した手順が指定の状態と一致しませんでした";
        }
      } catch (error) {
        this.manualSetup = null;
        this.manualError = `セットアップ手順の生成に失敗しました: ${error.message}`;
      }
    }
    this.#manualKey = key;
  }

  setLoop(loop) {
    this.loop = Boolean(loop);
    this.#emit();
  }

  setSpeed(speed) {
    if (!SPEEDS.includes(speed)) {
      throw new RangeError(`未対応の速度です: ${speed}`);
    }
    this.speed = speed;
    this.#player.tempoScale = speed;
    this.#emit();
  }

  play() {
    return this.#enqueue(async () => {
      if (!this.loaded) {
        return;
      }
      const generation = this.#generation;
      this.stepTarget = null;
      this.userPlaying = true;
      const info = await this.#model.detailedTimelineInfo.get();
      if (info.atEnd) {
        this.#endHandled = false;
        await this.#jumpTo("start");
      }
      if (generation !== this.#generation) {
        return;
      }
      await this.#startPlay({ direction: FORWARDS, untilBoundary: UNTIL_ENTIRE_TIMELINE });
      this.#emit();
    });
  }

  pause() {
    return this.#enqueue(async () => {
      this.userPlaying = false;
      this.stepTarget = null;
      await this.#pauseAndFlush();
      this.#info = await this.#model.detailedTimelineInfo.get();
      this.#emit();
    });
  }

  reset() {
    return this.#enqueue(async () => {
      this.#generation += 1;
      this.userPlaying = false;
      this.stepTarget = null;
      this.#endHandled = false;
      this.loopCount = 0;
      this.loopStarts = [];
      if (this.loaded) {
        await this.#jumpTo("start");
      } else {
        await this.#pauseAndFlush();
      }
      this.#emit();
    });
  }

  stepForward() {
    return this.#enqueue(() => this.#step(FORWARDS));
  }

  stepBack() {
    return this.#enqueue(() => this.#step(BACKWARDS));
  }

  // 1手ずつ境界から境界へアニメーションする。
  // 進行中の1手送りがあれば、その手を即座に完了させてから次の1手を開始する（n回押すとちょうどn手動く）。
  async #step(direction) {
    if (!this.loaded) {
      return { moved: false };
    }
    this.userPlaying = false;
    this.#generation += 1;
    let base;
    if (this.stepTarget) {
      base = this.stepTarget.ts;
      this.stepTarget = null;
      await this.#jumpTo(base);
    } else {
      await this.#pauseAndFlush();
      base = (await this.#model.detailedTimelineInfo.get()).timestamp;
    }
    const target =
      direction > 0
        ? this.boundaries.find((boundary) => boundary > base + BOUNDARY_EPSILON)
        : [...this.boundaries].reverse().find((boundary) => boundary < base - BOUNDARY_EPSILON);
    if (target === undefined) {
      this.#info = await this.#model.detailedTimelineInfo.get();
      this.#emit();
      return { moved: false };
    }
    this.stepTarget = { ts: target, dir: direction };
    await this.#startPlay({ direction, untilBoundary: UNTIL_MOVE, autoSkipToOtherEndIfStartingAtBoundary: false });
    return { moved: true };
  }

  // 現在の1手送りが終わる（または何も動いていない）まで待つ。検証用。
  async whenIdle(timeoutMs = 15000) {
    const startedAt = performance.now();
    for (;;) {
      await this.#queue;
      if (!this.stepTarget && !this.playing) {
        await delay(30);
        await this.#queue;
        if (!this.stepTarget && !this.playing) {
          return;
        }
      }
      if (performance.now() - startedAt > timeoutMs) {
        throw new Error("whenIdle: タイムアウト");
      }
      await delay(20);
    }
  }
}
