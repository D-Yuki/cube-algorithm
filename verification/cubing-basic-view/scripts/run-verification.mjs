// ヘッドレス Edge（CDP）で検証ページの自動検証を実行する再実行可能なスクリプト。
// 前提: 開発サーバーが起動済み（npm run dev -- --strictPort → http://127.0.0.1:5173/）。
// 使い方（verification/cubing-basic-view で実行）:
//   node scripts/run-verification.mjs [step33|step34|step35|step36|step37|step38|all] [URL] [出力フォルダ]
// 追加の依存関係は不要（Node の組み込み WebSocket / fetch を使用）。
// Edge の場所を変える場合は環境変数 EDGE_PATH を指定する。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const suite = process.argv[2] ?? "all";
const url = process.argv[3] ?? "http://127.0.0.1:5173/";
const outDir = process.argv[4] ?? join(tmpdir(), "cube-verification");
const port = 9333;
const edge = process.env.EDGE_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cdp-profile-"));

const browser = spawn(
  edge,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    "--ignore-gpu-blocklist",
    "--window-size=420,900",
    "--no-first-run",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let exitCode = 0;

async function waitForDebugger() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) {
        return;
      }
    } catch {
      // 起動待ち
    }
    await sleep(200);
  }
  throw new Error("ブラウザのデバッグポートに接続できません");
}

try {
  await waitForDebugger();
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (ws.onopen = resolve));

  let nextId = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
      logs.push(`console.${message.params.type}: ${message.params.args.map((arg) => arg.value ?? arg.description).join(" ")}`);
    } else if (message.method === "Runtime.exceptionThrown") {
      logs.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.result.exceptionDetails) {
      throw new Error(JSON.stringify(response.result.exceptionDetails));
    }
    return response.result.result.value;
  };
  const poll = async (expression, timeoutMs) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (await evaluate(expression)) {
        return true;
      }
      await sleep(500);
    }
    return false;
  };

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url });
  if (!(await poll("window.__step33Ready === true && window.__step34Ready === true && window.__step35Ready === true && window.__step36Ready === true && window.__step37Ready === true && window.__step38Ready === true", 60000))) {
    throw new Error(`ページが準備完了になりません: ${await evaluate("document.querySelector('#status').textContent")}`);
  }

  const summaries = {};
  const run = async (name, scrollTo, buttonSelector, resultVar, summarySelector, timeoutMs) => {
    await evaluate(`document.querySelector(${JSON.stringify(scrollTo)}).scrollIntoView(); true`);
    await sleep(300);
    await evaluate(`document.querySelector(${JSON.stringify(buttonSelector)}).click(); true`);
    const finished = await poll(`!!window.${resultVar}`, timeoutMs);
    const results = JSON.parse((await evaluate(`JSON.stringify(window.${resultVar} ?? null)`)) ?? "null");
    writeFileSync(join(outDir, `${name}-results.json`), JSON.stringify(results, null, 2));
    const text = await evaluate(`document.querySelector(${JSON.stringify(summarySelector)}).textContent`);
    summaries[name] = { finished, allPassed: results?.allPassed === true, text };
    console.log(`[${name}] ${text}`);
    if (results?.groups) {
      for (const group of results.groups) {
        console.log(`  - ${group.name}: ${group.passed}/${group.total}`);
      }
    }
    for (const failure of results?.failures ?? []) {
      console.log(`  NG ${failure.group} | ${failure.name} | ${failure.detail}`);
    }
    if (!finished || results?.allPassed !== true) {
      exitCode = 1;
    }
  };

  if (suite === "step34" || suite === "all") {
    await run("step34", "#playback", "#pb-run-all-button", "__step34Results", "#pb-summary", 15 * 60 * 1000);
    await evaluate("document.querySelector('#playback').scrollIntoView(); true");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, "step34-playback.png"), Buffer.from(shot.result.data, "base64"));
  }
  if (suite === "step35" || suite === "all") {
    await run("step35", "#playback", "#ss-run-all-button", "__step35Results", "#ss-summary", 20 * 60 * 1000);
    await evaluate("document.querySelector('#playback').scrollIntoView(); true");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, "step35-playback.png"), Buffer.from(shot.result.data, "base64"));
  }
  if (suite === "step36" || suite === "all") {
    await run("step36", "#playback", "#ic-run-all-button", "__step36Results", "#ic-summary", 30 * 60 * 1000);
    await evaluate("document.querySelector('#playback').scrollIntoView(); true");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, "step36-playback.png"), Buffer.from(shot.result.data, "base64"));
  }
  if (suite === "step37" || suite === "all") {
    await run("step37", "#playback", "#mc-run-all-button", "__step37Results", "#mc-summary", 40 * 60 * 1000);
    await evaluate("document.querySelector('#playback').scrollIntoView(); true");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, "step37-playback.png"), Buffer.from(shot.result.data, "base64"));
  }
  if (suite === "step38" || suite === "all") {
    await run("step38", "#playback", "#s8-run-all-button", "__step38Results", "#s8-summary", 40 * 60 * 1000);
    await evaluate("document.querySelector('#playback').scrollIntoView(); true");
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, "step38-playback.png"), Buffer.from(shot.result.data, "base64"));
  }
  if (suite === "step33" || suite === "all") {
    await run("step33", "#run-all-button", "#run-all-button", "__step33Results", "#summary", 10 * 60 * 1000);
  }

  console.log("console/page errors:", logs.length ? `\n${logs.join("\n")}` : "none");
  if (logs.length) {
    exitCode = 1;
  }
  console.log(exitCode === 0 ? "RESULT: PASS" : "RESULT: FAIL");
  ws.close();
} catch (error) {
  console.error(error);
  exitCode = 2;
} finally {
  browser.kill();
}
process.exit(exitCode);
