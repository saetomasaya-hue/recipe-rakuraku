// レシピらくらく：材料・調味料の簡易分類（iOS版 RecipeParser と同じ考え方）
// 曖昧な表現は必ず画面で確認・修正してください。
(function (global) {
  "use strict";

  const SEASONING_WORDS = [
    "醤油", "しょうゆ", "しょう油", "みりん", "酒", "砂糖", "塩", "こしょう", "コショウ",
    "胡椒", "味噌", "みそ", "酢", "ポン酢", "めんつゆ", "白だし", "だし", "出汁",
    "オイスターソース", "ウスターソース", "中濃ソース", "とんかつソース", "ソース",
    "ごま油", "胡麻油", "サラダ油", "オリーブオイル", "ラー油", "鶏ガラ", "鶏がら",
    "コンソメ", "マヨネーズ", "ケチャップ", "豆板醤", "コチュジャン", "甜麺醤",
    "はちみつ", "蜂蜜", "にんにく", "ニンニク", "生姜", "しょうが", "ショウガ",
    "チューブ", "顆粒", "ほんだし", "味の素", "うま味調味料",
  ];

  const NUM = "[\\d０-９½¼¾⅓⅔]";
  const NUMREST = "[\\d０-９½¼¾⅓⅔.．/／〜～\\-]*";
  const SPOON = "(?:大さじ|小さじ|大匙|小匙|カップ)";
  const AMOUNT_BODY =
    "(?:(?:各|約)?\\s*" + SPOON + "?\\s*" + NUM + NUMREST + ".*" +
    "|各?(?:少々|適量|適宜)|ひとつまみ|ひとかけ|お好みで.*" +
    "|[一二三四五六七八九十半]+(?:個|本|枚|片|かけ|株|束|切れ|玉|房|袋|缶|パック|分).*)";

  // 1.「豚肉　200g」「醤油：大さじ1」「卵…2個」のように区切りがある形
  const SEPARATED = new RegExp("^(.+?)[：:\\s　・…‥]+(" + AMOUNT_BODY + ")$", "u");
  // 2.「豚肉200g」「塩少々」のように区切りがない形
  const JOINED = new RegExp(
    "^(.+?)((?:各|約)?" + SPOON + "?\\s*" + NUM + "+" + NUMREST + ".*|各?(?:少々|適量|適宜)|ひとつまみ|お好みで)$",
    "u"
  );

  function splitNameAndAmount(text) {
    for (const re of [SEPARATED, JOINED]) {
      const m = text.match(re);
      if (!m) continue;
      const name = m[1].trim();
      if (!/[^\d０-９\s.:：/／]/u.test(name)) continue; // 名前が数字や記号だけなら分割しない
      return { name, amount: m[2].trim() };
    }
    return { name: text, amount: "" };
  }

  function normalizedHeading(line) {
    const stripped = line.replace(/[\d０-９]+[〜～\-]?[\d０-９]*(?:人分|人前|個分|食分)/gu, "");
    const symbols = "【】[]〈〉<>()（）:：・■□●◆★☆《》「」.";
    return [...stripped].filter((c) => !symbols.includes(c) && !/\s/u.test(c)).join("");
  }

  function isIngredientHeading(line) {
    const h = normalizedHeading(line);
    return ["材料", "具材", "材料表", "主な材料", "用意するもの", "Ingredients", "INGREDIENTS"].includes(h) ||
      (h.startsWith("材料") && [...h].length <= 6);
  }

  function isStepsHeading(line) {
    const h = normalizedHeading(line);
    return ["作り方", "つくり方", "作りかた", "手順", "調理手順", "ポイント", "コツ", "Directions", "Steps"].includes(h) ||
      (h.startsWith("作り方") && [...h].length <= 6);
  }

  function isSeasoningHeading(line) {
    const h = normalizedHeading(line);
    return ["調味料", "合わせ調味料", "調味料A", "調味料B", "タレ", "たれ", "合わせだれ", "下味",
      "A", "B", "C", "Ａ", "Ｂ", "Ｃ", "Ⓐ", "Ⓑ"].includes(h);
  }

  function removeBullet(line) {
    return line.replace(/^[・●○◯◎★☆■□▪◆◇\-−*※✓✔•\s　]+/u, "").trim();
  }

  // 時刻・電池残量・「2人分」・URLなど材料ではない行
  function isNoise(text) {
    return [
      /^[\d０-９:：%％.\s/／]+$/u,
      /^[（(]?[\d０-９]+[〜～\-]?[\d０-９]*人(?:分|前)[）)]?$/u,
      /^[\d０-９]{1,2}[:：][\d０-９]{2}/u,
      /https?:\/\/|www\.|\.com|\.jp/u,
    ].some((re) => re.test(text));
  }

  function parse(lines) {
    const ingredients = [];
    const seasonings = [];
    let mode = "unknown";
    let title = null;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      if (isStepsHeading(line)) { mode = "steps"; continue; }
      if (isIngredientHeading(line)) { mode = "ingredient"; continue; }
      if (isSeasoningHeading(line)) { mode = "seasoning"; continue; }
      if (mode === "steps") continue;

      // 「A 醤油 大さじ1」のように合わせ調味料の記号が頭についた行
      const groupPrefixed = /^[ABCＡＢＣⒶⒷⒸ][\s　]/u.test(line);
      const cleaned = removeBullet(groupPrefixed ? line.slice(1) : line);
      if ([...cleaned].length < 2 || isNoise(cleaned)) continue;

      const row = splitNameAndAmount(cleaned);

      // 見出しより前で、分量のない最初のまともな行をレシピ名の候補にする
      if (mode === "unknown" && !row.amount) {
        if (title === null && [...cleaned].length >= 3) title = cleaned;
        continue;
      }

      const isSeasoning = SEASONING_WORDS.some((w) => row.name.includes(w));
      if (mode === "seasoning" || isSeasoning || groupPrefixed) seasonings.push(row);
      else ingredients.push(row);
    }
    return { title, ingredients, seasonings };
  }

  function formatList(rows) {
    return rows
      .map((r) => {
        const name = (r.name || "").trim();
        const amount = (r.amount || "").trim();
        if (!name) return amount;
        if (!amount) return name;
        return name + "：" + amount;
      })
      .filter(Boolean)
      .join("\n");
  }

  function formatAll(title, ingredients, seasonings) {
    const parts = [];
    if (title && title.trim()) parts.push(title.trim());
    if (ingredients.length) parts.push("【材料】\n" + formatList(ingredients));
    if (seasonings.length) parts.push("【調味料】\n" + formatList(seasonings));
    return parts.join("\n\n");
  }

  const api = { parse, splitNameAndAmount, formatList, formatAll };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.RecipeParser = api;
})(this);
