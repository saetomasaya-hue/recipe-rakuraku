// レシピらくらく：分量の計算（人数の切り替え、買い物リストの合算）
(function (global) {
  "use strict";

  const SPOON_TSP = { "小さじ": 1, "小匙": 1, "大さじ": 3, "大匙": 3 }; // 小さじ何杯分か
  const FRACTION_CHARS = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75 };

  function normalizeDigits(s) {
    return s
      .replace(/[０-９]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[／]/gu, "/")
      .replace(/[．]/gu, ".")
      .replace(/[～]/gu, "〜");
  }

  // 「1と1/2」「1/2」「1.5」「2」「½」「1½」を数にする
  const NUM_SRC = "(\\d+(?:\\.\\d+)?\\s*と\\s*\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?[½⅓⅔¼¾]?|[½⅓⅔¼¾])";

  function toValue(text) {
    const t = text.replace(/\s/gu, "");
    let m = t.match(/^(\d+(?:\.\d+)?)と(\d+)\/(\d+)$/u);
    if (m) return parseFloat(m[1]) + parseInt(m[2], 10) / parseInt(m[3], 10);
    m = t.match(/^(\d+)\/(\d+)$/u);
    if (m) return parseInt(m[2], 10) ? parseInt(m[1], 10) / parseInt(m[2], 10) : NaN;
    m = t.match(/^(\d+(?:\.\d+)?)?([½⅓⅔¼¾])?$/u);
    if (m && (m[1] || m[2])) return (m[1] ? parseFloat(m[1]) : 0) + (m[2] ? FRACTION_CHARS[m[2]] : 0);
    return NaN;
  }

  const AMOUNT_RE = new RegExp(
    "^(各|約)?\\s*(大さじ|小さじ|大匙|小匙|カップ)?\\s*" + NUM_SRC +
    "(?:\\s*[〜\\-]\\s*" + NUM_SRC + ")?\\s*(.*)$",
    "u"
  );

  // 分量の文字列を {prefix, spoon, value, value2, unit} に分ける。数のない「少々」などは null
  function parseAmount(amount) {
    const s = normalizeDigits((amount || "").trim());
    const m = s.match(AMOUNT_RE);
    if (!m) return null;
    const value = toValue(m[3]);
    if (!isFinite(value)) return null;
    const value2 = m[4] ? toValue(m[4]) : null;
    return { prefix: m[1] || "", spoon: m[2] || "", value, value2: isFinite(value2) ? value2 : null, unit: (m[5] || "").trim() };
  }

  const isWeightUnit = (unit) => /^(?:g|kg|ml|mL|cc|l|L|グラム|ミリリットル)/u.test(unit);

  // 数を読みやすく：大さじ・個数などは 1/2・1/3・1/4 刻みの分数、g・ml は整数
  function formatValue(v, unit, spoon) {
    if (v <= 0) return "0";
    if (!spoon && isWeightUnit(unit)) {
      if (v >= 10) return String(Math.round(v));
      return String(Math.round(v * 10) / 10);
    }
    const whole = Math.floor(v + 1e-9);
    const rest = v - whole;
    if (rest < 0.04) return String(whole);
    if (rest > 0.96) return String(whole + 1);
    const fractions = [[1, 4], [1, 3], [1, 2], [2, 3], [3, 4]];
    for (const [n, d] of fractions) {
      if (Math.abs(rest - n / d) < 0.04) return whole ? whole + "と" + n + "/" + d : n + "/" + d;
    }
    return String(Math.round(v * 10) / 10);
  }

  function formatParsed(p) {
    let text = p.prefix + p.spoon + formatValue(p.value, p.unit, p.spoon);
    if (p.value2 !== null) text += "〜" + formatValue(p.value2, p.unit, p.spoon);
    return text + p.unit;
  }

  // 分量を factor 倍にする。「少々」「適量」など数のないものはそのまま
  function scaleAmount(amount, factor) {
    if (!amount || factor === 1) return amount;
    const p = parseAmount(amount);
    if (!p) return amount;
    p.value *= factor;
    if (p.value2 !== null) p.value2 *= factor;
    // 「1枚(300g)」のかっこ内の重さも一緒に変える
    p.unit = p.unit.replace(/([(（][^)）\d]*)(\d+(?:\.\d+)?)(\s*(?:g|ml|cc|kg))/gu,
      (_, a, n, u) => a + formatValue(parseFloat(n) * factor, u.trim(), "") + u);
    return formatParsed(p);
  }

  function scaleRows(rows, factor) {
    return rows.map((r) => ({ name: r.name, amount: scaleAmount(r.amount, factor) }));
  }

  // 「材料（2人分）」「2〜3人分」「4人前」から人数を読む
  function servingsFromText(text) {
    const m = normalizeDigits(text || "").match(/(\d+)\s*(?:〜\s*\d+\s*)?人(?:分|前)/u);
    return m ? parseInt(m[1], 10) : null;
  }

  // ---- 買い物リスト ----

  // 同じ材料としてまとめるための名前（空白・かっこ書きを除く）
  function itemKey(name) {
    return (name || "").replace(/[\s　]/gu, "").replace(/[(（][^)）]*[)）]/gu, "");
  }

  // 単位をそろえる：「本分」→「本」、かっこ書きを除く
  function unitKey(unit) {
    return unit.replace(/[(（][^)）]*[)）]/gu, "").replace(/分$/u, "").trim();
  }

  // items: [{name, amount}] を合算して [{name, amount, sources}] を返す
  function combine(items) {
    const groups = new Map();
    for (const it of items) {
      const key = itemKey(it.name);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { name: it.name.trim(), entries: [], sources: new Set() });
      const g = groups.get(key);
      g.entries.push(it.amount || "");
      if (it.source) g.sources.add(it.source);
    }

    const result = [];
    for (const g of groups.values()) {
      const sums = new Map(); // 単位ごとの合計
      let spoonTsp = 0;
      let spoonCount = 0;
      const others = [];
      for (const amount of g.entries) {
        const p = parseAmount(amount);
        if (!p || p.value2 !== null || p.prefix === "各") {
          const t = (amount || "").trim();
          if (t && !others.includes(t)) others.push(t);
          continue;
        }
        if (p.spoon && SPOON_TSP[p.spoon] && !p.unit) {
          spoonTsp += p.value * SPOON_TSP[p.spoon];
          spoonCount++;
          continue;
        }
        const u = (p.spoon || "") + "|" + unitKey(p.unit);
        const cur = sums.get(u) || { spoon: p.spoon, unit: unitKey(p.unit), value: 0 };
        cur.value += p.value;
        sums.set(u, cur);
      }

      const parts = [];
      if (spoonCount) {
        // 小さじ3杯以上は大さじに直す（大さじ2と小さじ1 など）
        const tbsp = Math.floor((spoonTsp + 1e-9) / 3);
        const tsp = spoonTsp - tbsp * 3;
        if (tbsp && tsp > 0.04) parts.push("大さじ" + formatValue(tbsp, "", "大さじ") + "と小さじ" + formatValue(tsp, "", "小さじ"));
        else if (tbsp) parts.push("大さじ" + formatValue(spoonTsp / 3, "", "大さじ"));
        else parts.push("小さじ" + formatValue(tsp, "", "小さじ"));
      }
      for (const s of sums.values()) parts.push(s.spoon + formatValue(s.value, s.unit, s.spoon) + s.unit);
      // 数のある分量があるときは「少々」「適量」は省く
      for (const o of others) if (!(parts.length && /^(?:少々|適量|適宜|お好みで.*)$/u.test(o))) parts.push(o);

      result.push({ name: g.name, amount: parts.join("＋"), sources: [...g.sources] });
    }
    return result;
  }

  const api = { parseAmount, scaleAmount, scaleRows, servingsFromText, combine, itemKey };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Amounts = api;
})(this);
