// レシピらくらく：スクショをClaude（AI）に読ませて、材料・調味料・作り方に整理する
// APIキーはこの端末のブラウザ内（localStorage）にだけ保存し、画像はAnthropicのAPIへ直接送る。
(function (global) {
  "use strict";

  const KEY_STORAGE = "anthropic-api-key";
  const MODEL = "claude-opus-5-5";
  const API_URL = "https://api.anthropic.com/v1/messages";

  // 縦長のスクショは、細かい文字がつぶれないように幅をそろえて縦に分けて送る
  const TARGET_WIDTH = 1000;
  const PIECE_HEIGHT = 1500;
  const OVERLAP = 80;
  const MAX_PIECES = 8;

  const getKey = () => (localStorage.getItem(KEY_STORAGE) || "").trim();
  const setKey = (k) => {
    const v = (k || "").trim();
    if (v) localStorage.setItem(KEY_STORAGE, v);
    else localStorage.removeItem(KEY_STORAGE);
  };

  const row = {
    type: "object",
    properties: {
      name: { type: "string", description: "材料・調味料の名前" },
      amount: { type: "string", description: "分量（例：200g、大さじ1、少々）。書かれていなければ空文字" },
    },
    required: ["name", "amount"],
    additionalProperties: false,
  };
  const SCHEMA = {
    type: "object",
    properties: {
      title: { type: "string", description: "レシピ名。わからなければ空文字" },
      servings: { anyOf: [{ type: "integer" }, { type: "null" }], description: "何人分か。書かれていなければnull" },
      ingredients: { type: "array", items: row, description: "肉・魚・野菜・卵・麺など、調味料以外の材料" },
      seasonings: { type: "array", items: row, description: "醤油・みりん・塩・油・だし・にんにくチューブなどの調味料。合わせ調味料（A・B）の中身もここ" },
      steps: { type: "array", items: { type: "string" }, description: "作り方を手順ごとに1要素。番号は付けない" },
    },
    required: ["title", "servings", "ingredients", "seasonings", "steps"],
    additionalProperties: false,
  };

  const PROMPT = [
    "これはレシピのスクリーンショットです（縦に長い画像は上から順に分割しています）。",
    "画像に書かれているレシピを読み取り、指定の形式で返してください。",
    "・書かれている内容だけを使い、推測で材料や手順を足さないでください。",
    "・分量は画像の表記のまま書き写してください（「大さじ1と1/2」「200g」「少々」など）。",
    "・広告、栄養成分、コツ・ポイント欄、関連レシピ、コメントなどは含めないでください。",
    "・「A」「B」などの合わせ調味料の印は名前に含めず、調味料に入れてください。",
    "・分割の境目で同じ行が2回写っていたら、1回だけにしてください。",
  ].join("\n");

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("画像を読み込めませんでした。別の画像を選んでください。")); };
      img.src = url;
    });
  }

  // 画像をJPEGの断片（base64）の配列にする
  async function imagePieces(file) {
    const img = await loadImage(file);
    const scale = Math.min(1, TARGET_WIDTH / img.naturalWidth);
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const pieces = [];
    for (let top = 0; top < h && pieces.length < MAX_PIECES; top += PIECE_HEIGHT - OVERLAP) {
      const ph = Math.min(PIECE_HEIGHT, h - top);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = ph;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, ph);
      ctx.drawImage(img, 0, top / scale, img.naturalWidth, ph / scale, 0, 0, w, ph);
      pieces.push(canvas.toDataURL("image/jpeg", 0.85).split(",")[1]);
      if (top + ph >= h) break;
    }
    return pieces;
  }

  function friendlyError(status, body) {
    const msg = body && body.error && body.error.message ? body.error.message : "";
    if (status === 401) return "APIキーが正しくないようです。設定のキーを確認してください。";
    if (status === 403) return "このAPIキーでは使えません（権限がありません）。" + msg;
    if (status === 429) return "混み合っているか、利用上限に達しました。少し待ってからもう一度試してください。";
    if (status === 400 && /credit|balance/i.test(msg)) return "Anthropicのクレジット残高が足りません。Claude Consoleで残高を確認してください。";
    if (status >= 500) return "AIのサーバーが一時的に応答しません。少し待ってからもう一度試してください。";
    return "AIでの読み取りに失敗しました（" + status + "）" + (msg ? "：" + msg : "");
  }

  async function read(file, onStage) {
    const key = getKey();
    if (!key) throw new Error("APIキーが設定されていません。");
    onStage && onStage("画像を準備中…", 0.1);
    const pieces = await imagePieces(file);
    const content = pieces.map((data) => ({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data },
    }));
    content.push({ type: "text", text: PROMPT });

    onStage && onStage("AIがレシピを読み取り中…（10〜30秒ほど）", 0.4);
    let res;
    try {
      res = await fetch(API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "server-side-fallback-2026-07-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 16000,
          output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
          fallbacks: "default",
          messages: [{ role: "user", content }],
        }),
      });
    } catch (e) {
      throw new Error("AIに接続できませんでした。インターネット接続を確認してください。");
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* 下で扱う */ }
    if (!res.ok) throw new Error(friendlyError(res.status, body));
    if (body.stop_reason === "refusal") throw new Error("AIがこの画像の読み取りを断りました。別の画像で試してください。");
    if (body.stop_reason === "max_tokens") throw new Error("レシピが長すぎて読み切れませんでした。画像を分けて試してください。");

    const text = (body.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error("AIの返答を読み取れませんでした。もう一度試してください。"); }

    const clean = (list) => (Array.isArray(list) ? list : [])
      .map((r) => ({ name: String((r && r.name) || "").trim(), amount: String((r && r.amount) || "").trim() }))
      .filter((r) => r.name || r.amount);
    const result = {
      title: String(data.title || "").trim() || null,
      servings: Number.isInteger(data.servings) && data.servings > 0 ? data.servings : null,
      ingredients: clean(data.ingredients),
      seasonings: clean(data.seasonings),
      steps: (Array.isArray(data.steps) ? data.steps : []).map((s) => String(s || "").trim()).filter(Boolean),
    };
    onStage && onStage("整理しています…", 1);
    return result;
  }

  global.RecipeAI = { read, getKey, setKey, hasKey: () => !!getKey(), MODEL };
})(window);
