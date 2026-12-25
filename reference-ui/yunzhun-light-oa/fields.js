/* 云准 · 实验记录轻 OA v4
   按 10·12 会议纪要 + 对方 10·13 更新信息调整：
   1) 客户填写的身份信息，在 OA 里只读展示（由客户网页填）
   2) 实验员填的部分：能勾的全勾，勾不了的才手填
   3) 一二阶段按对方清单重建；建库、测序暂不动
   kind: gen 自动生成 / auto 自动算 / link 跨阶段带出 / cust 客户填写（只读）
         num 数字 / sug 联想 / p 单选 / pm 多选 / p2 两级 / size3 三数字
         date 日期 / time 时间 / photo 照片
   字段格式：[key, 标签, kind, 参数]
 */
window.FIELDS = {
  version: "v17-2026-10-29",
  src: "10·16 评审纪要 + 10·18 字段归属 + 10·26 酶体积/beads批号/送测公司",
  me: "实验员",
  staff: ["林献威", "黄慧鹏", "邹明", "刘志勇", "刘彦婷", "余雨玫", "冼钰妍"],
  /* 人员字段直接点选：名单里的人一下点中，新人走「其他」手打 */
  staffPick: ["林献威", "黄慧鹏", "邹明", "刘志勇", "刘彦婷", "余雨玫", "冼钰妍", "其他"],
  /* 质检审核人：只有名单里的人能让「组织解离」真正结段。
     评级是给客户判断风险的依据，估出来的数（结团率、碎片率）
     要有人兜底看一眼。名单之外的人填完只能提交到「待审核」。 */
  gradeReviewers: ["林献威"],
  /* mock：合同列表，等合同系统接通后换成接口返回 */
  contracts: [
    { no: "HT-20260413", cust: "KH-2026-005" },
    { no: "HT-20260420", cust: "KH-2026-005" },
    { no: "HT-20260506", cust: "KH-2026-007" },
    { no: "HT-20260518", cust: "KH-2026-011" },
    { no: "HT-20260601", cust: "KH-2026-015" }
  ],
  /* 对方给的选项清单 */
  sampleTypes: ["新鲜组织", "冻存组织", "血液", "冻存细胞", "细胞悬液", "其他"],
  /* 样本类型 → 运输方式（客户页、销售端、这里三处同一份口径）。
     收样段不再让人手选运输方式：客户选过样本类型，运输方式就定了，
     运输温度再按运输方式带出 —— 一路推到底，中间没有需要人判断的地方。
     真遇到特殊运输（比如液氮干运），运输方式那一格还能改，温度跟着变。 */
  shipRules: {
    "新鲜组织": "冰袋/碎冰",
    "冻存组织": "干冰",
    "血液":     "冰袋/碎冰",
    "冻存细胞": "干冰",
    "细胞悬液": "冰袋/碎冰"
  },
  shipOpts: ["冰袋/碎冰", "干冰", "液氮", "常温"],
  /* 样本大小：按形态分三套。
     不做「样品类型 → 形态」的对照表 —— 核对下来两边对不上：
     「新鲜组织」既可能是切下来的块，也可能是穿刺取的那几条；
     冲洗液、灌洗液、骨髓这几个在样品类型里根本没有；
     客户还会自己加类型、自己写备注。客户加什么类型都不影响这一格。 */
  sizeClasses: [
    { g: "实体", opts: ["芝麻粒", "绿豆粒", "花生粒", "黄豆粒"] },
    { g: "穿刺", opts: ["一条", "两条", "三条", "四条"] },
    { g: "液体", opts: ["1ml", "2ml", "5ml", "10ml", "20ml"] }
  ],
  speciesList: ["人", "小鼠", "大鼠", "猴", "斑马鱼", "其他"],
  /* 上机试剂盒类型里「常见的」先放出来，其余收进「更多」。
     这 10 项与顺序由对方 2026-10-21 确认。 */
  kitCommon: ["10X 3端 v4（GEMX）", "10X 5端 v3（GEMX）", "10X 5端 v3（GEMX）+TCR+BCR", "10X 5端 v3（GEMX）+TCR", "10X 5端 v3（GEMX）+BCR", "华大3端", "10X ATAC v2", "10X 3端 v3.1", "10X 5端 v2", "10X 5端 v2+TCR+BCR"],
  /* 前十条按对方 10·22 给的顺序固定在前，其余按原顺序跟在后面 */
  kitTypes: ["10X 3端 v4（GEMX）",
    "10X 5端 v3（GEMX）", "10X 5端 v3（GEMX）+TCR+BCR", "10X 5端 v3（GEMX）+TCR", "10X 5端 v3（GEMX）+BCR",
    "华大3端", "10X ATAC v2", "10X 3端 v3.1", "10X 5端 v2", "10X 5端 v2+TCR+BCR",
    "10X 3端 v3.1+表面蛋白", "10X 3端 v4（GEMX）+表面蛋白",
    "10X 5端 v2+TCR", "10X 5端 v2+BCR", "10X 5端 v2+表面蛋白",
    "10X 5端 v2+TCR+BCR+表面蛋白", "10X 5端 v2+TCR+表面蛋白", "10X 5端 v2+BCR+表面蛋白",
    "10X 5端 v2+CRISPR", "10X 5端 v2+TCR+BCR+CRISPR", "10X 5端 v2+TCR+CRISPR", "10X 5端 v2+BCR+CRISPR",
    "10X 5端 v3（GEMX）+TCR+BCR+表面蛋白", "10X 5端 v3（GEMX）+TCR+表面蛋白", "10X 5端 v3（GEMX）+BCR+表面蛋白",
    "10X 5端 v3（GEMX）+CRISPR", "10X 5端 v3（GEMX）+TCR+BCR+CRISPR", "10X 5端 v3（GEMX）+TCR+CRISPR", "10X 5端 v3（GEMX）+BCR+CRISPR",
    "10X Multiome ATAC+RNA", "10X Flex", "华大ATAC"],

  /* 测序编号前缀：由订单上的「上机试剂盒类型」决定（会议纪要给的 17 条规则）。
     一个类型可能产出多个文库，每个文库一个前缀（或后缀）。
     同一样品的文库共用数字号，由服务器分配；不同样品共用同一流水序列。 */
  seqRules: [
    { k: "10X 3端 v3.1", pre: ["H"] },
    { k: "10X 3端 v3.1+表面蛋白", pre: ["H", "PH"] },
    { k: "10X 3端 v4（GEMX）", pre: ["HX"] },
    { k: "10X 3端 v4（GEMX）+表面蛋白", pre: ["HX", "PHX"] },
    { k: "10X 5端 v2", pre: ["CF"] },
    { k: "10X 5端 v2+TCR+BCR", pre: ["CF", "TF", "BF"] },
    { k: "10X 5端 v2+TCR", pre: ["CF", "TF"] },
    { k: "10X 5端 v2+BCR", pre: ["CF", "BF"] },
    { k: "10X 5端 v2+表面蛋白", pre: ["CF", "PF"] },
    { k: "10X 5端 v2+TCR+BCR+表面蛋白", pre: ["CF", "TF", "BF", "PF"] },
    { k: "10X 5端 v2+TCR+表面蛋白", pre: ["CF", "TF", "PF"] },
    { k: "10X 5端 v2+BCR+表面蛋白", pre: ["CF", "BF", "PF"] },
    { k: "10X 5端 v2+CRISPR", pre: ["CF", "RF"] },
    { k: "10X 5端 v2+TCR+BCR+CRISPR", pre: ["CF", "TF", "BF", "RF"] },
    { k: "10X 5端 v2+TCR+CRISPR", pre: ["CF", "TF", "RF"] },
    { k: "10X 5端 v2+BCR+CRISPR", pre: ["CF", "BF", "RF"] },
    { k: "10X 5端 v3（GEMX）", pre: ["CFX"] },
    { k: "10X 5端 v3（GEMX）+TCR+BCR", pre: ["CFX", "TFX", "BFX"] },
    { k: "10X 5端 v3（GEMX）+TCR", pre: ["CFX", "TFX"] },
    { k: "10X 5端 v3（GEMX）+BCR", pre: ["CFX", "BFX"] },
    { k: "10X 5端 v3（GEMX）+TCR+BCR+表面蛋白", pre: ["CFX", "TFX", "BFX", "PFX"] },
    { k: "10X 5端 v3（GEMX）+TCR+表面蛋白", pre: ["CFX", "TFX", "PFX"] },
    { k: "10X 5端 v3（GEMX）+BCR+表面蛋白", pre: ["CFX", "BFX", "PFX"] },
    { k: "10X 5端 v3（GEMX）+CRISPR", pre: ["CFX", "RFX"] },
    { k: "10X 5端 v3（GEMX）+TCR+BCR+CRISPR", pre: ["CFX", "TFX", "BFX", "RFX"] },
    { k: "10X 5端 v3（GEMX）+TCR+CRISPR", pre: ["CFX", "TFX", "RFX"] },
    { k: "10X 5端 v3（GEMX）+BCR+CRISPR", pre: ["CFX", "BFX", "RFX"] },
    { k: "10X ATAC v2", pre: ["AT"] },
    { k: "10X Multiome ATAC+RNA", pre: ["MA", "MA"], suf: ["A", "G"] },
    { k: "10X Flex", pre: ["Fix"] },
    { k: "华大3端", pre: ["CMGI", "OMGI"] },
    { k: "华大ATAC", pre: ["HAT"] }
  ],
  anomalies: ["样本结冰", "干冰/液氮耗完", "样本发臭", "样本管破损", "样本或管壁名称对不上", "其他"],
  /* 10·16 评审纪要新增的选项清单。带「待确认」的是我按上下文推的，等对方清单 */
  /* 10·20 对方给：破乳方式按品牌分，只有两个选项 */
  demulOpts: ["10X", "MGI"],
  /* 破乳方式按品牌带出：上机试剂盒是 10X 系就走 10X，华大系走 MGI */
  demulDefault: { "10X": "10X", "华大": "MGI" },
  /* 扩增 / 文库产物体积：固定档位 */
  ampVols: ["30ul", "35ul", "40ul", "63ul", "其他"],
  libVols: ["30ul", "35ul", "40ul", "63ul", "其他"],
  /* 10·20 对方给：index 种类八项，与 index 序列表的键一一对应。
     11·03 对方要求把「国产修改版」在界面上改叫「A」；
     序列表的键还是原名，免得动那张大表，所以用下面这张对照表兜住。 */
  indexKinds: ["A", "10X_N", "10X_TT", "10X_NT", "10X_TN", "10X_TS", "10X_NN", "华大barcode"],
  /* 界面显示名 → 序列表里的键。没列到的按同名直接用。 */
  indexKindKeys: { "A": "国产修改版" },
  /* index 编号规则表 —— 对方还没给。给了以后把编号填进来，
     「index 编号」输入时就会自动联想匹配（会议：输入后自动匹配）。
     现在是空表，等于只留了入口，不影响手打和语音输入。 */
  indexNums: [],
  /* 10·20 对方给：平台三家，读长三档 */
  platforms: ["illumina", "华大", "真迈"],
  readLens: ["PE150", "PE100", "PE50"],
   /* 25 版新增：酶体积档位、送测公司清单 */
   enzymeVols: ["1ml", "2ml", "3ml", "4ml", "5ml", "其他"],
   seqCompanies: ["诺禾", "安诺", "海普", "星源未来", "华大基因", "解达", "其他"],
  /* 下单数据量：按 G 与按 M 两套固定档位 */
  dataGs: ["10", "15", "20", "30", "50", "80", "100", "120", "150", "其他"],
  dataMs: ["50", "60", "450", "540", "500", "600", "其他"],
  /* 解离方案默认带出（按订单的上机试剂盒类型）；默认映射待对方确认 */
  kitDefault: {
    "10X 3端 v3.1": "胶原酶自配体系B", "10X 3端 v3.1+表面蛋白": "胶原酶自配体系B",
    "10X 3端 v4（GEMX）": "胶原酶自配体系B", "10X 3端 v4（GEMX）+表面蛋白": "胶原酶自配体系B",
    "10X 5端 v2": "胶原酶自配体系B", "10X 5端 v2+TCR+BCR": "胶原酶自配体系B",
    "10X 5端 v3（GEMX）": "胶原酶自配体系B",
    "10X ATAC v2": "细胞核提取（柱提法）", "10X Multiome ATAC+RNA": "细胞核提取（柱提法）",
    "10X Flex": "细胞核提取（柱提法）",
    "华大3端": "胶原酶自配体系B", "华大ATAC": "细胞核提取（柱提法）"
  },
  /* 解离方案与对应酶种类，逐字取自客户 10-10 更新信息第 4 条。
     注：原文「胶原酶自配体系D」出现两次（一次配 ACC、一次配透明质酸酶），
     两个同名选项没法区分，这里把第二个改叫 E，等对方确认。 */
  dissocKits: [
    { n: "胶原酶自配体系A", enz: "胶原酶Ⅰ/Ⅱ/Ⅳ，DNase Ⅰ，Dispase Ⅱ" },
    { n: "胶原酶自配体系B", enz: "胶原酶Ⅰ/Ⅱ/Ⅳ，DNase Ⅰ，Dispase Ⅱ，胰酶" },
    { n: "胶原酶自配体系C", enz: "胶原酶Ⅰ/Ⅱ/Ⅳ，DNase Ⅰ，Dispase Ⅱ，木瓜蛋白酶" },
    { n: "胶原酶自配体系D", enz: "胶原酶Ⅰ/Ⅱ/Ⅳ，DNase Ⅰ，Dispase Ⅱ，ACC" },
    { n: "胶原酶自配体系E", enz: "胶原酶Ⅰ/Ⅱ/Ⅳ，DNase Ⅰ，Dispase Ⅱ，透明质酸酶" },
    /* 这两种客户原文只给了方案名，没给酶种类，留空不编 */
    { n: "细胞核提取（柱提法）", enz: "" },
    { n: "细胞核提取（密度梯度离心法）", enz: "" }
  ],
  /* 11·03：芯片型号去掉「国产」前缀，只叫 Chip */
  chips: ["Chip G", "Chip K", "Chip H", "Chip J", "Chip Q", "5端v3 Chip", "3端v4 Chip", "Chip", "华大Chip"],
  beads: ["10X 3端 v3.1", "10X 3端 v4（GEMX）", "10X 5端 v2", "10X 5端 v3（GEMX）",
    "10X ATAC v2", "10X Multiome ATAC+RNA", "10X Flex", "华大3端", "华大ATAC"],
  loadAbn: ["堵孔", "油包水异常"],
  fridges: ["4℃冰箱", "-20℃冰箱", "-80℃冰箱", "液氮罐"],
  flayers: ["第一层", "第二层", "第三层", "第四层", "第五层"],
  /* 下单表单：新建订单时填这些，一个订单填一次。样本名称在表单里按行填。 */
  orderForm: [
    { n: "客户与送样", f: [
      ["custname", "客户姓名", "sug", { rq: true, lv: "o" }],
      ["custorg", "客户单位", "sug", { rq: true, lv: "o" }],
      /* 25 版新增：销售姓名，客户下单时自己手填 */
      ["salesname", "销售姓名", "sug", { rq: false, ex: "销售姓名", lv: "o" }],
      ["senddate", "送样日期", "date", { q: 1, lv: "o" }],
      ["remark", "备注", "sug", { rq: false, lv: "o" }]
    ] },
    { n: "样本信息", f: [
      ["stype", "样本类型", "p", { o: "sampleTypes", lv: "o" }],
      ["species", "物种", "p", { o: "speciesList", lv: "o" }],
      ["site", "样本来源 / 部位", "sug", { rq: false, lv: "o" }],
      ["collect", "样本采集日期", "date", { q: 1, rq: false, lv: "o" }],
      /* 10·22：改成下拉，和解离方案一个样式 */
      /* 只走下拉：点框或点箭头都是那一份固定顺序的清单，不混历史记录 */
      ["kittype", "上机试剂盒类型", "autoedit", { o: "kitTypes", pickOnly: true, noHist: true, ex: "点这里选", lv: "o", w: "full" }],
      /* 先选测不测序，选了「测序」才出目标测序量。
         目标测序量本身不再挂「不测序」按钮，避免同一件事两个入口。 */
      ["seqmode", "是否测序", "p", { o: ["测序", "不测序"], lv: "o", rq: false }],
      ["seqamount", "目标测序量", "sug", { u: "G", ex: "100", when: ["seqmode", "测序"], rq: false, lv: "o" }]
    ] }
  ],
  stages: [
    { k: "order", n: "订单信息", s: "订单",
      pg: [
         { n: "客户与送样", f: [
           ["custname", "客户姓名", "cust", { lv: "o" }],
           ["custorg", "客户单位", "cust", { lv: "o" }],
           ["agent", "送样人", "cust", { lv: "o" }],
           ["phone", "送样电话", "cust", { lv: "o" }],
           /* 上门没有送样日期，排期从预约日算，地址实验员要照着去 */
           ["visit", "送样方式", "cust", { lv: "o" }],
           ["visitDate", "上门日期", "cust", { lv: "o", when: ["visit", "true"] }],
           ["addr", "上门地址", "cust", { lv: "o", when: ["visit", "true"] }],
           /* 上门是实验员到现场取，没有「客户送样」也没有「采集」；
              这两格必须在客户送样时才出现，不能上门单上也摆两个空位。 */
           ["senddate", "送样日期", "cust", { lv: "o", when: ["visit", "false"] }],
           ["collect", "样本采集日期", "cust", { lv: "o", when: ["visit", "false"] }],
           ["salesname", "销售姓名", "cust", { lv: "o" }]
         ] },
         { n: "样本与检测", f: [
           ["stype", "样本类型", "cust", { o: "sampleTypes", lv: "o" }],
           ["species", "物种", "cust", { o: "speciesList", lv: "o" }],
           ["site", "样本来源/部位", "cust", { lv: "o" }],
           /* 运输方式：客户在送样单上按样本类型带出来的那一格（新鲜组织=冰袋/碎冰、
              冻存组织=干冰…）。这里只读回显，收样那一步按它算温度；
              真要改路数，在收样段改，别在两处各存一份。 */
           ["ship", "运输方式", "cust", { lv: "o" }],
           /* 这一页是「客户填了什么」的只读回显；要改走客户编辑弹窗里的下拉 */
           ["kittype", "上机试剂盒类型", "cust", { o: "kitTypes", lv: "o" }],
           /* 实验室：内勤排的那家，实验员按这个决定样本送哪 */
           ["lab", "实验室", "cust", { lv: "o" }],
           /* 测序量按文库分份：主库 100G + TCR 50G，一份一行。
              以前只有整单一个数，报的量和买的库对不上。 */
           ["parts", "目标测序量", "cust", { lv: "o" }],
           /* 分选在客户建单时就定了，实验台只读；它决定要不要加收分选费 */
           ["sort", "分选方法", "cust", { lv: "o" }],
           ["sortoth", "分选备注", "cust", { lv: "o" }],
           ["remark", "备注", "cust", { lv: "o" }]
         ] }
      ] },
    { k: "recv", n: "收样入库", s: "收样",
      pg: [
        { n: "运输与交接", f: [
          ["ship", "运输方式", "p", { o: ["冰袋/碎冰", "干冰", "液氮", "常温"], lv: "o"}],
          ["temp", "运输温度", "auto", { c: "按运输方式带出" }],
          ["arrive", "送达日期", "date", { q: 1, lv: "o"}],
          ["arrtime", "送达时间", "time", { q: 1, lv: "o"}],
          ["indate", "入库日期", "same", { from: "arrive", fmt: "date", q: 1, lv: "o"}],
          ["indtime", "入库时间", "same", { from: "arrtime", fmt: "time", q: 1, lv: "o"}]
        ] },
        { n: "操作信息", f: [
          ["op", "操作人", "p", { o: "staffPick", lv: "o"}],
          ["chk", "复核人", "p", { o: "staffPick", rq: false, rec: true, lv: "o"}],
          ["opdate", "操作日期", "same", { from: "arrive", fmt: "date", q: 1, lv: "o"}],
          ["optime", "操作时间", "same", { from: "arrtime", fmt: "time", q: 1, lv: "o"}]
        ] },
        { n: "样本收样结果", f: [
          ["ok", "接收状态", "p", { o: ["合格", "不合格"], lv: "o"}],
          ["warn", "异常情况", "pm", { o: "anomalies", when: ["ok", "不合格"], rq: false, rec: true, lv: "o"}],
          /* 存储位置不必填：样本到了不一定立刻入冰箱，也可能当天就上机。
             填了就有记录（找得到、库存对得上），没填不挡提交。
             原来是必填，还要求冰箱、层、位号三格全填满才能算完成，
             实际没人记得住自己在第几层，天天卡在「确认」这一步。 */
          ["store", "存储位置", "p2", { o: "fridges", o2: "flayers", o3ex: "A1", rq: false }],
           /* 11·03：入库留一张收样图，作为样品到手的凭证 */
           ["recvimg", "收样图", "photo", { ex: "RECV-001", rq: false, rec: true }]
        ] }
      ] },
     { k: "dissoc", n: "组织解离", s: "解离",
       /* 11·14：原来是「组织解离与上机」一段。真实流程里解离完要出报告给客户，
          客户确认上不上机、怎么上，才进上机。中间隔着一次对外确认，
          两件事合在一段里会被当成连续动作，两次作业的人也会混成一个。 */
       pg: [
         { n: "操作信息", f: [
           ["op", "操作人", "p", { o: "staffPick", lv: "o"}],
           ["chk", "复核人", "p", { o: "staffPick", rq: false, rec: true, lv: "o"}],
           ["opdate", "操作日期", "date", { q: 1, lv: "o"}]
         ] },
         { n: "解离条件", f: [
           ["kit", "解离方案", "autoedit", { from: "kittype", map: "kitDefault", c: "按产品带出，可改", lv: "o", w: "full" }],
           ["enz", "酶种类", "auto", { from: "kit", c: "随方案带出", w: "full" }],
            /* 25 版新增：酶体积，档位可选，其他手填 */
            ["enzvol", "酶体积", "p", { o: "enzymeVols", rq: false, lv: "o"}],
           ["lot", "试剂盒批号", "sug", { ex: "Lot-2026-09-A", rq: false, rec: true, lv: "o"}],
           ["dtemp", "解离温度", "p", { o: ["37℃", "32℃", "其他"], lv: "o"}],
           ["dtime", "解离时间", "p", { o: ["15 分钟", "20 分钟", "25 分钟", "30 分钟", "其他"], lv: "o"}],
           ["rpm", "震荡条件", "p", { o: ["固定振荡", "静置"], lv: "o"}]
         ] },
         { n: "裂红与过滤", f: [
           ["lys", "裂红液", "p", { o: ["裂红液 5 分钟", "磁珠法裂红", "不裂红"], rq: false, rec: true, lv: "o"}],
           ["lysn", "裂红次数", "p", { o: ["1 次", "2 次", "3 次"], when: ["lys", ["裂红液 5 分钟", "磁珠法裂红"]], rq: false, rec: true, lv: "o"}],
           ["mesh", "过滤网目数", "pm", { o: ["20", "30", "40", "70", "100"], u: "μm", lv: "o"}],
           ["viastain", "死活染色方法", "p", { o: ["AO/PI", "台盼蓝", "DAPI"], rq: false, rec: true, lv: "o"}]
         ] },
         { n: "分选", f: [
           /* 分选方法：客户建单时选过就直接带过来（关系到要不要加收分选费），
              客户选「无」时整组收起，不占版面 —— 大多数单本来就不分选。
              收起状态下实验员仍可点开自己选：分选不是必填，
              有些人到样品这步才决定要筛一下。 */
           ["sort", "分选方法", "p", { o: ["无", "磁珠分选", "流式分选", "去死", "去碎片", "其他"], rq: false, lv: "o" }],
           ["sortoth", "分选说明", "sug", { ex: "CD45+、去死这类要求", rq: false, lv: "o" }],
           /* 分选常是另一个人做的，操作人单独记 */
           ["sortop", "分选操作人", "p", { o: "staffPick", rq: false, rec: true, lv: "o" }],
           /* 备注按样品各存各的：同一个订单里每管的情况不一样 */
           ["dnote", "备注", "sug", { ex: "本管特殊处理、异常情况", rq: false, rec: true, w: "full" }]
         ] },
         { n: "样本质检", f: [
           /* 样本大小：实体 / 穿刺 / 液体三套一起摆，点一下就定。
              以前是「组织重量 mg」+「组织大小 长×宽×高」两格，
              实验室没人拿尺子去量，填出来也是估的，还占两行。 */
           ["sizecls", "样本大小", "sizecls", { lv: "s", rq: false, rec: true }],
           /* 老字段退役：有值才显示、只读，新单不再出现。
              不删定义是因为老单里这些数是真填过的，删了历史就断了。 */
           ["wt", "组织重量", "p", { o: ["50", "100", "150", "200", "250", "300"], u: "mg", rq: false, rec: true, retired: true }],
           ["size", "组织大小", "size3", { ex: "0.5", u: "cm", rq: false, rec: true, retired: true }],
           ["fvol", "终体积", "sug", { u: "mL", ex: "0.2" }],
           ["fconc", "活细胞浓度", "sug", { u: "个/mL", ex: "8.18×10⁵" }],
           ["ftotal", "活细胞总数", "auto", { c: "终体积 × 活细胞浓度", u: "个", lv: "s"}],
           ["fviab", "活率", "sug", { u: "%", ex: "91.4" }],
           ["fclump", "结团率", "num", { u: "%", ex: "3", rq: false, rec: true }],
           ["fdebris", "碎片率", "num", { u: "%", ex: "5", rq: false, rec: true }],
           /* 评估等级不再手选：按《单细胞悬液质控等级评判标准》从
              活细胞总数、活力、结团率、杂质比四项算出来，取最差那一档。
              谁拖后腿就在旁边写出来，省得人对着一个字母猜。 */
           ["grade", "评估等级", "grade", { rq: false,
             dep: ["fviab", "fclump", "fdebris", "fvol", "fconc"] }],
           ["countimg", "细胞计数图", "photo", { ex: "IMG-001", rq: false, rec: true }],
            /* 11·03：计数图下面再留一张显微镜下图 */
            ["microimg", "显微镜下图", "photo", { ex: "MIC-001", rq: false, rec: true }]
         ] }
       ] },
     { k: "load", n: "上机", s: "上机",
       /* 解离报告发出去、客户确认之后才进这一段。
         原来和解离挤在一段，最大的问题是两个操作人分不清：
         「整批共用」里并排两个人，谁也说不清哪个是解离的、哪个是上机的。 */
       pg: [
         { n: "上机安排", f: [
           /* 先问「这个样本上不上机」，再问上机怎么做 */
           ["onmachine", "是否上机", "p", { o: ["是", "否"], lv: "s", rq: true }],
           ["execn", "上机次数", "execn", { when: ["onmachine", "是"], rq: false, lv: "s" }],
           ["ldate", "上机日期", "date", { q: 1, lv: "o", when: ["onmachine", "是"]}],
           ["chip", "芯片型号", "p", { o: "chips", lv: "o", w: "full", when: ["onmachine", "是"]}],
           ["chiplot", "芯片批号", "sug", { ex: "Chip-2026-10-001", lv: "o", when: ["onmachine", "是"]}],
           ["beads", "上机 beads 类型", "autoedit", { o: "beads", from: "kittype", snap: true, c: "按上机试剂盒类型带出，可改", lv: "o", w: "full", when: ["onmachine", "是"]}],
            /* 25 版新增：beads 批号，必填 */
            ["beadlot", "beads 批号", "sug", { ex: "Beads-2026-10-001", lv: "o", w: "full", when: ["onmachine", "是"]}],
           ["kittype2", "上机试剂盒类型", "link", { from: "order.kittype", when: ["onmachine", "是"] }],
           /* 10·21 会上新增：实验场地、上机方案 */
           ["venue", "实验场地", "p", { o: ["非上门", "上门"], lv: "o", when: ["onmachine", "是"]}],
           ["plan", "上机方案", "p", { o: ["1", "2", "3", "4", "5", "其他"], lv: "o", when: ["onmachine", "是"]}]
         ] },
         { n: "操作信息", f: [
           /* 上机的操作人是另一拨人，单独一组，不再和解离的并排放 */
           ["lop", "上机操作人", "p", { o: "staffPick", lv: "o", when: ["onmachine", "是"] }],
           ["lochk", "上机复核人", "p", { o: "staffPick", rq: false, rec: true, lv: "o", when: ["onmachine", "是"] }],
           ["lopdate", "上机操作日期", "date", { q: 1, lv: "o", when: ["onmachine", "是"] }]
         ] },
         { n: "上机结果", f: [
           /* 上机细胞数固定 2 万，不再让人填。
              真按 2.5、3 万去做，后面算试剂和细胞够不够全都没准了。
              kind 用 auto 而不是 num：auto 不写入数据、不参与必填校验，
              历史单里已经填过的值原样留着，不会被覆盖成 2。 */
           ["cellnum", "上机细胞数", "auto", { u: "万", c: "固定 2 万，不用填" }],
           ["cellvol", "上机体积", "num", { u: "μL", ex: "32" }],
           ["nfvol", "NF 水体积", "num", { u: "μL", ex: "3" }],
           ["seqno", "测序编号", "gen", { lv: "s" }],
           ["gem", "油包水生成照片", "photo", { ex: "GEM-001", rq: false, rec: true }],
           /* 乳化次数：这一管实际做了几次上机处理。
               正常一次成功记 1；上机失败后细胞还够、再上一次就记 2。
               它和「上机结果」是两个量 —— 做三次最后才合格，计费仍算一份，
               但试剂实实在在耗了三份，所以要分开留痕。 */
           ["emul", "乳化次数", "num", { u: "次", ex: "1", hint: "做了几次上机处理。失败重做会大于 1，只影响试剂损耗，不影响对客户计的份数。" }],
           ["qc2", "上机结果", "p", { o: ["合格", "不合格"] }],
           ["abn", "上机异常", "pm", { o: "loadAbn", when: ["qc2", "不合格"], rq: false, rec: true }]
         ] }
       ] },
    { k: "lib", n: "回收扩增与建库", s: "建库",
      /* 这一段完全照共享表格的列来。表格是唯一输入源，这里只读展示。 */
      pg: [
        { n: "回收扩增", f: [
          ["ampdate", "回收扩增日期", "date", { rq: false, lv: "s"}],
          ["ampop", "回收扩增操作人", "p", { o: "staffPick", rq: false, lv: "s"}],
          ["ampChk", "扩增复核人", "p", { o: "staffPick", rq: false, lv: "s"}],
          /* 破乳方式从来不是实验员判断的事：试剂盒是 10X 系就走 10X、华大系走 MGI，
             映射表 demulDefault 早就在这儿了。以前字段还挂着「手选」，等于
             规则写好了却没人用 —— 现在按试剂盒带出，不用点。
             真要特殊处理，带出来的值仍然可以改。 */
          ["demul", "破乳方式", "autoedit", { o: "demulOpts", map: "demulDefault", c: "按上机试剂盒类型带出", rq: false, lv: "s"}],
          /* 纯化方式只有一个取值（SPRI），没有可选项还让人点一下就是纯多余。
             固定值直接写死并展示，不再出控件。 */
          ["cdnap", "cDNA纯化方式", "fix", { v: "SPRI", rq: false, lv: "s"}],
          ["purlot", "纯化试剂批号", "sug", { rq: false, lv: "s"}],
          ["ampcyc", "循环数（扩增）", "num", { u: "循环", rq: false, lv: "s"}],
          ["cdna", "cDNA浓度", "num", { u: "ng/μL", rq: false, lv: "s"}],
          ["cdnv", "扩增产物体积", "p", { o: "ampVols", rq: false, lv: "s"}],
          ["cdnat", "cDNA总量", "auto", { c: "浓度 × 体积", u: "ng", lv: "s"}]
        ] },
        { n: "建库", f: [
          ["libdate", "建库日期", "date", { rq: false, lv: "s"}],
          ["libop", "建库操作人", "p", { o: "staffPick", rq: false, lv: "s"}],
          ["libChk", "建库复核人", "p", { o: "staffPick", rq: false, lv: "s"}],
          ["libp", "文库纯化方式", "fix", { v: "SPRI", rq: false, lv: "s"}],
          ["libc", "文库浓度", "num", { u: "ng/μL", rq: false, lv: "s"}],
          ["libv", "文库产物体积", "p", { o: "libVols", rq: false, lv: "s"}],
          ["libtotal", "文库总量", "auto", { c: "浓度 × 体积", u: "ng", lv: "s"}],
          ["idxkind", "index种类", "p", { o: "indexKinds", rq: false, lv: "s"}],
          ["idx", "index编号", "sug", { dyn: "idxkind", rq: false, lv: "s"}],
          ["idxp", "Index板批号", "sug", { rq: false, lv: "s"}],
          ["libcyc", "循环数（建库）", "num", { u: "循环", rq: false, lv: "s"}],
          ["redo", "建库失败重做原因", "sug", { rq: false, lv: "s"}]
        ] }
      ] },
    { k: "seq", n: "测序", s: "测序",
      pg: [
        { n: "测序", f: [
          ["seqdate", "测序日期", "date", { rq: false, lv: "s"}],
          ["seqop", "测序操作人", "p", { o: "staffPick", rq: false, lv: "s"}],
          ["seqChk", "测序复核人", "p", { o: "staffPick", rq: false, lv: "s"}],
          ["seqco", "送测公司", "p", { o: "seqCompanies", rq: false, lv: "s"}],
          ["plat", "测序平台", "p", { o: "platforms", rq: false, lv: "s"}],
          ["readlen", "测序读长", "p", { o: "readLens", rq: false, lv: "s"}],
          ["seqlot", "测序批号", "sug", { rq: false, lv: "s"}],
          ["orderG", "下单数据量（G）", "p", { o: "dataGs", rq: false, lv: "s"}],
          ["orderM", "下单数据量（M）", "p", { o: "dataMs", rq: false, lv: "s"}],
          ["offdate", "数据下机日期", "date", { rq: false, lv: "s"}],
          ["offabn", "下机异常", "sug", { rq: false, lv: "s"}],
          ["outG", "产出数据量（G）", "num", { u: "G", rq: false, lv: "s"}],
          ["outM", "产出数据量（M）", "num", { u: "M", rq: false, lv: "s"}]
        ] }
      ] },
    { k: "add", n: "加测", s: "加测",
      pg: [
        { n: "逐管填", f: [
          /* 加测：测序之后的追加测序。这三段都在送测表里填，实验台只读展示。 */
          ["addG", "加测数据量(G)", "num", { u: "G", ex: "30", rq: false, rec: true, lv: "s"}],
          ["addM", "加测数据量(M)", "num", { u: "M", ex: "300", rq: false, rec: true, lv: "s"}],
          ["addOffdate", "数据下机日期", "date", { rq: false, lv: "s"}],
          ["addOffabn", "下机异常", "sug", { ex: "R2 簇偏低", rq: false, rec: true, lv: "s"}],
          ["addOutG", "产出数据(G)", "num", { u: "G", ex: "35.6", rq: false, rec: true, lv: "s"}],
          ["addOutM", "产出数据(M)", "num", { u: "M", ex: "356", rq: false, rec: true, lv: "s"}]
        ] }
      ] }
  ]
};

