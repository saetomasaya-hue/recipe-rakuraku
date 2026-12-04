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
    const steps = [];
    let title = null;

    const addStep = (text) => {
      const numbered = STEP_NUMBER.test(text);
      // 先頭の番号と、日本語より前に付いた読み取りの切れ端を取る
      let body = text.replace(STEP_NUMBER, "").replace(/^[^぀-ヿ㐀-鿿]+/u, "").trim();
      if (!body) return;
      body = body.replace(/([぀-ヿ㐀-鿿、。])[\s　]+(?=[぀-ヿ㐀-鿿、。])/gu, "$1");
      const last = steps[steps.length - 1];
      // 番号がなく、前の手順が「。」で終わっていなければ、折り返しの続きとしてつなげる
      if (!numbered && last !== undefined && !/[。！!]$/u.test(last)) {
        steps[steps.length - 1] = last + body;
      } else {
        steps.push(body);
      }
    };

    for (const raw of lines) {
      const line = cleanLine(raw);
      if (!line) continue;

      if (isStepsHeading(line)) { mode = "steps"; continue; }
      if (isIngredientHeading(line)) { mode = "ingredient"; continue; }
      if (isSeasoningHeading(line)) { mode = "seasoning"; continue; }

      if (mode === "steps") {
        if (!isJunk(line)) addStep(line);
        continue;
      }

      // 「A 醤油 大さじ1」のように合わせ調味料の記号が頭についた行
      const groupPrefixed = /^[ABCＡＢＣⒶⒷⒸ][\s　]/u.test(line);
      const cleaned = removeBullet(groupPrefixed ? line.slice(1) : line);
      if ([...cleaned].length < 2 || isNoise(cleaned) || isJunk(cleaned)) continue;

      // 文章になっている行は作り方。材料のあとに出てきたら、以降は作り方として扱う
      if (isStepLike(cleaned)) {
        addStep(cleaned);
        if (ingredients.length || seasonings.length) mode = "steps";
        continue;
      }

      let row = fixAmount(splitNameAndAmount(cleaned));
      // 名前が読めず「小さじ1/3」だけ残った行は、名前を空にして分量だけ残す（あとで手で入力できる）
      const spoonOnly = /^(?:大さじ|小さじ|大匙|小匙|カップ)$/u.test(row.name);
      if (spoonOnly) row = { name: "", amount: row.name + row.amount };
      else if (!isPlausibleRow(row)) continue;

      // 見出しより前で、分量のない最初のまともな行をレシピ名の候補にする
      if (mode === "unknown" && !row.amount) {
        if (title === null && [...cleaned].length >= 3) title = cleaned;
        continue;
      }

      const isSeasoning = SEASONING_WORDS.some((w) => row.name.includes(w));
      if (mode === "seasoning" || isSeasoning || groupPrefixed || spoonOnly) seasonings.push(row);
      else ingredients.push(row);
    }
    return { title, ingredients, seasonings, steps };
  }

  // ---- 読み取りの崩れ対策 ----

  const CJK = /[぀-ヿ㐀-鿿豈-﫿々〆ヶ]/gu;
  const STEP_NUMBER = /^(?:[\d０-９]{1,2}|[①-⑳])(?:[.．、)）:：]|\s|　)+/u;
  const UNIT_WORDS = /^(?:g|kg|ml|mL|cc|cm|mm|L|l|tsp|tbsp|cup|oz|lb|g\)|ml\)|個|本|枚|片)$/u;

  // 点線（……・・・ーーー）を区切りに、写真などから紛れ込む記号を取り除く
  function cleanLine(raw) {
    return raw
      .replace(/[\\|_*#$%^&@<>=~{}\[\]"'`;]+/gu, " ")
      .replace(/(?:[.…‥・･。、ー一－—―\-~～]\s*){3,}/gu, "　")
      .replace(/[ \t]{2,}/gu, " ")
      .trim()
      // 行頭の「aa」「p」のような小文字だけの切れ端
      .replace(/^(?:[a-z]{1,2}[\s　]+)+/u, "")
      .trim();
  }

  // 名前の後ろに残った点線の切れ端（「豚バラ薄切り肉 ea一一」）を取る
  function tidyName(name) {
    return name
      .replace(/[\s　]+(?:[A-Za-z]{1,2})?[一ー－—―・…‥.]+$/u, "")
      .replace(/[\s　]+[a-z]{1,2}$/u, "")
      .replace(/[\s　]+[぀-ヿ]$/u, "")
      .replace(/^[一ー－—―・…‥.\s　]+/u, "")
      .trim();
  }

  // 日本語がほとんどなく、数字と単位でもない行は読み取りの崩れとして捨てる
  function isJunk(text) {
    const cjk = (text.match(CJK) || []).length;
    if (cjk >= 2) {
      // 日本語があっても、1文字ずつバラバラで英字・記号だらけなら崩れ
      const latin = (text.match(/[A-Za-z]/gu) || []).length;
      return latin > cjk * 2;
    }
    const tokens = text.split(/[\s　]+/u).filter(Boolean);
    return !tokens.some((t) => /^[\d０-９.\/／]+$/u.test(t) || UNIT_WORDS.test(t)) || cjk === 0 && tokens.length < 2;
  }

  // 作り方の文章らしいか（句点がある、長い文で読点がある、「〜する。」で終わる など）
  function isStepLike(text) {
    const body = text.replace(STEP_NUMBER, "");
    if (/。/u.test(body)) return true;
    const len = [...body].length;
    if (len >= 18 && /、/u.test(body)) return true;
    return STEP_NUMBER.test(text) && len >= 8 && /[぀-ゟ]{3,}/u.test(body);
  }

  // 「1508」→「150g」のように、g が 8 と読まれた分量を直す
  function fixAmount(row) {
    const name = tidyName(row.name);
    const m = row.amount.match(/^([\d０-９]{2,4})8$/u);
    return { name, amount: m ? m[1] + "g" : row.amount };
  }

  // 材料の行として成り立つか（名前に日本語や英単語があり、分量が短い）
  function isPlausibleRow(row) {
    const name = row.name;
    const cjk = (name.match(CJK) || []).length;
    if (cjk === 0 && !/[A-Za-z]{3,}/u.test(name)) return false;
    if ([...row.amount].length > 16 || /[。、]/u.test(row.amount)) return false;
    return true;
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

  function formatSteps(steps) {
    return (steps || [])
      .map((s) => (s || "").trim())
      .filter(Boolean)
      .map((s, i) => (i + 1) + ". " + s)
      .join("\n");
  }

  function formatAll(title, ingredients, seasonings, steps) {
    const parts = [];
    if (title && title.trim()) parts.push(title.trim());
    if (ingredients.length) parts.push("【材料】\n" + formatList(ingredients));
    if (seasonings.length) parts.push("【調味料】\n" + formatList(seasonings));
    const stepText = formatSteps(steps);
    if (stepText) parts.push("【作り方】\n" + stepText);
    return parts.join("\n\n");
  }

  const api = { parse, splitNameAndAmount, formatList, formatSteps, formatAll };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.RecipeParser = api;
})(this);
