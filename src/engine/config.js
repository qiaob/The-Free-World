// 所有可调数值集中在这里，方便做数值平衡。

export const CONFIG = {
  startCash: 800,
  startReputation: 50,      // 口碑 0~100，决定每天客流
  rentAmount: 300,          // 每 rentCycle 天交一次房租
  rentCycle: 7,
  dailyFixedCost: 10,       // 水电杂费
  energyPerDay: null,       // 每天可进行的深度沟通次数；null = 不限。要控制成本 / 防疲劳时改成数字（原来是 3）
  baseCustomers: 5,         // 每日客流 = baseCustomers + floor(口碑 / repPerExtraCustomer)
  repPerExtraCustomer: 15,
  minCustomers: 4,
  maxCustomers: 12,
  priceMinRatio: 0.5,       // 老板定价范围：建议零售价的 50% ~ 200%
  priceMaxRatio: 2.0,
  maxRestockPerAction: 50,
  quickDiscount: 0.9,       // 快捷选项「抹零优惠」的折扣
  landlordId: "wang_yi",
  landlordDiscountAffinity: 80, // 与房东好感 ≥ 80 时，房租打九折
  landlordDiscount: 0.1,
  randomStartAffinity: 50,
  memoryKeep: 6,            // 每个核心 NPC 最多保留多少条情节记忆
  memoryRecall: 3,          // 每次进店召回多少条注入 Prompt
  logKeep: 60,
};

// 防嘴炮护栏：LLM 的任何数值提案都必须落在这些硬边界内
export const GUARDRAILS = {
  // 好感度 → 单件商品相对「建议零售价」的最大溢价
  premiumCapByAffinity: [
    { minAffinity: 80, cap: 0.5 },
    { minAffinity: 60, cap: 0.35 },
    { minAffinity: 0, cap: 0.2 },
  ],
  minPriceRatio: 0.5,               // NPC 出价不得低于建议零售价的 50%
  affinityDeltaPerTurn: [-10, 8],   // 单轮好感变化范围
  affinityGainPerConversation: 15,  // 单次对话累计好感增益上限
  patienceDeltaPerTurn: [-2, 1],    // 单轮 LLM 可调整的耐心范围（引擎每轮另扣 1 点基础耐心）
  basePatienceCostPerTurn: 1,
  maxRoundsPerTalk: 6,              // 单次对话硬上限（说中痛点能让耐心不降，必须有轮数上限兜住成本）
  injectionPatiencePenalty: 2,      // 检测到 Prompt 注入时的额外惩罚
  injectionAffinityPenalty: 5,
  maxQtyOverNeed: 1,                // 需求商品最多比需求量多买 1 件
  impulseItemMinAffinity: 70,       // 买需求之外的商品（冲动消费）需要的好感
  maxImpulseLines: 1,
  replyMaxChars: 120,
  memoryMaxChars: 60,
  maxPlayerInputChars: 200,
  angryLeaveReputation: -2,         // 耐心耗尽摔门走人
  angryLeaveAffinity: -5,
  outOfStockReputation: -1,         // 核心需求缺货
  happyDealAffinityThreshold: 5,    // 一次对话好感累计 ≥ 5 且成交 → 口碑 +1
};
