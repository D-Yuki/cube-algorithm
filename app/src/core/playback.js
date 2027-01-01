import { parseCommand } from "./notation.js";
import { createCubeView, INITIAL_ORIENTATION_ALG } from "./cube-view.js";
import { createInitialSetup, loadKpuzzle } from "./initial-state.js";
import { DEFAULT_ORIENTATION } from "./orientation.js";

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
const BOUNDARY_EPSILON = 0.5;
const FORWARDS = 1;
const BACKWARDS = -1;
const UNTIL_MOVE = "move";
const UNTIL_TIMELINE = "entire-timeline";
const INVERSE_MODIFIER = { "": "'", "'": "", "2": "2'", "2'": "2" };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildSequence(parsed, reverse) {
  const source = parsed.moves.map((move, sourceIndex) => ({ move, sourceIndex }));
  const ordered = reverse ? source.reverse() : source;
  const steps = ordered.map(({ move, sourceIndex }) => ({
    text: reverse ? `${move.symbol}${INVERSE_MODIFIER[move.modifier]}` : move.playback,
    sourceIndex,
  }));
  return { steps, alg: steps.map((step) => step.text).join(" ") };
}

function locate(boundaries, timestamp) {
  const total = boundaries.length - 1;
  let started = 0;
  for (let index = 0; index < total; index++) {
    if (boundaries[index] < timestamp - BOUNDARY_EPSILON) started = index + 1;
  }
  let boundaryIndex = -1;
  for (let index = 0; index <= total; index++) {
    if (Math.abs(timestamp - boundaries[index]) <= BOUNDARY_EPSILON) boundaryIndex = index;
  }
  const midMove = boundaryIndex < 0;
  return { started, done: midMove ? started - 1 : boundaryIndex, midMove };
}

export async function expectedPlaybackPattern(playbackAlg = "", setupAlg = INITIAL_ORIENTATION_ALG) {
  const kpuzzle = await loadKpuzzle();
  return kpuzzle.defaultPattern().applyAlg(setupAlg).applyAlg(playbackAlg);
}

export function createPlaybackEngine(container) {
  const view = createCubeView();
  let disposed = false;
  let generation = 0;
  let queue = Promise.resolve();
  let loadedCommand = null;
  let startMethod = "solved-start";
  let initial = { mode: "auto", command: "", colors: null };
  let orientation = { ...DEFAULT_ORIENTATION };
  let setupError = "";
  let sequence = null;
  let boundaries = [];
  let loaded = false;
  let loop = false;
  let reverse = false;
  let speed = 1;
  let loopCount = 0;
  let userPlaying = false;
  let playing = false;
  let stepTarget = null;
  let endHandled = false;
  let timelineInfo = null;
  let observedPlayer = null;
  const listeners = new Set();

  function state() {
    const position = loaded && timelineInfo
      ? locate(boundaries, timelineInfo.timestamp)
      : { started: 0, done: 0, midMove: false };
    const currentStep = sequence && position.started > 0 ? sequence.steps[position.started - 1] : null;
    return {
      loaded,
      total: loaded ? boundaries.length - 1 : 0,
      timestamp: timelineInfo?.timestamp ?? 0,
      started: position.started,
      done: position.done,
      midMove: position.midMove,
      atStart: timelineInfo?.atStart ?? true,
      atEnd: timelineInfo?.atEnd ?? false,
      playing,
      userPlaying,
      stepping: stepTarget !== null,
      reverse,
      startMethod,
      setupError,
      loop,
      loopCount,
      speed,
      sourceIndex: currentStep?.sourceIndex ?? -1,
      currentText: currentStep?.text ?? "",
    };
  }

  function emit() {
    const snapshot = state();
    for (const listener of listeners) listener(snapshot);
  }

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function observe(player) {
    if (observedPlayer === player) return;
    observedPlayer = player;
    const model = player.experimentalModel;
    model.detailedTimelineInfo.addFreshListener((info) => onTimeline(info));
    model.playingInfo.addFreshListener((info) => {
      playing = info.playing;
      emit();
    });
  }

  function onTimeline(info) {
    timelineInfo = info;
    if (!loaded || disposed) return;
    const target = stepTarget;
    if (target) {
      const reached = target.dir > 0
        ? info.timestamp >= target.ts - BOUNDARY_EPSILON
        : info.timestamp <= target.ts + BOUNDARY_EPSILON;
      if (reached) enqueue(() => finishStep(target));
    }
    if (info.atEnd && !target && userPlaying && !endHandled) {
      endHandled = true;
      const currentGeneration = generation;
      enqueue(() => handleEnd(currentGeneration));
    } else if (!info.atEnd) {
      endHandled = false;
    }
    emit();
  }

  async function pauseAndFlush() {
    view.player?.pause();
    await delay(40);
  }

  async function jumpTo(target) {
    const model = view.player.experimentalModel;
    for (let attempt = 0; attempt < 3; attempt++) {
      await pauseAndFlush();
      model.timestampRequest.set(target);
      const info = await model.detailedTimelineInfo.get();
      const reached = target === "start" ? info.atStart
        : target === "end" ? info.atEnd
          : Math.abs(info.timestamp - target) <= BOUNDARY_EPSILON;
      if (reached) {
        timelineInfo = info;
        return info;
      }
    }
    throw new Error(`timestamp を ${target} に設定できませんでした`);
  }

  async function startPlay(options) {
    const model = view.player.experimentalModel;
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        model.playingInfo.removeFreshListener(listener);
        resolve();
      };
      const listener = (info) => {
        if (info.playing) finish();
      };
      const timer = setTimeout(finish, 500);
      model.playingInfo.addFreshListener(listener);
      try {
        view.player.controller.animationController.play(options);
      } catch (error) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          model.playingInfo.removeFreshListener(listener);
          reject(error);
        }
      }
    });
  }

  async function finishStep(target) {
    if (stepTarget !== target || disposed) return;
    stepTarget = null;
    await jumpTo(target.ts);
    emit();
  }

  async function handleEnd(currentGeneration) {
    if (disposed || currentGeneration !== generation || !userPlaying) return;
    if (!loop) {
      userPlaying = false;
      emit();
      return;
    }
    await jumpTo("start");
    loopCount += 1;
    emit();
    if (disposed || currentGeneration !== generation || !userPlaying || !loop) return;
    endHandled = false;
    await startPlay({ direction: FORWARDS, untilBoundary: UNTIL_TIMELINE });
  }

  async function step(direction) {
    if (!loaded || disposed) return { moved: false };
    userPlaying = false;
    generation += 1;
    let base;
    if (stepTarget) {
      base = stepTarget.ts;
      stepTarget = null;
      await jumpTo(base);
    } else {
      await pauseAndFlush();
      base = (await view.player.experimentalModel.detailedTimelineInfo.get()).timestamp;
    }
    const target = direction > 0
      ? boundaries.find((boundary) => boundary > base + BOUNDARY_EPSILON)
      : [...boundaries].reverse().find((boundary) => boundary < base - BOUNDARY_EPSILON);
    if (target === undefined) {
      timelineInfo = await view.player.experimentalModel.detailedTimelineInfo.get();
      emit();
      return { moved: false };
    }
    stepTarget = { ts: target, dir: direction };
    await startPlay({ direction, untilBoundary: UNTIL_MOVE, autoSkipToOtherEndIfStartingAtBoundary: false });
    return { moved: true };
  }

  function load(command, options = {}) {
    return loadSequence(command, { reverse: false, ...options });
  }

  function loadSequence(command, options = {}) {
    const requestedReverse = Boolean(options.reverse ?? reverse);
    const requestedStartMethod = options.startMethod ?? startMethod;
    const requestedInitial = structuredClone(options.initial ?? initial);
    const requestedOrientation = { ...(options.orientation ?? orientation) };
    const parsed = parseCommand(command);
    const request = ++generation;
    if (!parsed.ok) return Promise.resolve({ ok: false, reason: "invalid", parsed });
    if (parsed.moveCount === 0) return Promise.resolve({ ok: false, reason: "empty", parsed });

    const task = queue.then(async () => {
      if (disposed || request !== generation) return { ok: false, stale: true, parsed };
      loaded = false;
      userPlaying = false;
      stepTarget = null;
      endHandled = false;
      loopCount = 0;
      sequence = buildSequence(parsed, requestedReverse);
      emit();
      await pauseAndFlush();

      const kpuzzle = await loadKpuzzle();
      const start = await createInitialSetup({
        startMethod: requestedStartMethod,
        initial: requestedInitial,
        orientation: requestedOrientation,
        sequence: sequence.steps.map((step) => step.text),
        kpuzzle,
      });
      if (disposed || request !== generation) return { ok: false, stale: true, parsed };
      startMethod = requestedStartMethod;
      initial = requestedInitial;
      orientation = requestedOrientation;
      reverse = requestedReverse;
      loadedCommand = parsed.original;
      if (!start.ok) {
        setupError = start.error;
        loaded = false;
        emit();
        return { ok: false, reason: "initial-state", error: start.error, parsed };
      }
      setupError = "";

      if (view.player) {
        view.setSetupAlg(start.setupAlg);
        view.setPlaybackAlg(sequence.alg);
      } else {
        await view.load(container, { alg: sequence.alg, setupAlg: start.setupAlg });
      }
      if (disposed || request !== generation || !view.player) return { ok: false, stale: true, parsed };

      const player = view.player;
      observe(player);
      const model = player.experimentalModel;
      const [indexer, timeRange, currentPattern, playingInfo, timeline, expectedStart] = await Promise.all([
        model.indexer.get(),
        model.timeRange.get(),
        model.currentPattern.get(),
        model.playingInfo.get(),
        model.detailedTimelineInfo.get(),
        expectedPlaybackPattern("", start.setupAlg),
      ]);
      if (disposed || request !== generation) return { ok: false, stale: true, parsed };

      const playerMoves = indexer.numAnimatedLeaves();
      if (playerMoves !== parsed.moveCount) {
        throw new Error(`再生手数が一致しません（parser=${parsed.moveCount}, player=${playerMoves}）`);
      }
      const mismatchedMove = sequence.steps.findIndex((move, index) => indexer.getAnimLeaf(index).toString() !== move.text);
      if (mismatchedMove !== -1) {
        throw new Error(`再生用コマンドが一致しません（${mismatchedMove + 1}手目）`);
      }
      if (!currentPattern.isIdentical(expectedStart) || playingInfo.playing || !timeline.atStart) {
        throw new Error("再生エンジンの初期状態を確認できませんでした");
      }
      if (disposed || request !== generation) return { ok: false, stale: true, parsed };

      boundaries = [timeRange.start];
      for (let index = 1; index < playerMoves; index++) {
        boundaries.push(indexer.indexToMoveStartTimestamp(index));
      }
      boundaries.push(timeRange.end);
      loadedCommand = parsed.original;
      loaded = true;
      timelineInfo = timeline;
      player.tempoScale = speed;
      emit();
      return { ok: true, parsed, moveCount: playerMoves };
    });
    queue = task.catch(() => {});
    return task;
  }

  function setReverse(value) {
    if (!loadedCommand) return Promise.resolve({ ok: false, reason: "empty" });
    return loadSequence(loadedCommand, { reverse: Boolean(value), startMethod, initial, orientation });
  }

  function setStartMethod(value) {
    if (!loadedCommand) return Promise.resolve({ ok: false, reason: "empty" });
    return loadSequence(loadedCommand, { startMethod: value, initial, orientation, reverse });
  }

  function setOrientation(value) {
    if (!loadedCommand) return Promise.resolve({ ok: false, reason: "empty" });
    return loadSequence(loadedCommand, { startMethod, initial, orientation: value, reverse });
  }

  function setInitialState(value) {
    if (!loadedCommand) return Promise.resolve({ ok: false, reason: "empty" });
    return loadSequence(loadedCommand, { startMethod, initial: value, orientation, reverse });
  }

  function setSpeed(value) {
    if (!SPEEDS.includes(value)) throw new RangeError(`未対応の速度です: ${value}`);
    speed = value;
    if (view.player) view.player.tempoScale = speed;
    emit();
  }

  function setLoop(value) {
    loop = Boolean(value);
    emit();
  }

  function play() {
    return enqueue(async () => {
      if (!loaded || disposed) return;
      const currentGeneration = generation;
      stepTarget = null;
      userPlaying = true;
      let info = await view.player.experimentalModel.detailedTimelineInfo.get();
      if (info.atEnd) {
        endHandled = false;
        info = await jumpTo("start");
      }
      if (disposed || currentGeneration !== generation) return;
      timelineInfo = info;
      await startPlay({ direction: FORWARDS, untilBoundary: UNTIL_TIMELINE });
      emit();
    });
  }

  function pause() {
    return enqueue(async () => {
      userPlaying = false;
      stepTarget = null;
      if (view.player) {
        await pauseAndFlush();
        timelineInfo = await view.player.experimentalModel.detailedTimelineInfo.get();
      }
      emit();
    });
  }

  function reset() {
    return enqueue(async () => {
      generation += 1;
      userPlaying = false;
      stepTarget = null;
      endHandled = false;
      loopCount = 0;
      if (loaded && view.player) await jumpTo("start");
      else if (view.player) await pauseAndFlush();
      emit();
    });
  }

  return {
    load,
    play,
    pause,
    reset,
    stepForward: () => enqueue(() => step(FORWARDS)),
    stepBack: () => enqueue(() => step(BACKWARDS)),
    setSpeed,
    setLoop,
    setReverse,
    setStartMethod,
    setOrientation,
    setInitialState,
    state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get player() {
      return view.player;
    },
    get command() {
      return loadedCommand;
    },
    resetView() {
      view.resetView();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      loaded = false;
      userPlaying = false;
      stepTarget = null;
      loadedCommand = null;
      sequence = null;
      boundaries = [];
      playing = false;
      loop = false;
      loopCount = 0;
      reverse = false;
      listeners.clear();
      view.dispose();
    },
  };
}