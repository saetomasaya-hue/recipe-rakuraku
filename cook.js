// レシピらくらく：料理モード（手順を1つずつ大きく表示、画面スリープ防止、タイマー）
(function (global) {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const SIZE_KEY = "cook-text-size-v1";
  const SIZES = ["s", "m", "l"];

  const cook = {
    recipe: null,
    page: 0,          // 0 = 材料の確認、1〜N = 手順、N+1 = できあがり
    timers: [],       // { id, label, total, end, pausedLeft, done }
    tick: null,
    wakeLock: null,
    prevView: null,
    checked: new Set(), // そろえた材料（ページを移っても覚えておく）
  };

  // ---------- 手順の中の時間を見つける（「5分」「2〜3分」「30秒」「1時間半」など） ----------
  function normalize(s) {
    return (s || "")
      .replace(/[０-９]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[～〜~－\-]/gu, "〜");
  }

  function findTimes(text) {
    const s = normalize(text);
    const out = [];
    const re = /(\d+(?:\.\d+)?)\s*(?:〜\s*(\d+(?:\.\d+)?)\s*)?(時間半|時間|分半|分|秒)/gu;
    let m;
    // 「1分30秒」はひとつの時間として扱う
    const combo = /(\d+)\s*分\s*(\d+)\s*秒/gu;
    while ((m = combo.exec(s))) out.push({ sec: parseInt(m[1], 10) * 60 + parseInt(m[2], 10), label: m[0].replace(/\s/gu, "") });
    const rest = s.replace(combo, (x) => "＊".repeat(x.length));
    while ((m = re.exec(rest))) {
      // 「1分間隔」「3分の1」のような時間でないものは除く
      const after = rest.slice(re.lastIndex, re.lastIndex + 2);
      if (/^の\d/u.test(after) || /^の[1-9一二三]/u.test(after)) continue;
      const v = parseFloat(m[2] || m[1]); // 幅があるときは長い方（焼き不足を防ぐ）
      const unit = m[3];
      let sec = 0;
      if (unit === "時間") sec = v * 3600;
      else if (unit === "時間半") sec = v * 3600 + 1800;
      else if (unit === "分") sec = v * 60;
      else if (unit === "分半") sec = v * 60 + 30;
      else sec = v;
      sec = Math.round(sec);
      if (sec < 5 || sec > 24 * 3600) continue;
      if (out.some((t) => t.sec === sec)) continue;
      out.push({ sec, label: m[0].replace(/\s/gu, "") });
    }
    return out;
  }

  function fmt(sec) {
    sec = Math.max(0, Math.ceil(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }

  // ---------- 画面スリープ防止 ----------
  async function lockScreen() {
    if (!("wakeLock" in navigator)) { showWakeNote(false); return; }
    try {
      if (cook.wakeLock && !cook.wakeLock.released) return;
      cook.wakeLock = await navigator.wakeLock.request("screen");
      showWakeNote(true);
    } catch (e) {
      showWakeNote(false);
    }
  }
  function unlockScreen() {
    if (cook.wakeLock) {
      cook.wakeLock.release().catch(() => {});
      cook.wakeLock = null;
    }
  }
  function showWakeNote(ok) {
    $("cook-wake").textContent = ok ? "☀ 画面は消えません" : "画面が消える場合は、iPhoneの設定で自動ロックを延ばしてください";
    $("cook-wake").classList.toggle("warn", !ok);
  }

  // ---------- 音（タイマー終了） ----------
  let audio = null;
  function unlockAudio() {
    // iPhoneでは、ボタンを押したときに一度音の準備をしておかないと鳴らせない
    try {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      if (!audio) audio = new AC();
      if (audio.state === "suspended") audio.resume();
    } catch (e) { audio = null; }
  }
  function beep() {
    if (!audio) return;
    try {
      const t0 = audio.currentTime;
      for (let i = 0; i < 6; i++) {
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.type = "sine";
        o.frequency.value = i % 2 ? 660 : 880;
        const t = t0 + i * 0.35;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        o.connect(g).connect(audio.destination);
        o.start(t);
        o.stop(t + 0.3);
      }
    } catch (e) { /* 鳴らせなくても画面で知らせる */ }
  }

  // ---------- タイマー ----------
  let timerSeq = 0;
  function addTimer(sec, label) {
    unlockAudio();
    cook.timers.push({ id: ++timerSeq, label, total: sec, end: Date.now() + sec * 1000, pausedLeft: null, done: false });
    startTick();
    renderTimers();
  }
  const leftOf = (t) => (t.pausedLeft != null ? t.pausedLeft : (t.end - Date.now()) / 1000);

  function startTick() {
    if (cook.tick) return;
    cook.tick = setInterval(() => {
      let ring = false;
      for (const t of cook.timers) {
        if (!t.done && t.pausedLeft == null && leftOf(t) <= 0) { t.done = true; ring = true; }
      }
      if (ring) {
        beep();
        if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]);
      }
      renderTimers();
      if (!cook.timers.length) { clearInterval(cook.tick); cook.tick = null; }
    }, 250);
  }

  function renderTimers() {
    const box = $("cook-timers");
    const anyDone = cook.timers.some((t) => t.done);
    $("view-cook").classList.toggle("ringing", anyDone);
    box.hidden = !cook.timers.length;
    // 押しているボタンが消えないように、数字だけ書き換えられるときは書き換える
    const ids = cook.timers.map((t) => t.id + (t.done ? "d" : t.pausedLeft != null ? "p" : "r")).join(",");
    if (box.dataset.ids !== ids) {
      box.dataset.ids = ids;
      box.innerHTML = "";
      for (const t of cook.timers) {
        const el = document.createElement("div");
        el.className = "cook-timer" + (t.done ? " done" : "");
        el.dataset.id = t.id;
        el.innerHTML =
          '<span class="tl"></span><span class="tt"></span>' +
          (t.done ? "" : '<button type="button" class="tp"></button>') +
          '<button type="button" class="tx"></button>';
        el.querySelector(".tl").textContent = t.label;
        if (!t.done) {
          const p = el.querySelector(".tp");
          p.textContent = t.pausedLeft != null ? "再開" : "一時停止";
          p.addEventListener("click", () => {
            if (t.pausedLeft != null) { t.end = Date.now() + t.pausedLeft * 1000; t.pausedLeft = null; }
            else t.pausedLeft = leftOf(t);
            renderTimers();
          });
        }
        const x = el.querySelector(".tx");
        x.textContent = t.done ? "止める" : "✕";
        x.setAttribute("aria-label", t.done ? "アラームを止める" : "タイマーを消す");
        x.addEventListener("click", () => {
          cook.timers = cook.timers.filter((y) => y !== t);
          renderTimers();
        });
        box.appendChild(el);
      }
    }
    for (const el of box.children) {
      const t = cook.timers.find((y) => String(y.id) === el.dataset.id);
      if (t) el.querySelector(".tt").textContent = t.done ? "時間です！" : fmt(leftOf(t));
    }
    if (anyDone && cook.tick) beepAgain();
    else if (!anyDone) lastBeep = 0;
  }
  // 止めるまで数秒おきに鳴らし続ける
  let lastBeep = 0;
  function beepAgain() {
    const now = Date.now();
    if (now - lastBeep > 4000) {
      if (lastBeep) beep();
      lastBeep = now;
    }
  }

  // ---------- 描画 ----------
  function pages() { return cook.recipe.steps.length + 2; }

  function renderKV(rows) {
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      const el = document.createElement("label");
      el.className = "cook-ing";
      el.innerHTML = '<input type="checkbox"><span class="k"></span><span class="v"></span>';
      el.querySelector(".k").textContent = r.name;
      el.querySelector(".v").textContent = r.amount;
      const key = r.name + "|" + r.amount;
      const cb = el.querySelector("input");
      cb.checked = cook.checked.has(key);
      el.classList.toggle("done", cb.checked);
      cb.addEventListener("change", () => {
        if (cb.checked) cook.checked.add(key); else cook.checked.delete(key);
        el.classList.toggle("done", cb.checked);
      });
      frag.appendChild(el);
    }
    return frag;
  }

  function ingredientsBlock(compact) {
    const box = document.createElement("div");
    const r = cook.recipe;
    const add = (title, rows) => {
      if (!rows.length) return;
      const h = document.createElement("h3");
      h.className = "cook-sub";
      h.textContent = title;
      box.appendChild(h);
      const g = document.createElement("div");
      g.className = "cook-ings";
      g.appendChild(renderKV(rows));
      box.appendChild(g);
    };
    add("材料", r.ingredients);
    add("調味料", r.seasonings);
    if (!r.ingredients.length && !r.seasonings.length) {
      const p = document.createElement("p");
      p.className = "cook-muted";
      p.textContent = "材料は登録されていません。";
      box.appendChild(p);
    }
    if (!compact) {
      const p = document.createElement("p");
      p.className = "cook-muted";
      p.textContent = "そろえたものはタップでチェックできます。";
      box.appendChild(p);
    }
    return box;
  }

  function render() {
    const r = cook.recipe;
    const n = r.steps.length;
    const p = cook.page;
    const body = $("cook-body");
    body.innerHTML = "";
    body.scrollTop = 0;
    $("cook-actions").innerHTML = "";

    if (p === 0) {
      $("cook-progress").textContent = "準備";
      const h = document.createElement("h2");
      h.className = "cook-head";
      h.textContent = "材料をそろえましょう（" + r.servings + "人分）";
      body.appendChild(h);
      body.appendChild(ingredientsBlock(false));
    } else if (p <= n) {
      $("cook-progress").textContent = "手順 " + p + " / " + n;
      const num = document.createElement("div");
      num.className = "cook-num";
      num.textContent = p;
      body.appendChild(num);
      const t = document.createElement("p");
      t.className = "cook-step";
      t.textContent = r.steps[p - 1];
      body.appendChild(t);
      const times = findTimes(r.steps[p - 1]);
      for (const tm of times) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "cook-timer-btn";
        b.textContent = "⏱ " + tm.label + "のタイマー";
        b.addEventListener("click", () => addTimer(tm.sec, "手順" + p + "・" + tm.label));
        $("cook-actions").appendChild(b);
      }
    } else {
      $("cook-progress").textContent = "完成";
      const h = document.createElement("div");
      h.className = "cook-done";
      h.innerHTML = '<div class="big">🍽</div><p>できあがり！</p><p class="cook-muted">おつかれさまでした。</p>';
      body.appendChild(h);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cook-finish";
      b.textContent = "料理モードを終わる";
      b.addEventListener("click", close);
      body.appendChild(b);
    }
    const mt = document.createElement("button");
    mt.type = "button";
    mt.className = "cook-timer-btn sub";
    mt.textContent = "＋ タイマー";
    mt.addEventListener("click", toggleManual);
    $("cook-actions").appendChild(mt);
    $("cook-manual").hidden = true;

    $("cook-prev").disabled = p === 0;
    $("cook-next").disabled = p === pages() - 1;
    $("cook-next").textContent = p === 0 ? "はじめる ›" : p === n ? "完成 ›" : "次へ ›";
    $("cook-dots").innerHTML = "";
    for (let i = 0; i < pages(); i++) {
      const d = document.createElement("span");
      d.className = "dot" + (i === p ? " on" : i < p ? " past" : "");
      $("cook-dots").appendChild(d);
    }
  }

  function go(delta) {
    const next = Math.min(pages() - 1, Math.max(0, cook.page + delta));
    if (next === cook.page) return;
    cook.page = next;
    render();
  }

  function toggleManual() {
    $("cook-manual").hidden = !$("cook-manual").hidden;
  }

  function toggleIngredients(open) {
    const sheet = $("cook-sheet");
    const show = open == null ? sheet.hidden : open;
    if (show) {
      $("cook-sheet-body").innerHTML = "";
      $("cook-sheet-body").appendChild(ingredientsBlock(true));
    }
    sheet.hidden = !show;
  }

  function applySize(size) {
    if (!SIZES.includes(size)) size = "m";
    const v = $("view-cook");
    SIZES.forEach((s) => v.classList.toggle("size-" + s, s === size));
    try { localStorage.setItem(SIZE_KEY, size); } catch (e) { /* 何もしない */ }
    $("cook-size").textContent = { s: "文字 小", m: "文字 中", l: "文字 大" }[size];
    $("cook-size").dataset.size = size;
  }

  // ---------- 開く・閉じる ----------
  function open(recipe, opts) {
    cook.recipe = {
      title: (recipe.title || "").trim() || "レシピ",
      servings: recipe.servings || 2,
      ingredients: (recipe.ingredients || []).filter((x) => (x.name || "").trim() || (x.amount || "").trim()),
      seasonings: (recipe.seasonings || []).filter((x) => (x.name || "").trim() || (x.amount || "").trim()),
      steps: (recipe.steps || []).map((s) => (s || "").trim()).filter(Boolean),
    };
    cook.page = 0;
    cook.checked = new Set();
    cook.prevView = (opts && opts.from) || null;
    $("cook-title").textContent = cook.recipe.title;
    let size = "m";
    try { size = localStorage.getItem(SIZE_KEY) || "m"; } catch (e) { /* 何もしない */ }
    applySize(size);
    document.querySelectorAll("main.view").forEach((v) => { v.hidden = v.id !== "view-cook"; });
    document.body.classList.add("cooking");
    toggleIngredients(false);
    render();
    window.scrollTo(0, 0);
    lockScreen();
  }

  function close() {
    unlockScreen();
    cook.timers = [];
    renderTimers();
    document.body.classList.remove("cooking");
    $("view-cook").hidden = true;
    if (cook.prevView) cook.prevView();
  }

  const isOpen = () => !$("view-cook").hidden;

  // ---------- イベント ----------
  function setup() {
    $("cook-prev").addEventListener("click", () => go(-1));
    $("cook-next").addEventListener("click", () => go(1));
    // タイマーが動いているときは、うっかり終了しないよう2回押しで終了
    let closeArmed = null;
    $("cook-close").addEventListener("click", () => {
      const running = cook.timers.some((t) => !t.done);
      if (running && !closeArmed) {
        $("cook-close").textContent = "もう一度で終了";
        closeArmed = setTimeout(() => { closeArmed = null; $("cook-close").textContent = "✕ 終了"; }, 3000);
        return;
      }
      clearTimeout(closeArmed);
      closeArmed = null;
      $("cook-close").textContent = "✕ 終了";
      close();
    });
    $("cook-ing-btn").addEventListener("click", () => toggleIngredients());
    $("cook-sheet-close").addEventListener("click", () => toggleIngredients(false));
    $("cook-size").addEventListener("click", () => {
      const cur = $("cook-size").dataset.size || "m";
      applySize(SIZES[(SIZES.indexOf(cur) + 1) % SIZES.length]);
    });
    document.querySelectorAll("[data-manual]").forEach((b) =>
      b.addEventListener("click", () => {
        const min = parseInt(b.dataset.manual, 10);
        addTimer(min * 60, min + "分");
        $("cook-manual").hidden = true;
      })
    );

    // 画面の横スワイプで前後の手順へ
    let sx = null, sy = null;
    const body = $("cook-body");
    body.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) { sx = null; return; }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    body.addEventListener("touchend", (e) => {
      if (sx == null) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      sx = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
    }, { passive: true });

    // PCのキーボード：← → で移動、Esc で閉じる
    document.addEventListener("keydown", (e) => {
      if (!isOpen()) return;
      if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
      else if (e.key === "Escape") {
        if (!$("cook-sheet").hidden) toggleIngredients(false);
        else close();
      }
    });

    // ほかのアプリから戻ったら、スリープ防止をかけ直し、タイマーの表示を更新する
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && isOpen()) {
        lockScreen();
        unlockAudio();
        renderTimers();
      }
    });
  }

  global.CookMode = { open, close, findTimes, setup };
})(window);
