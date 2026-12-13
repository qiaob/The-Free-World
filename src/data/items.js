// 商品表：所有价格均为整数元，避免浮点误差。
// basePrice = 建议零售价（护栏溢价上限以它为基准，而不是老板自己定的标价）
// shelfLife = 保质期天数（null 表示不会过期）
export const ITEMS = {
  water:    { id: "water",    name: "矿泉水",   cost: 1,  basePrice: 2,  shelfLife: null, aliases: ["水", "矿泉水", "喝的"] },
  redbull:  { id: "redbull",  name: "红牛",     cost: 4,  basePrice: 7,  shelfLife: null, aliases: ["红牛", "功能饮料", "提神"] },
  coffee:   { id: "coffee",   name: "速溶咖啡", cost: 2,  basePrice: 5,  shelfLife: null, aliases: ["咖啡", "速溶"] },
  noodles:  { id: "noodles",  name: "泡面",     cost: 3,  basePrice: 6,  shelfLife: null, aliases: ["泡面", "方便面", "面"] },
  bread:    { id: "bread",    name: "面包",     cost: 3,  basePrice: 7,  shelfLife: 3,    aliases: ["面包", "早饭", "早餐"] },
  milk:     { id: "milk",     name: "牛奶",     cost: 3,  basePrice: 6,  shelfLife: 4,    aliases: ["牛奶", "奶"] },
  mask:     { id: "mask",     name: "口罩",     cost: 1,  basePrice: 3,  shelfLife: null, aliases: ["口罩"] },
  tape:     { id: "tape",     name: "胶带",     cost: 2,  basePrice: 6,  shelfLife: null, aliases: ["胶带", "胶布", "封箱"] },
  umbrella: { id: "umbrella", name: "雨伞",     cost: 12, basePrice: 30, shelfLife: null, aliases: ["伞", "雨伞"] },
  battery:  { id: "battery",  name: "电池",     cost: 4,  basePrice: 10, shelfLife: null, aliases: ["电池"] },
  bandaid:  { id: "bandaid",  name: "创可贴",   cost: 1,  basePrice: 5,  shelfLife: null, aliases: ["创可贴", "邦迪", "伤口"] },
  notebook: { id: "notebook", name: "笔记本",   cost: 3,  basePrice: 8,  shelfLife: null, aliases: ["笔记本", "本子", "草稿纸"] },
};

export const ITEM_IDS = Object.keys(ITEMS);

// 开局赠送的初始库存
export const STARTING_STOCK = {
  water: 10, redbull: 4, coffee: 4, noodles: 6, bread: 3, milk: 3,
  mask: 6, tape: 2, umbrella: 1, battery: 2, bandaid: 3, notebook: 2,
};
