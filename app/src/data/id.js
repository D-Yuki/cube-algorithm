// 一意のID生成。crypto.randomUUID はHTTPS等の安全なコンテキストでのみ使えるため、LAN内HTTPでも動く代替を用意する。

let counter = 0;

export function randomToken(c = globalThis.crypto) {
  if (typeof c?.randomUUID === "function") {
    try {
      return c.randomUUID();
    } catch {
      // 使えない場合は次の方式へ
    }
  }
  if (typeof c?.getRandomValues === "function") {
    try {
      return [...c.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      // 使えない場合は次の方式へ
    }
  }
  counter += 1;
  return `${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

// 既存IDと衝突しないIDを返す。exists は既存IDのSet。
export function generateId(prefix, exists, random = randomToken) {
  for (let i = 0; i < 1000; i++) {
    const id = `${prefix}-${random()}`;
    if (!exists.has(id)) return id;
  }
  throw new Error("一意のIDを生成できませんでした。");
}
