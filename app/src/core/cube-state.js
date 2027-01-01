// STEP 3で検証済みの色配置解析・KPattern変換・ソルバーを本番機能から再利用する。
if (typeof window !== "undefined" && typeof globalThis.Worker === "function") {
  const { default: workerUrl } = await import("../../node_modules/cubing/dist/lib/cubing/chunks/search-worker-entry.js?worker&url");
  const NativeWorker = globalThis.Worker;
  globalThis.Worker = class extends NativeWorker {
    constructor(url, options) {
      const path = new URL(url, globalThis.location.href).pathname;
      const target = /\/search-worker-entry(?:-[^/]+)?\.js$/.test(path) ? workerUrl : url;
      super(target, options);
    }
  };
}

export {
  analyzeColors,
  patternToColors,
  rotationsOf,
  solveSetupAlg,
} from "../../../verification/cubing-basic-view/src/cubestate.js";