// NPC 配置：核心街坊只写"种子卡"（性格/困境/目标），不写固定剧本；
// 流动路人由「职业 + 性格 + 今日状态」标签池实时拼装。
//
// 「今日状态」(DayState) 是一次进店的隐藏设定：
//   tags          进门时玩家能看到的微表情/状态标签（线索）
//   pain          隐藏痛点（只给 LLM 看，玩家要靠聊天挖出来）
//   painKeywords  离线规则 NPC 用来判断"是否聊到痛点"的关键词
//   core          核心需求：快捷选项只会卖这些
//   bonus         潜在需求：只有深度沟通挖到痛点才可能连带购买
//   weather       仅在该天气出现（null 表示不限）

export const PERSONALITIES = {
  frank:      { id: "frank",      label: "爽快",     patience: 4, wtp: 1.3,  budgetMul: 1.6, style: "说话直来直去，不爱磨叽，觉得值就买" },
  thrifty:    { id: "thrifty",    label: "精打细算", patience: 4, wtp: 1.05, budgetMul: 1.2, style: "每一分钱都要花在刀刃上，对价格很敏感" },
  chatty:     { id: "chatty",     label: "话痨",     patience: 5, wtp: 1.15, budgetMul: 1.4, style: "爱聊天，喜欢被倾听，聊开心了很大方" },
  impatient:  { id: "impatient",  label: "急性子",   patience: 3, wtp: 1.2,  budgetMul: 1.4, style: "赶时间，讨厌废话，三句话说不到点子上就想走" },
  suspicious: { id: "suspicious", label: "多疑",     patience: 4, wtp: 1.1,  budgetMul: 1.3, style: "怕被坑，推销太用力会反感，需要先建立信任" },
  shy:        { id: "shy",        label: "社恐",     patience: 3, wtp: 1.15, budgetMul: 1.3, style: "不太敢主动开口，老板主动关心会让 Ta 很感动" },
};

export const OCCUPATIONS = ["外卖小哥", "写字楼白领", "大学生", "退休大爷", "宝妈", "程序员", "装修师傅", "健身教练"];

export const WEATHERS = {
  sunny: { id: "sunny", label: "晴", icon: "☀️", weight: 5 },
  rain:  { id: "rain",  label: "雨", icon: "🌧️", weight: 3 },
  hot:   { id: "hot",   label: "高温", icon: "🥵", weight: 2 },
};

export const RANDOM_DAY_STATES = [
  {
    id: "overtime", weight: 3, weather: null,
    tags: ["满头大汗", "黑眼圈很重", "手里攥着一沓文件"],
    pain: "今晚要通宵赶一份标书，困得睁不开眼，文件还散着没封好",
    painKeywords: ["加班", "通宵", "赶", "困", "累", "文件", "标书", "熬夜", "工作"],
    core: [{ itemId: "tape", qty: 1 }],
    bonus: [{ itemId: "redbull", qty: 1 }, { itemId: "coffee", qty: 2 }],
  },
  {
    id: "caught_in_rain", weight: 6, weather: "rain",
    tags: ["头发湿漉漉的", "频频看向窗外", "穿着正装"],
    pain: "出门没带伞，半小时后还有个很重要的面试，怕淋湿了狼狈",
    painKeywords: ["雨", "伞", "面试", "湿", "淋", "正装"],
    core: [{ itemId: "umbrella", qty: 1 }],
    bonus: [{ itemId: "water", qty: 1 }, { itemId: "mask", qty: 1 }],
  },
  {
    id: "kid_fall", weight: 2, weather: null,
    tags: ["牵着哭闹的孩子", "孩子膝盖擦破了皮"],
    pain: "孩子在路口摔了一跤，哭个不停，自己也手忙脚乱",
    painKeywords: ["孩子", "宝宝", "摔", "疼", "哭", "伤", "膝盖"],
    core: [{ itemId: "bandaid", qty: 1 }],
    bonus: [{ itemId: "milk", qty: 1 }, { itemId: "bread", qty: 1 }],
  },
  {
    id: "cold", weight: 2, weather: null,
    tags: ["不停地咳嗽", "鼻子通红"],
    pain: "感冒了还得去上班，怕传染给同事",
    painKeywords: ["感冒", "咳嗽", "生病", "发烧", "传染", "身体", "不舒服"],
    core: [{ itemId: "mask", qty: 2 }],
    bonus: [{ itemId: "water", qty: 2 }, { itemId: "milk", qty: 1 }],
  },
  {
    id: "hungry", weight: 3, weather: null,
    tags: ["肚子咕咕叫", "盯着泡面货架看了好几眼"],
    pain: "忙到下午还没吃午饭，饿得心慌",
    painKeywords: ["饿", "吃饭", "午饭", "没吃", "忙", "吃"],
    core: [{ itemId: "noodles", qty: 1 }],
    bonus: [{ itemId: "water", qty: 1 }, { itemId: "bread", qty: 1 }],
  },
  {
    id: "blackout", weight: 1, weather: null,
    tags: ["拿着没电的手电筒", "一脸烦躁"],
    pain: "小区突然停电，家里手电筒偏偏也没电了",
    painKeywords: ["停电", "手电", "没电", "黑", "电"],
    core: [{ itemId: "battery", qty: 2 }],
    bonus: [{ itemId: "water", qty: 2 }, { itemId: "bread", qty: 1 }],
  },
  {
    id: "exam", weight: 2, weather: null,
    tags: ["抱着一摞书", "嘴里念念有词"],
    pain: "明天就要考试，笔记本写满了，还有好多没背完",
    painKeywords: ["考试", "复习", "背", "学习", "明天", "书"],
    core: [{ itemId: "notebook", qty: 1 }],
    bonus: [{ itemId: "coffee", qty: 1 }, { itemId: "bread", qty: 1 }],
  },
  {
    id: "heatstroke", weight: 5, weather: "hot",
    tags: ["满脸通红", "不停地扇风", "嘴唇发干"],
    pain: "大太阳底下跑了一上午，头晕乎乎的",
    painKeywords: ["热", "晒", "太阳", "中暑", "渴", "头晕"],
    core: [{ itemId: "water", qty: 2 }],
    bonus: [{ itemId: "redbull", qty: 1 }, { itemId: "milk", qty: 1 }],
  },
  {
    id: "moving", weight: 2, weather: null,
    tags: ["身上沾着灰", "胳膊下夹着纸箱"],
    pain: "今天搬家，箱子还没封完，搬家师傅一小时后就到",
    painKeywords: ["搬家", "箱子", "打包", "封", "灰", "搬"],
    core: [{ itemId: "tape", qty: 2 }],
    bonus: [{ itemId: "water", qty: 2 }, { itemId: "mask", qty: 1 }],
  },
  {
    id: "browsing", weight: 2, weather: null,
    tags: ["东张西望", "慢悠悠的"],
    pain: "刚退休没多久，每天不知道干啥，就想找人说说话",
    painKeywords: ["逛", "散步", "退休", "聊", "闲", "无聊"],
    core: [{ itemId: "water", qty: 1 }],
    bonus: [{ itemId: "bread", qty: 1 }, { itemId: "milk", qty: 1 }],
  },
];

// 核心街坊种子卡（Phase 1：3 名）
export const CORE_NPCS = [
  {
    id: "wang_yi",
    name: "王姨",
    role: "房东",
    personalityId: "chatty",
    persona: "精明、嘴硬心软、爱打听街坊八卦",
    situation: "独居，儿子在外地工作很少回家；你这间铺子就是租她的",
    goal: "盼着儿子今年回来过年",
    speechStyle: "老街坊口吻，爱用'哎哟''我跟你讲'，说话带刺但其实关心人",
    startAffinity: 50,
    visitChance: 0.35,
    states: [
      {
        id: "remote", weight: 2, weather: null,
        tags: ["手里攥着电视遥控器", "嘴里嘟囔着"],
        pain: "电视遥控器没电了，晚上想追儿子推荐的电视剧",
        painKeywords: ["遥控器", "电视", "儿子", "电视剧", "没电"],
        core: [{ itemId: "battery", qty: 2 }],
        bonus: [{ itemId: "milk", qty: 1 }],
      },
      {
        id: "lonely", weight: 2, weather: null,
        tags: ["拎着空菜篮", "盯着门口发呆"],
        pain: "儿子在电话里说今年过年可能又不回来了，心里空落落的",
        painKeywords: ["儿子", "过年", "回来", "一个人", "孤单", "想", "家"],
        core: [{ itemId: "bread", qty: 1 }],
        bonus: [{ itemId: "milk", qty: 2 }],
      },
      {
        id: "cut_finger", weight: 1, weather: null,
        tags: ["手指缠着纸巾", "皱着眉头"],
        pain: "切菜划了手，一个人在家不方便包扎",
        painKeywords: ["手", "划", "伤", "疼", "切菜", "包"],
        core: [{ itemId: "bandaid", qty: 1 }],
        bonus: [{ itemId: "water", qty: 1 }],
      },
    ],
  },
  {
    id: "xiao_lin",
    name: "小林",
    role: "二战考研学生",
    personalityId: "thrifty",
    persona: "内向、焦虑、自尊心强，嘴上说没事其实压力很大",
    situation: "第二次考研，租住在附近的城中村，生活费很紧",
    goal: "考上研究生，不让爸妈失望",
    speechStyle: "说话小声、客气，常说'不好意思''没事没事'",
    startAffinity: 45,
    visitChance: 0.5,
    states: [
      {
        id: "all_nighter", weight: 2, weather: null,
        tags: ["黑眼圈很重", "抱着一摞考研真题"],
        pain: "离考研只剩一个月，昨晚刷题到凌晨三点",
        painKeywords: ["考研", "复习", "熬夜", "考试", "刷题", "困", "加油"],
        core: [{ itemId: "coffee", qty: 2 }],
        bonus: [{ itemId: "redbull", qty: 1 }, { itemId: "notebook", qty: 1 }],
      },
      {
        id: "broke", weight: 2, weather: null,
        tags: ["翻着钱包里的零钱", "在泡面货架前犹豫"],
        pain: "这个月生活费快花完了，又不好意思跟家里要",
        painKeywords: ["钱", "生活费", "省", "便宜", "家里", "划算"],
        core: [{ itemId: "noodles", qty: 2 }],
        bonus: [{ itemId: "water", qty: 1 }],
      },
      {
        id: "anxious", weight: 1, weather: null,
        tags: ["眼圈发红", "紧紧握着手机"],
        pain: "模拟考又没过线，开始怀疑自己是不是该放弃",
        painKeywords: ["模拟考", "放弃", "压力", "加油", "分数", "坚持", "别灰心"],
        core: [{ itemId: "notebook", qty: 1 }],
        bonus: [{ itemId: "milk", qty: 1 }, { itemId: "bread", qty: 1 }],
      },
    ],
  },
  {
    id: "lao_zhao",
    name: "老赵",
    role: "出租车司机",
    personalityId: "frank",
    persona: "爽快、话多、讲义气，认准一家店就常来",
    situation: "常年跑夜班，腰不好；女儿上初中，开销越来越大",
    goal: "攒钱给女儿报个好点的补习班",
    speechStyle: "大嗓门，爱叫你'老板'或'兄弟'，三句不离女儿",
    startAffinity: 55,
    visitChance: 0.5,
    states: [
      {
        id: "night_shift", weight: 2, weather: null,
        tags: ["打着哈欠", "一只手揉着腰"],
        pain: "开了一整夜车，腰疼得厉害，可今天还得接着跑",
        painKeywords: ["夜班", "腰", "开车", "累", "休息", "跑车", "困"],
        core: [{ itemId: "redbull", qty: 2 }],
        bonus: [{ itemId: "water", qty: 2 }, { itemId: "noodles", qty: 1 }],
      },
      {
        id: "daughter_exam", weight: 2, weather: null,
        tags: ["手机屏保是女儿的照片", "笑着又有点发愁"],
        pain: "女儿下周期中考试，想给她带点文具，又不知道买啥好",
        painKeywords: ["女儿", "闺女", "孩子", "考试", "文具", "学习", "本子"],
        core: [{ itemId: "water", qty: 1 }],
        bonus: [{ itemId: "notebook", qty: 2 }, { itemId: "bread", qty: 1 }],
      },
      {
        id: "rainy_day", weight: 4, weather: "rain",
        tags: ["肩膀湿了一大片", "车停在门口打着双闪"],
        pain: "下雨天活多，伞落在上一个乘客车上了",
        painKeywords: ["雨", "伞", "乘客", "湿", "活"],
        core: [{ itemId: "umbrella", qty: 1 }],
        bonus: [{ itemId: "redbull", qty: 1 }, { itemId: "water", qty: 1 }],
      },
    ],
  },
];
