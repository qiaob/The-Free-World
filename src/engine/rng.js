// 可序列化的确定性随机数（mulberry32）。随机状态存在游戏 state.rng 里，
// 读档后能继续得到同样的随机序列，便于复现 bug 和做数值回归测试。

export function seedFrom(input) {
  const str = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rand(state) {
  let t = (state.rng = (state.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randInt(state, min, max) {
  return min + Math.floor(rand(state) * (max - min + 1));
}

export function pick(state, arr) {
  return arr[Math.floor(rand(state) * arr.length)];
}

export function weightedPick(state, arr, weightOf = (x) => x.weight ?? 1) {
  const total = arr.reduce((s, x) => s + weightOf(x), 0);
  let r = rand(state) * total;
  for (const x of arr) {
    r -= weightOf(x);
    if (r < 0) return x;
  }
  return arr[arr.length - 1];
}

export function shuffle(state, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
