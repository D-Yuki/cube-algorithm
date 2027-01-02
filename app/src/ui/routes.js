// 画面定義。STEP 4-1では仮タイトルのみ。詳細実装は後続STEPで行う。
export const SCREENS = [
  { name: "home", pattern: /^\/$/, title: "ホーム", parent: null, step: "4-2" },
  { name: "group", pattern: /^\/group\/([^/]+)$/, title: "グループ別手順一覧", parent: "#/", step: "4-3" },
  { name: "all", pattern: /^\/all$/, title: "全手順", parent: "#/", step: "4-3" },
  { name: "new", pattern: /^\/new$/, title: "手順の新規登録", parent: "#/", step: "4-4" },
  { name: "edit", pattern: /^\/edit\/([^/]+)$/, title: "手順の編集", parent: "#/all", step: "4-4" },
  { name: "thumbnail", pattern: /^\/thumbnail\/([^/]+)$/, title: "サムネイルの設定", parent: "#/all", step: "thumbnail-2" },
  { name: "play", pattern: /^\/play\/([^/]+)$/, title: "3D再生", parent: "#/all", step: "4-5" },
  { name: "initial", pattern: /^\/initial\/([^/]+)$/, title: "初期状態設定", parent: "#/all", step: "4-6" },
  { name: "settings", pattern: /^\/settings$/, title: "設定", parent: "#/", step: "4-7" },
];

// ハッシュ文字列（例 "#/group/abc?from=%2Fall"）から画面を解決する。未定義はnull。
export function resolveRoute(hash) {
  const [rawPath, rawQuery = ""] = hash.replace(/^#/, "").split("?", 2);
  const path = rawPath || "/";
  for (const screen of SCREENS) {
    const m = path.match(screen.pattern);
    if (m) {
      let param = null;
      if (m[1]) {
        try {
          param = decodeURIComponent(m[1]);
        } catch {
          return null;
        }
      }
      return { screen, param, query: new URLSearchParams(rawQuery) };
    }
  }
  return null;
}

// 遷移元情報 from（例 "/group/abc"）を検証し、ホーム・グループ別一覧・全手順一覧のいずれかであればハッシュを返す。
// 不正・未指定ならnull（呼び出し側が既定の戻り先を使う）。
export function safeFromHash(from) {
  if (typeof from !== "string" || !from.startsWith("/") || from.includes("?")) return null;
  const route = resolveRoute(`#${from}`);
  if (!route || !["home", "group", "all"].includes(route.screen.name)) return null;
  return `#${from}`;
}

// 一覧から他画面へ移動する際のハッシュ（戻り先として from を引き継ぐ）。
export function withFrom(hash, fromPath, extra = {}) {
  return `${hash}?${new URLSearchParams({ ...extra, from: fromPath }).toString()}`;
}

// 初期状態設定画面から元の登録・編集画面へ戻るためのパス（例 "/edit/tmp-a1?from=%2Fall"）を検証する。
export function safeFormReturn(ret) {
  if (typeof ret !== "string" || !ret.startsWith("/")) return null;
  const route = resolveRoute(`#${ret}`);
  if (!route || !["new", "edit"].includes(route.screen.name)) return null;
  return `#${ret}`;
}

// 初期状態設定画面の戻り先。ret が登録・編集フォームで、かつ対象ID（新規は "new"）と一致する場合のみ有効。
export function safeInitialReturn(id, ret) {
  const hash = safeFormReturn(ret);
  if (!hash) return null;
  const route = resolveRoute(hash);
  if (id === "new") return route.screen.name === "new" ? hash : null;
  return route.screen.name === "edit" && route.param === id ? hash : null;
}

export function safeThumbnailReturn(id, ret) {
  const hash = safeFormReturn(ret);
  if (!hash) return null;
  const route = resolveRoute(hash);
  if (id === "new") return route.screen.name === "new" ? hash : null;
  return route.screen.name === "edit" && route.param === id ? hash : null;
}
