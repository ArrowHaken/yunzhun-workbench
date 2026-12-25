/* 云准 · 单细胞悬液质控等级 —— 唯一一份规则
 *
 * 这份文件是评级的唯一出处：实验台的评级徽章、审核页的逐项复核、
 * 确认单和存档单上的等级，全部调这里。
 *
 * 为什么单独抽出来：
 * 规则原来写在 app.js 里。现在要多一个独立的审核页，
 * 如果审核页再抄一份，两处的阈值迟早会不一致 ——
 * 实验台算出 C、审核页算出 B，这种分歧比算错更麻烦，
 * 因为没人知道该信哪一个。
 *
 * 规则来源：《单细胞悬液质控等级评判标准及风险说明》
 *                活细胞总数   活力      结团率    杂质比
 *        A        >20万      >90%      <10%      <10%
 *        B        >10万      80-90%    10-15%    10-15%
 *        C        >5万       70-80%    15-20%    15-20%
 *        D        <5万       <70%      >20%      >20%
 * 四行按行读：某项要判 A，就必须落在 A 行给它的区间里。
 * 一管只要有一项落在更差的档，这一管就是更差的那档 ——
 * 也就是「取最差」。
 */
(function (global) {
  "use strict";

  /* ---------- 数字解析 ----------
     实验室填浓度常写成 8.15×10⁶，直接 parseFloat 会读成 8.15，
     四项里的活细胞总数就跟着错一千倍。 */
  var SUP_IN = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
    "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "⁺": "+" };

  function supToNum(t) {
    return String(t).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, function (c) { return SUP_IN[c]; });
  }

  function num(v) {
    if (v === undefined || v === null) return 0;
    var t = String(v).trim();
    if (!t) return 0;
    /* 8.15×10⁶ → 8.15e6 */
    t = t.replace(/[×xX*]\s*10\s*([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+)/g, function (m, sup) {
      return "e" + supToNum(sup);
    });
    /* 8.15×10^6 / 8.15×10 6 */
    t = t.replace(/[×xX*]\s*10\s*\^?\s*([-+]?\d+)/g, "e$1");
    t = supToNum(t);
    var x = parseFloat(t);
    return isFinite(x) ? x : 0;
  }

  /* 数字印得短一点：20 万不要写成 200000 */
  function fmt0(v) {
    if (!isFinite(v)) return "";
    if (v >= 10000) {
      var w = v / 10000;
      return (w % 1 === 0 ? w : w.toFixed(1)) + " 万";
    }
    return String(Math.round(v * 10) / 10);
  }

  /* ---------- 四项 ----------
     [字段, 叫法, 方向, A 线, B 线, C 线]
     high：越大越好，A 线是下限；low：越小越好，A 线是上限。 */
  var ITEMS = [
    ["ftotal", "活细胞总数", "high", 200000, 100000, 50000],
    ["fviab", "活力", "high", 90, 80, 70],
    ["fclump", "结团率", "low", 10, 15, 20],
    ["fdebris", "杂质比", "low", 10, 15, 20]
  ];

  /* ---------- 二次评定 ----------
     四项算完还不算定：部位和物种会往上抬，最少抬到 C。
       黑名单   脉络膜、硬骨、晶状体、椎板、牙龈、牙髓
       高风险   胰腺癌、乳腺、膝关节冲洗液、肠道、腹腔灌洗液、
                睾丸、软骨、滑膜、前列腺、穿刺、脂肪、背根神经节
       特殊物种 除人、小鼠、大鼠、斑马鱼以外的
       白名单   心脏、肝脏、脾脏、胃、肾脏、肺、卵巢、脑、肌肉、
                皮下瘤、淋巴、类胚胎、血液、胸腺、骨髓
     白名单只作辅助，不抬级 —— 所以它在这里没有可执行的分支，
     留着是为了说明「这十四种不必抬」是有意的，不是漏了。
     规则原话「这个没有绝对，只是作为辅助评估」，
     所以只往上抬、不往下压：四项本来 D 的不会被抬成 C。 */
  var BLACK = ["脉络膜", "硬骨", "晶状体", "椎板", "牙龈", "牙髓"];
  var RISK = ["胰腺癌", "乳腺", "膝关节冲洗液", "肠道", "腹腔灌洗液",
    "睾丸", "软骨", "滑膜", "前列腺", "穿刺", "脂肪", "背根神经节"];
  var WHITE = ["心脏", "肝脏", "脾脏", "胃", "肾脏", "肺", "卵巢", "脑",
    "肌肉", "皮下瘤", "淋巴", "类胚胎", "血液", "胸腺", "骨髓"];
  var SPECIES_OK = ["人", "小鼠", "大鼠", "斑马鱼"];

  var DESC = {
    A: "合格 · 推荐上机",
    B: "低风险 · 可选上机",
    C: "中风险 · 不建议上机",
    D: "高风险 · 建议不上机"
  };

  function hitAny(text, list) {
    var t = String(text || "");
    for (var i = 0; i < list.length; i++) {
      if (t.indexOf(list[i]) >= 0) return list[i];
    }
    return "";
  }

  /* 返回要抬到的等级和**全部**命中理由。
     以前命中第一条就返回，理由只写一个 ——
     一管既在黑名单、物种又是猴，界面上只写「黑名单」，
     看的人会以为物种没问题，实际两个风险叠着。 */
  function second(od) {
    od = od || {};
    var site = String(od.site || "").trim();
    var sp = String(od.species || "").trim();
    var hits = [];
    if (sp && SPECIES_OK.indexOf(sp) < 0) hits.push("特殊物种 · " + sp);
    var r = hitAny(site, RISK);
    if (r) hits.push("高风险 · " + r);
    var b = hitAny(site, BLACK);
    if (b) hits.push("黑名单 · " + b);
    if (!hits.length) return null;
    return { g: "C", why: hits.join("；"), hits: hits };
  }

  /* 单项判级。high 用 >= 比下限，low 用 <= 比上限；
     边界归更差那一档（正好 90% 算 B 不算 A，跟规则表「>90%」一致）。 */
  function ofOne(v, dir, a, b, c) {
    if (dir === "high") {
      if (v > a) return "A";
      if (v >= b) return "B";
      if (v >= c) return "C";
      return "D";
    }
    if (v < a) return "A";
    if (v <= b) return "B";
    if (v <= c) return "C";
    return "D";
  }

  /* 取某一项的数值。活细胞总数是算出来的，不存库 */
  function val(d, k) {
    d = d || {};
    if (k === "ftotal") {
      var t = num(d.fvol) * num(d.fconc);   /* mL × 个/mL = 个 */
      return t > 0 ? t : NaN;
    }
    var s0 = String(d[k] == null ? "" : d[k]).trim();
    if (!s0) return NaN;
    var v = num(s0);
    return isFinite(v) && v >= 0 ? v : NaN;
  }

  /* 逐项明细：审核页要看到每一项的原始值和各自落在哪一档。
     只给一个字母不够 —— 审核就是核这个过程，
     看不到过程就只能凭信任点「通过」，那道门就没意义了。 */
  function detail(d, od) {
    d = d || {};
    var rows = [];
    ITEMS.forEach(function (r) {
      var v = val(d, r[0]);
      var has = isFinite(v);
      rows.push({
        key: r[0], name: r[1], dir: r[2],
        raw: has ? v : null,
        text: has ? (r[0] === "ftotal" ? fmt0(v) : String(Math.round(v * 100) / 100)) : "",
        grade: has ? ofOne(v, r[2], r[3], r[4], r[5]) : "",
        lines: [r[3], r[4], r[5]]
      });
    });
    return rows;
  }

  /* 算等级。
     返回 { g, why, lack, n, rise, hits, base }
       g    ：A/B/C/D，缺项时为空串
       base ：四项自己算出来的那一档（未受二次评定影响）
       lack ：缺了哪几项
       rise ：被二次评定抬上来的理由
       hits ：二次评定命中的全部条目
     四项缺任何一项都不给结论：半套数据算出来的字母比不写更危险，
     确认单要签字，客户会照着它决定上不上机。 */
  function calc(d, od) {
    d = d || {};
    var worst = "", why = "", lack = [], n = 0;
    ITEMS.forEach(function (r) {
      var v = val(d, r[0]);
      if (!isFinite(v)) { lack.push(r[1]); return; }
      n++;
      var g = ofOne(v, r[2], r[3], r[4], r[5]);
      /* A<B<C<D，字符串比较就是严重程度比较 */
      if (!worst || g > worst) { worst = g; why = r[1] + " " + fmt0(v); }
    });
    if (lack.length) {
      return { g: "", why: "", lack: lack, n: n, rise: "", hits: [], base: "" };
    }
    var base = worst;
    var sec = second(od);
    var rise = "";
    if (sec && worst < sec.g) { worst = sec.g; rise = sec.why; }
    return {
      g: worst, why: why, lack: lack, n: n, rise: rise,
      hits: sec ? sec.hits : [], base: base
    };
  }

  /* 要不要走审核 —— 只看等级：A 免审，B/C/D 和「缺项算不出」都要审。
     不看填表人是不是审核人：那条件跟风险无关，
     而且会造成「A 级被拦、审核人自己填的 D 级反而放行」。 */
  function needsReview(r) {
    return !r || r.g !== "A";
  }

  global.GRADE = {
    items: ITEMS, black: BLACK, risk: RISK, white: WHITE,
    speciesOk: SPECIES_OK, desc: DESC,
    num: num, fmt0: fmt0, hitAny: hitAny,
    second: second, ofOne: ofOne, val: val,
    detail: detail, calc: calc, needsReview: needsReview
  };
})(window);