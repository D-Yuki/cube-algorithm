// 3Dキューブの基本表示（STEP 4-5）。cubing.js（0.66.1固定）の TwistyPlayer を扱う。
// 初期方向 "x y2" と TwistyPlayer の生成方法は STEP 3-1/3-2 で検証済み
// （verification/cubing-basic-view/src/main.js, playback-ui.js）。
// 再生制御と初期setupAlgはplayback.js / initial-state.jsから注入する。
// cubing.js は重いため、3D再生画面を開いたときにだけ動的に読み込む。

// 完成状態に適用する初期方向の手順（U緑・F白・R橙・L赤・D青・B黄）。
export const INITIAL_ORIENTATION_ALG = "x y2";

// cubing.js のドラッグ慣性は指を離してから500ms続き、外部から停止するAPIがない。
const INERTIA_GUARD_MS = 600;

export function createCubeView() {
  let player = null;
  let disposed = false;
  let resolveDisposed;
  const disposedPromise = new Promise((resolve) => {
    resolveDisposed = resolve;
  });
  let resetFrame = 0;
  let inertiaUntil = 0;
  const stopResetGuard = () => {
    cancelAnimationFrame(resetFrame);
    resetFrame = 0;
  };
  const onDragEnd = () => {
    inertiaUntil = performance.now() + INERTIA_GUARD_MS;
  };
  const onDragStart = () => {
    stopResetGuard();
    window.addEventListener("pointerup", onDragEnd, { capture: true, once: true });
  };
  return {
    get player() {
      return player;
    },
    // container に3Dプレイヤーを追加する。読み込み・生成に失敗した場合は reject する。
    // 読み込み中に dispose された場合は何も追加しない。
    async load(container, { alg = "", setupAlg = INITIAL_ORIENTATION_ALG, waitForPuzzle = true } = {}) {
      const twistyModule = await Promise.race([import("cubing/twisty"), disposedPromise.then(() => null)]);
      if (!twistyModule || disposed) return;
      // WebGL が使えない環境では真っ白なまま放置せず、失敗として扱う（呼び出し側がエラー表示する）
      const probe = document.createElement("canvas");
      if (!probe.getContext("webgl2") && !probe.getContext("webgl")) {
        throw new Error("WebGL is not available");
      }
      const created = new twistyModule.TwistyPlayer({
        puzzle: "3x3x3",
        alg,
        background: "none",
        controlPanel: "none",
        experimentalSetupAlg: setupAlg,
      });
      created.classList.add("cube-player");
      created.jumpToStart(); // 自動再生せず常に開始位置にする
      player = created;
      created.addEventListener("pointerdown", onDragStart, { capture: true });
      container.append(created);
      if (waitForPuzzle) {
        await Promise.race([created.experimentalCurrentThreeJSPuzzleObject(), disposedPromise]);
      }
    },
    setPlaybackAlg(alg) {
      if (disposed || !player) return false;
      player.pause();
      player.alg = alg;
      player.jumpToStart();
      return true;
    },
    setSetupAlg(setupAlg) {
      if (disposed || !player) return false;
      player.pause();
      player.experimentalSetupAlg = setupAlg;
      player.jumpToStart();
      return true;
    },
    // 視点の要求値を「auto」（既定の視点）に戻す。ドラッグで変えた視点もここで戻る。
    // 残った慣性が視点を上書きするため、慣性が終わるまで毎フレーム戻す（次のドラッグ開始で中止）。
    resetView() {
      stopResetGuard();
      const apply = () => {
        player?.experimentalModel.twistySceneModel.orbitCoordinatesRequest.set("auto");
        resetFrame = performance.now() < inertiaUntil ? requestAnimationFrame(apply) : 0;
      };
      apply();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      resolveDisposed();
      stopResetGuard();
      window.removeEventListener("pointerup", onDragEnd, { capture: true });
      player?.remove();
      player = null;
    },
  };
}
