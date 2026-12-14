(function () {
  "use strict";

  const STORAGE_KEY = "saved-recipes-v1";
  const DEFAULT_STATUS = "スクショを選ぶと、文字を読み取って材料・調味料・作り方に整理します。";
  const $ = (id) => document.getElementById(id);

  const state = {
    title: "",
    autoTitle: "",
    ingredients: [],
    seasonings: [],
    steps: [],
    servings: 2,        // このレシピが何人分か
    servingsKnown: false,
    scaleSnap: null,    // 人数を変える前の分量（何度変えても誤差がたまらないように）
    editingId: null,
    busy: false,
    detailId: null,
    detailServings: 2,
  };

  const SHOP_KEY = "shopping-v1";
  const DEFAULT_SERVINGS = 2;
  const MAX_SERVINGS = 20;

  // ---------- 端末内保存 ----------
  function loadSaved() {
    try {
      const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }
  function storeSaved(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }
  const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

  // ---------- コピー（http でも iPhone で動くように予備の方法つき） ----------
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) { /* 予備の方法へ */ }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.opacity = "0";
    ta.style.fontSize = "16px"; // iOSで拡大されないように
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 1800);
  }
  async function copyAndTell(text, label) {
    const ok = await copyText(text);
    toast(ok ? label + "をコピーしました" : "コピーできませんでした");
  }

  function setStatus(msg) { $("status").textContent = msg; }

  // ---------- 画面切り替え ----------
  function show(view) {
    for (const v of ["main", "saved", "detail", "shopping", "cook"]) $("view-" + v).hidden = v !== view;
    window.scrollTo(0, 0);
  }

  // ---------- メイン画面の描画 ----------
  function renderList(kind) {
    const box = $("list-" + kind);
    box.innerHTML = "";
    state[kind].forEach((row, i) => {
      const el = document.createElement("div");
      el.className = "row";
      el.innerHTML =
        '<div class="inputs">' +
        '<input class="name" type="text" placeholder="食材・調味料名">' +
        '<input class="amount" type="text" placeholder="分量（例：200g、大さじ1）">' +
        "</div>" +
        '<button class="del" type="button" aria-label="削除">✕</button>';
      const [name, amount] = el.querySelectorAll("input");
      name.value = row.name;
      amount.value = row.amount;
      name.addEventListener("input", () => { row.name = name.value; state.scaleSnap = null; updateButtons(); });
      amount.addEventListener("input", () => { row.amount = amount.value; state.scaleSnap = null; });
      el.querySelector(".del").addEventListener("click", () => {
        state.scaleSnap = null;
        state[kind].splice(i, 1);
        renderList(kind);
        updateButtons();
      });
      box.appendChild(el);
    });
  }

  // 作り方：1手順ずつ、複数行で直せる入力欄
  function renderSteps() {
    const box = $("list-steps");
    box.innerHTML = "";
    state.steps.forEach((text, i) => {
      const el = document.createElement("div");
      el.className = "row step";
      el.innerHTML =
        '<span class="num"></span>' +
        '<textarea class="step-text" rows="2" placeholder="手順を入力"></textarea>' +
        '<button class="del" type="button" aria-label="削除">✕</button>';
      el.querySelector(".num").textContent = (i + 1) + ".";
      const ta = el.querySelector("textarea");
      ta.value = text;
      const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
      ta.addEventListener("input", () => { state.steps[i] = ta.value; fit(); updateButtons(); });
      el.querySelector(".del").addEventListener("click", () => {
        state.steps.splice(i, 1);
        renderSteps();
        updateButtons();
      });
      box.appendChild(el);
      requestAnimationFrame(fit);
    });
  }

  function hasContent() {
    return state.title.trim() !== "" || state.ingredients.length > 0 || state.seasonings.length > 0 ||
      state.steps.length > 0;
  }

  function updateButtons() {
    const any = hasContent();
    $("btn-copy-all").disabled = !any;
    $("btn-save").disabled = !any;
    $("btn-save").textContent = state.editingId ? "🔖 変更を上書き保存" : "🔖 このレシピを保存";
    document.querySelector('[data-copy="ingredients"]').disabled = state.ingredients.length === 0;
    document.querySelector('[data-copy="seasonings"]').disabled = state.seasonings.length === 0;
    $("btn-copy-steps").disabled = state.steps.length === 0;
    $("btn-cook").disabled = !state.steps.some((t) => (t || "").trim());
    $("btn-new").disabled = state.busy;
    $("pick-label").parentElement.classList.toggle("disabled", state.busy);
  }

  function renderServings() {
    $("serv-main").textContent = state.servings + "人分";
    document.querySelector('[data-serv="main"][data-delta="-1"]').disabled = state.servings <= 1;
    document.querySelector('[data-serv="main"][data-delta="1"]').disabled = state.servings >= MAX_SERVINGS;
  }

  // 人数を変えて、材料と調味料の分量を計算し直す
  function changeServings(delta) {
    const next = Math.min(MAX_SERVINGS, Math.max(1, state.servings + delta));
    if (next === state.servings) return;
    if (!state.scaleSnap) {
      state.scaleSnap = {
        servings: state.servings,
        ingredients: state.ingredients.map((r) => ({ name: r.name, amount: r.amount })),
        seasonings: state.seasonings.map((r) => ({ name: r.name, amount: r.amount })),
      };
    }
    const factor = next / state.scaleSnap.servings;
    state.ingredients = Amounts.scaleRows(state.scaleSnap.ingredients, factor);
    state.seasonings = Amounts.scaleRows(state.scaleSnap.seasonings, factor);
    state.servings = next;
    state.servingsKnown = true;
    renderMain();
  }

  const titleWithServings = (title, n) => (title && title.trim() ? title.trim() + "（" + n + "人分）" : n + "人分");

  function renderMain() {
    $("title").value = state.title;
    renderServings();
    renderList("ingredients");
    renderList("seasonings");
    renderSteps();
    updateButtons();
  }

  function setRaw(text) {
    $("raw-text").textContent = text;
    $("raw-section").hidden = !text;
  }

  // ---------- 文字の読み取り（Tesseract.js、端末内で実行） ----------
  let workerPromise = null;
  function getWorker() {
    if (!workerPromise) {
      if (typeof Tesseract === "undefined") {
        return Promise.reject(new Error("読み取り機能を読み込めませんでした。インターネット接続を確認して、ページを再読み込みしてください。"));
      }
      // 読み取りに使うファイルはすべてこのアプリと一緒に置いてある（外部サーバーに頼らない）
      const base = new URL("vendor/tesseract/", location.href).href;
      workerPromise = Tesseract.createWorker(["jpn", "eng"], 1, {
        workerPath: base + "worker.min.js",
        corePath: base + "core",
        langPath: base + "lang",
        workerBlobURL: false,
        logger: (m) => onProgress(m),
      }).catch((e) => {
        workerPromise = null;
        throw e;
      });
    }
    return workerPromise;
  }

  function onProgress(m) {
    const labels = {
      "loading tesseract core": "読み取り機能を準備中…",
      "initializing tesseract": "読み取り機能を準備中…",
      "loading language traineddata": "日本語の読み取りデータを取得中…（初回のみ少し時間がかかります）",
      "initializing api": "読み取り機能を準備中…",
      "recognizing text": "文字を読み取り中…",
    };
    const label = labels[m.status];
    if (!label) return;
    $("progress-text").textContent = label;
    if (typeof m.progress === "number") {
      $("progress-bar").style.width = Math.round(m.progress * 100) + "%";
    }
  }

  // 画像を読み込み、小さければ拡大・白黒にして読み取りやすくする
  function prepareImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const minWidth = 1200;
        const maxSide = 3000;
        let scale = img.naturalWidth < minWidth ? minWidth / img.naturalWidth : 1;
        scale = Math.min(scale, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext("2d");
        ctx.filter = "grayscale(1) contrast(1.2)";
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("画像を読み込めませんでした。別の画像を選んでください。"));
      };
      img.src = url;
    });
  }

  const isCJK = (ch) => /[　-ヿ㐀-鿿豈-﫿＀-￯]/u.test(ch);

  // Tesseractの単語を1行の文字列にする。日本語の文字の間に入る余計な空白は消し、
  // 「豚肉 …… 200g」のように大きく離れた所だけ全角スペースで区切る
  // 写真や模様の部分から出てくる、自信の低い（ほぼ当てずっぽうの）文字は使わない
  const MIN_WORD_CONFIDENCE = 55;
  const MIN_LINE_CONFIDENCE = 30;

  function lineText(line) {
    if (typeof line.confidence === "number" && line.confidence < MIN_LINE_CONFIDENCE) return "";
    const all = (line.words || []).filter((w) => w.text && w.text.trim());
    if (!all.length) return (line.text || "").trim();
    // 点線（・・・・）は自信が低く出やすいが、材料名とくっついていることがあるので残す（後で取り除く）
    const keep = (w) => typeof w.confidence !== "number" || w.confidence >= MIN_WORD_CONFIDENCE ||
      /[・･…‥.ー一－]{2,}/u.test(w.text) ||
      // 「塩」「酒」「卵」のような1文字の材料名も自信が低めに出るので、極端に低くなければ残す
      (w.confidence >= 30 && /^[㐀-鿿]$/u.test(w.text.trim()));
    const words = all.filter(keep);
    if (!words.length) return "";
    const height = Math.max(1, line.bbox.y1 - line.bbox.y0);
    let out = words[0].text.trim();
    for (let i = 1; i < words.length; i++) {
      const prev = words[i - 1];
      const cur = words[i];
      const gap = cur.bbox.x0 - prev.bbox.x1;
      const text = cur.text.trim();
      if (gap > height * 0.9) out += "　";
      else if (!isCJK(out.slice(-1)) && !isCJK(text[0])) out += " ";
      out += text;
    }
    return out;
  }

  // 左に「豚肉」、右に「200g」のように同じ高さにある行を1行にまとめる
  function linesFromResult(data) {
    const pieces = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const text = lineText(line);
          if (text) pieces.push({ text, bbox: line.bbox });
        }
      }
    }
    if (!pieces.length && data.text) {
      return data.text.split("\n").map((s) => s.trim()).filter(Boolean);
    }
    const mid = (b) => (b.y0 + b.y1) / 2;
    const h = (b) => b.y1 - b.y0;
    pieces.sort((a, b) => mid(a.bbox) - mid(b.bbox));
    const rows = [];
    for (const p of pieces) {
      const last = rows[rows.length - 1];
      // 材料名と分量のような短い切れ端どうしだけをまとめる（作り方の文章や写真の横の文字は混ぜない）
      const short = (t) => [...t].length <= 20;
      if (last && last.length < 3 && short(p.text) && last.every((q) => short(q.text)) &&
          Math.abs(mid(last[0].bbox) - mid(p.bbox)) < Math.min(h(last[0].bbox), h(p.bbox)) * 0.5) {
        last.push(p);
      } else {
        rows.push([p]);
      }
    }
    return rows.map((r) => r.sort((a, b) => a.bbox.x0 - b.bbox.x0).map((p) => p.text).join("　"));
  }

  async function recognize(file) {
    state.busy = true;
    updateButtons();
    $("progress").hidden = false;
    $("progress-bar").style.width = "0%";
    $("progress-text").textContent = "画像を読み込み中…";
    setStatus("");

    try {
      // APIキーが設定されていれば、AI（Claude）に画像ごと読ませる
      if (window.RecipeAI && RecipeAI.hasKey()) {
        const result = await RecipeAI.read(file, (label, p) => {
          $("progress-text").textContent = label;
          $("progress-bar").style.width = Math.round(p * 100) + "%";
        });
        setRaw("");
        applyResult(result, "AIで読み取りました");
        return;
      }

      const canvas = await prepareImage(file);
      const worker = await getWorker();
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
      const lines = linesFromResult(data);

      if (!lines.length) {
        setRaw("");
        setStatus("文字が見つかりませんでした。材料が写っているスクショを選んでください。");
        return;
      }

      setRaw(lines.join("\n"));
      applyResult(RecipeParser.parse(lines), "読み取りました");
    } catch (e) {
      console.error(e);
      setStatus("読み取りに失敗しました：" + (e && e.message ? e.message : e));
    } finally {
      state.busy = false;
      $("progress").hidden = true;
      updateButtons();
    }
  }

  // 読み取り結果（AIでも端末内の読み取りでも同じ形）を画面に反映する
  function applyResult(result, doneLabel) {
      state.ingredients = result.ingredients;
      state.seasonings = result.seasonings;
      state.steps = result.steps;
      state.servings = result.servings || DEFAULT_SERVINGS;
      state.servingsKnown = !!result.servings;
      state.scaleSnap = null;
      // 手入力したレシピ名は上書きしない
      if (result.title && (state.title === "" || state.title === state.autoTitle)) {
        state.title = result.title;
        state.autoTitle = result.title;
      }
      renderMain();

      if (!result.ingredients.length && !result.seasonings.length) {
        setStatus("文字は読み取れましたが、材料を見つけられませんでした。" +
          ($("raw-section").hidden ? "手で追加してください。" : "下の「元の文章」を見ながら手で追加してください。"));
      } else {
        setStatus(
          doneLabel + "（材料" + result.ingredients.length + "件・調味料" + result.seasonings.length +
          "件・作り方" + result.steps.length + "手順）。内容を確認して、必要なら修正してください。" +
          (result.servings ? "" : "人数が見つからなかったので" + DEFAULT_SERVINGS + "人分としています。違えば人数を直してください（分量も計算し直されます）。")
        );
      }
  }

  // ---------- AI読み取りの設定（APIキー） ----------
  function renderAiSettings() {
    const has = window.RecipeAI && RecipeAI.hasKey();
    $("ai-state").textContent = has
      ? "AI読み取り：オン（キー設定済み）"
      : "AI読み取り：オフ（この端末内の文字認識で読み取ります）";
    $("api-key").value = "";
    $("api-key").placeholder = has ? "設定済み（変えるときだけ貼り付け）" : "sk-ant-…";
    $("btn-key-clear").hidden = !has;
  }

  // ---------- 保存・新規・開く ----------
  function saveRecipe() {
    const notBlank = (r) => (r.name || "").trim() || (r.amount || "").trim();
    const recipe = {
      id: state.editingId || newId(),
      title: state.title.trim() || "名前未設定のレシピ",
      ingredients: state.ingredients.filter(notBlank).map(({ name, amount }) => ({ name, amount })),
      seasonings: state.seasonings.filter(notBlank).map(({ name, amount }) => ({ name, amount })),
      steps: state.steps.map((t) => (t || "").trim()).filter(Boolean),
      servings: state.servings,
      createdAt: new Date().toISOString(),
    };
    const list = loadSaved();
    const index = list.findIndex((r) => r.id === recipe.id);
    if (index >= 0) {
      recipe.createdAt = list[index].createdAt;
      list.splice(index, 1);
    }
    list.unshift(recipe);
    try {
      storeSaved(list);
    } catch (e) {
      setStatus("保存できませんでした。プライベートブラウズでは保存できないことがあります。");
      return;
    }
    state.editingId = recipe.id;
    updateButtons();
    const msg = index >= 0 ? "保存済みのレシピを上書きしました。" : "レシピを保存しました。";
    setStatus(msg);
    toast(msg);
  }

  function resetForm() {
    state.title = "";
    state.autoTitle = "";
    state.ingredients = [];
    state.seasonings = [];
    state.steps = [];
    state.servings = DEFAULT_SERVINGS;
    state.servingsKnown = false;
    state.scaleSnap = null;
    state.editingId = null;
    setRaw("");
    setStatus(DEFAULT_STATUS);
    renderMain();
    window.scrollTo(0, 0);
  }

  function openRecipe(recipe) {
    state.title = recipe.title;
    state.autoTitle = "";
    state.ingredients = recipe.ingredients.map((r) => ({ ...r }));
    state.seasonings = recipe.seasonings.map((r) => ({ ...r }));
    state.steps = (recipe.steps || []).slice();
    state.servings = recipe.servings || DEFAULT_SERVINGS;
    state.servingsKnown = !!recipe.servings;
    state.scaleSnap = null;
    state.editingId = recipe.id;
    setRaw("");
    setStatus("保存したレシピを開きました。修正したら「変更を上書き保存」を押してください。");
    renderMain();
    show("main");
  }

  // ---------- 保存したレシピ ----------
  function formatDate(iso) {
    const d = new Date(iso);
    return isNaN(d) ? "" : d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate();
  }

  function renderSaved() {
    const box = $("saved-list");
    box.innerHTML = "";
    const list = loadSaved();
    if (!list.length) {
      box.innerHTML = '<div class="empty">保存したレシピはありません</div>';
      return;
    }
    for (const r of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "saved-item";
      b.innerHTML = '<div class="t"></div><div class="s"></div>';
      b.querySelector(".t").textContent = r.title;
      b.querySelector(".s").textContent =
        (r.servings || DEFAULT_SERVINGS) + "人分・材料 " + r.ingredients.length + "件・調味料 " + r.seasonings.length + "件・" + formatDate(r.createdAt);
      b.addEventListener("click", () => showDetail(r.id));
      box.appendChild(b);
    }
  }

  function renderKV(boxId, rows) {
    const box = $(boxId);
    box.innerHTML = "";
    if (!rows.length) {
      box.innerHTML = '<div class="kv"><span class="v">なし</span></div>';
      return;
    }
    for (const r of rows) {
      const el = document.createElement("div");
      el.className = "kv";
      el.innerHTML = '<span class="k"></span><span class="v"></span>';
      el.querySelector(".k").textContent = r.name;
      el.querySelector(".v").textContent = r.amount;
      box.appendChild(el);
    }
  }

  function showDetail(id) {
    const recipe = loadSaved().find((r) => r.id === id);
    if (!recipe) return;
    if (state.detailId !== id) state.detailServings = recipe.servings || DEFAULT_SERVINGS;
    state.detailId = id;
    $("detail-title").textContent = recipe.title;
    renderDetailAmounts(recipe);
    const stepsBox = $("detail-steps");
    stepsBox.innerHTML = "";
    const steps = recipe.steps || [];
    $("detail-cook").disabled = !steps.length;
    if (!steps.length) {
      stepsBox.innerHTML = '<div class="kv"><span class="v">なし</span></div>';
    } else {
      steps.forEach((t, i) => {
        const el = document.createElement("div");
        el.className = "kv step-view";
        el.innerHTML = '<span class="num"></span><span class="k"></span>';
        el.querySelector(".num").textContent = (i + 1) + ".";
        el.querySelector(".k").textContent = t;
        stepsBox.appendChild(el);
      });
    }
    $("detail-status").textContent = "";
    disarmDelete();
    show("detail");
  }

  const currentDetail = () => loadSaved().find((r) => r.id === state.detailId);

  // 保存したレシピを、選んだ人数の分量で表示する（保存内容は変えない）
  function scaledRecipe(recipe, servings) {
    const factor = servings / (recipe.servings || DEFAULT_SERVINGS);
    return {
      ingredients: Amounts.scaleRows(recipe.ingredients, factor),
      seasonings: Amounts.scaleRows(recipe.seasonings, factor),
    };
  }

  function renderDetailAmounts(recipe) {
    const n = state.detailServings;
    const scaled = scaledRecipe(recipe, n);
    $("serv-detail").textContent = n + "人分";
    document.querySelector('[data-serv="detail"][data-delta="-1"]').disabled = n <= 1;
    document.querySelector('[data-serv="detail"][data-delta="1"]').disabled = n >= MAX_SERVINGS;
    renderKV("detail-ingredients", scaled.ingredients);
    renderKV("detail-seasonings", scaled.seasonings);
  }

  // ---------- 買い物リスト ----------
  function loadShop() {
    try {
      const s = JSON.parse(localStorage.getItem(SHOP_KEY) || "{}");
      return { selected: s.selected || {}, checked: s.checked || {} };
    } catch (e) {
      return { selected: {}, checked: {} };
    }
  }
  function storeShop(shop) {
    try { localStorage.setItem(SHOP_KEY, JSON.stringify(shop)); } catch (e) { /* 保存できなくても表示は続ける */ }
  }

  function shoppingItems(shop, recipes) {
    const ing = [];
    const sea = [];
    for (const r of recipes) {
      const n = shop.selected[r.id];
      if (!n) continue;
      const scaled = scaledRecipe(r, n);
      scaled.ingredients.forEach((x) => ing.push({ ...x, source: r.title }));
      scaled.seasonings.forEach((x) => sea.push({ ...x, source: r.title }));
    }
    return { ingredients: Amounts.combine(ing), seasonings: Amounts.combine(sea) };
  }

  function renderShopping() {
    const shop = loadShop();
    const recipes = loadSaved();
    // 削除されたレシピの選択は外す
    for (const id of Object.keys(shop.selected)) if (!recipes.some((r) => r.id === id)) delete shop.selected[id];
    storeShop(shop);

    const box = $("shop-recipes");
    box.innerHTML = "";
    if (!recipes.length) {
      box.innerHTML = '<div class="empty">保存したレシピがありません。先にレシピを保存してください。</div>';
    }
    for (const r of recipes) {
      const on = !!shop.selected[r.id];
      const n = shop.selected[r.id] || r.servings || DEFAULT_SERVINGS;
      const el = document.createElement("div");
      el.className = "shop-recipe";
      el.innerHTML =
        '<label><input type="checkbox"><span class="t"></span></label>' +
        '<div class="servings"><button class="serv-btn" type="button" aria-label="1人減らす">−</button>' +
        '<span class="serv-label"></span><button class="serv-btn" type="button" aria-label="1人増やす">＋</button></div>';
      const cb = el.querySelector("input");
      cb.checked = on;
      el.querySelector(".t").textContent = r.title;
      const stepper = el.querySelector(".servings");
      stepper.hidden = !on;
      el.querySelector(".serv-label").textContent = n + "人分";
      const [minus, plus] = el.querySelectorAll(".serv-btn");
      minus.disabled = n <= 1;
      plus.disabled = n >= MAX_SERVINGS;
      cb.addEventListener("change", () => {
        const s = loadShop();
        if (cb.checked) s.selected[r.id] = r.servings || DEFAULT_SERVINGS;
        else delete s.selected[r.id];
        storeShop(s);
        renderShopping();
      });
      const bump = (d) => {
        const s = loadShop();
        s.selected[r.id] = Math.min(MAX_SERVINGS, Math.max(1, (s.selected[r.id] || n) + d));
        storeShop(s);
        renderShopping();
      };
      minus.addEventListener("click", () => bump(-1));
      plus.addEventListener("click", () => bump(1));
      box.appendChild(el);
    }

    const items = shoppingItems(shop, recipes);
    renderShopList("shop-ingredients", items.ingredients, shop);
    renderShopList("shop-seasonings", items.seasonings, shop);
    const any = items.ingredients.length + items.seasonings.length > 0;
    $("shop-copy").disabled = !any;
    $("shop-uncheck").disabled = !Object.keys(shop.checked).length;
  }

  function renderShopList(boxId, items, shop) {
    const box = $(boxId);
    box.innerHTML = "";
    if (!items.length) {
      box.innerHTML = '<div class="kv"><span class="v">' +
        (Object.keys(shop.selected).length ? "なし" : "上でレシピを選ぶと、ここに表示されます") + "</span></div>";
      return;
    }
    for (const it of items) {
      const key = boxId + ":" + Amounts.itemKey(it.name);
      const el = document.createElement("label");
      el.className = "shop-item" + (shop.checked[key] ? " done" : "");
      el.innerHTML = '<input type="checkbox"><span class="k"><span class="n"></span><span class="src"></span></span><span class="v"></span>';
      const cb = el.querySelector("input");
      cb.checked = !!shop.checked[key];
      el.querySelector(".n").textContent = it.name;
      el.querySelector(".src").textContent = it.sources.length > 1 ? it.sources.join("・") : "";
      el.querySelector(".v").textContent = it.amount;
      cb.addEventListener("change", () => {
        const s = loadShop();
        if (cb.checked) s.checked[key] = true;
        else delete s.checked[key];
        storeShop(s);
        el.classList.toggle("done", cb.checked);
        $("shop-uncheck").disabled = !Object.keys(s.checked).length;
      });
      box.appendChild(el);
    }
  }

  function shoppingText() {
    const shop = loadShop();
    const items = shoppingItems(shop, loadSaved());
    const lines = (boxId, list) => list
      .filter((it) => !shop.checked[boxId + ":" + Amounts.itemKey(it.name)])
      .map((it) => "・" + it.name + (it.amount ? "　" + it.amount : ""));
    const parts = [];
    const a = lines("shop-ingredients", items.ingredients);
    const b = lines("shop-seasonings", items.seasonings);
    if (a.length) parts.push("【買うもの】\n" + a.join("\n"));
    if (b.length) parts.push("【調味料（家にあるか確認）】\n" + b.join("\n"));
    return parts.join("\n\n");
  }

  function openShopping() {
    renderShopping();
    show("shopping");
  }

  // ---------- イベント ----------
  $("btn-key-save").addEventListener("click", () => {
    const v = $("api-key").value.trim();
    if (!v) { toast("キーを貼り付けてください"); return; }
    RecipeAI.setKey(v);
    renderAiSettings();
    toast("APIキーを保存しました");
  });
  $("btn-key-clear").addEventListener("click", () => {
    RecipeAI.setKey("");
    renderAiSettings();
    toast("APIキーを削除しました");
  });

  $("photo").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ""; // 同じ写真をもう一度選べるように
    if (file && !state.busy) recognize(file);
  });

  $("title").addEventListener("input", (e) => {
    state.title = e.target.value;
    updateButtons();
  });

  document.querySelectorAll("[data-add]").forEach((b) =>
    b.addEventListener("click", () => {
      const kind = b.dataset.add;
      state[kind].push({ name: "", amount: "" });
      renderList(kind);
      updateButtons();
      const inputs = $("list-" + kind).querySelectorAll("input.name");
      if (inputs.length) inputs[inputs.length - 1].focus();
    })
  );

  document.querySelectorAll("[data-copy]").forEach((b) =>
    b.addEventListener("click", () => {
      const kind = b.dataset.copy;
      copyAndTell(RecipeParser.formatList(state[kind]), kind === "ingredients" ? "材料" : "調味料");
    })
  );

  $("btn-add-step").addEventListener("click", () => {
    state.steps.push("");
    renderSteps();
    updateButtons();
    const tas = $("list-steps").querySelectorAll("textarea");
    if (tas.length) tas[tas.length - 1].focus();
  });
  $("btn-copy-steps").addEventListener("click", () =>
    copyAndTell(RecipeParser.formatSteps(state.steps), "作り方")
  );

  $("btn-copy-all").addEventListener("click", () =>
    copyAndTell(RecipeParser.formatAll(titleWithServings(state.title, state.servings), state.ingredients, state.seasonings, state.steps), "レシピ全体")
  );

  // 人数の − ＋
  document.querySelectorAll("[data-serv]").forEach((b) =>
    b.addEventListener("click", () => {
      const delta = parseInt(b.dataset.delta, 10);
      if (b.dataset.serv === "main") {
        changeServings(delta);
      } else {
        state.detailServings = Math.min(MAX_SERVINGS, Math.max(1, state.detailServings + delta));
        const r = currentDetail();
        if (r) renderDetailAmounts(r);
      }
    })
  );

  document.querySelectorAll("[data-open-shopping]").forEach((b) => b.addEventListener("click", openShopping));
  $("shop-copy").addEventListener("click", () => {
    const text = shoppingText();
    if (text) copyAndTell(text, "買い物リスト");
    else toast("すべて買い終わっています");
  });
  $("shop-uncheck").addEventListener("click", () => {
    const s = loadShop();
    s.checked = {};
    storeShop(s);
    renderShopping();
  });
  $("btn-save").addEventListener("click", saveRecipe);
  $("btn-new").addEventListener("click", resetForm);
  $("btn-show-saved").addEventListener("click", () => { renderSaved(); show("saved"); });

  document.querySelectorAll("[data-back]").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.back === "saved") renderSaved();
      show(b.dataset.back);
    })
  );

  $("detail-copy").addEventListener("click", () => {
    const r = currentDetail();
    if (!r) return;
    const scaled = scaledRecipe(r, state.detailServings);
    copyAndTell(RecipeParser.formatAll(titleWithServings(r.title, state.detailServings), scaled.ingredients, scaled.seasonings, r.steps), "レシピ全体");
  });
  $("detail-open").addEventListener("click", () => {
    const r = currentDetail();
    if (r) openRecipe(r);
  });
  // 削除は2回押しで確定（埋め込み表示では confirm() が使えないため）
  let deleteArmed = false;
  let deleteTimer = null;
  function disarmDelete() {
    deleteArmed = false;
    clearTimeout(deleteTimer);
    $("detail-delete").textContent = "このレシピを削除";
  }
  $("detail-delete").addEventListener("click", () => {
    const r = currentDetail();
    if (!r) return;
    if (!deleteArmed) {
      deleteArmed = true;
      $("detail-delete").textContent = "もう一度押すと削除します";
      deleteTimer = setTimeout(disarmDelete, 4000);
      return;
    }
    disarmDelete();
    storeSaved(loadSaved().filter((x) => x.id !== r.id));
    if (state.editingId === r.id) { state.editingId = null; updateButtons(); }
    renderSaved();
    show("saved");
  });

  // ---------- 料理モード ----------
  CookMode.setup();
  $("btn-cook").addEventListener("click", () => {
    CookMode.open(
      { title: state.title, servings: state.servings, ingredients: state.ingredients, seasonings: state.seasonings, steps: state.steps },
      { from: () => { show("main"); } }
    );
  });
  $("detail-cook").addEventListener("click", () => {
    const r = currentDetail();
    if (!r) return;
    const scaled = scaledRecipe(r, state.detailServings);
    const id = r.id;
    CookMode.open(
      { title: r.title, servings: state.detailServings, ingredients: scaled.ingredients, seasonings: scaled.seasonings, steps: r.steps },
      { from: () => { showDetail(id); } }
    );
  });

  renderMain();
  renderAiSettings();
})();
