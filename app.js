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
    editingId: null,
    busy: false,
    detailId: null,
  };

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
    for (const v of ["main", "saved", "detail"]) $("view-" + v).hidden = v !== view;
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
      name.addEventListener("input", () => { row.name = name.value; updateButtons(); });
      amount.addEventListener("input", () => { row.amount = amount.value; });
      el.querySelector(".del").addEventListener("click", () => {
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
    $("btn-new").disabled = state.busy;
    $("pick-label").parentElement.classList.toggle("disabled", state.busy);
  }

  function renderMain() {
    $("title").value = state.title;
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
      const result = RecipeParser.parse(lines);
      state.ingredients = result.ingredients;
      state.seasonings = result.seasonings;
      state.steps = result.steps;
      // 手入力したレシピ名は上書きしない
      if (result.title && (state.title === "" || state.title === state.autoTitle)) {
        state.title = result.title;
        state.autoTitle = result.title;
      }
      renderMain();

      if (!result.ingredients.length && !result.seasonings.length) {
        setStatus("文字は読み取れましたが、材料を見つけられませんでした。下の「元の文章」を見ながら手で追加してください。");
      } else {
        setStatus(
          "読み取りました（材料" + result.ingredients.length + "件・調味料" + result.seasonings.length +
          "件・作り方" + result.steps.length + "手順）。内容を確認して、必要なら修正してください。"
        );
      }
    } catch (e) {
      console.error(e);
      setStatus("読み取りに失敗しました：" + (e && e.message ? e.message : e));
    } finally {
      state.busy = false;
      $("progress").hidden = true;
      updateButtons();
    }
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
        "材料 " + r.ingredients.length + "件・調味料 " + r.seasonings.length + "件・" + formatDate(r.createdAt);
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
    state.detailId = id;
    $("detail-title").textContent = recipe.title;
    renderKV("detail-ingredients", recipe.ingredients);
    renderKV("detail-seasonings", recipe.seasonings);
    const stepsBox = $("detail-steps");
    stepsBox.innerHTML = "";
    const steps = recipe.steps || [];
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

  // ---------- イベント ----------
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
    copyAndTell(RecipeParser.formatAll(state.title, state.ingredients, state.seasonings, state.steps), "レシピ全体")
  );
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
    if (r) copyAndTell(RecipeParser.formatAll(r.title, r.ingredients, r.seasonings, r.steps), "レシピ全体");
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

  renderMain();
})();
