import { test, mock } from "node:test";
import assert from "node:assert/strict";

// tts.js 是浏览器模块：先搭一个最小的浏览器环境。合成器一句一句地读，每句 2 秒
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) {
    this.text = text;
  }
};
const synth = {
  queue: [],
  current: null,
  duration: () => 2000, // 每句读多久
  speak(u) {
    this.queue.push(u);
    if (!this.current) this.next();
  },
  next() {
    this.current = this.queue.shift() ?? null;
    const u = this.current;
    if (!u) return;
    u.onstart?.();
    setTimeout(() => {
      this.current = null;
      u.onend?.();
      this.next();
    }, this.duration(u));
  },
  cancel() {
    this.queue = [];
    this.current = null;
  },
  getVoices: () => [],
};
globalThis.window = { speechSynthesis: synth };
const { tts } = await import("../public/js/tts.js");

// 一点一点往前推：回调里新排的计时器也要在这段时间里触发
const advance = (ms) => {
  for (let t = 0; t < ms; t += 50) mock.timers.tick(50);
};

test("长回复排队朗读：最后一句真正读完之前一直算「在说话」（免按键的麦克风不会抢话）", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const lines = ["哎哟，谢谢你啊老板！", "这孩子在路口摔了一跤，", "哭得我都手忙脚乱的。", "那就麻烦你给我拿一片创可贴，", "多少钱？"];
    for (const s of lines) tts.enqueue(s, { uid: 1 });
    advance(9000); // 第 5 句（「多少钱？」）从第 8 秒读到第 10 秒
    assert.equal(synth.current?.text, "多少钱？");
    assert.equal(tts.speaking, true);
    advance(1100);
    assert.equal(tts.speaking, false);
  } finally {
    tts.stop();
    mock.timers.reset();
  }
});

test("合成器不触发 onstart / onend 时，兜底计时也会结束「在说话」", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const realSpeak = synth.speak;
  synth.speak = () => {}; // 什么事件都不触发
  try {
    tts.enqueue("你好", { uid: 1 });
    tts.enqueue("再见", { uid: 1 });
    assert.equal(tts.speaking, true);
    advance(6000); // 每句估 1.8 秒：第二句要排在第一句后面估，不能和第一句同时到点
    assert.equal(tts.speaking, true);
    advance(14000);
    assert.equal(tts.speaking, false);
  } finally {
    synth.speak = realSpeak;
    tts.stop();
    mock.timers.reset();
  }
});

test("声音比估计的慢：每句从开始读时重新计时，排在后面的句子不会被提前当成读完", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  synth.duration = () => 3300; // 每句估 1.8 秒，实际读 3.3 秒
  try {
    for (let i = 0; i < 5; i++) tts.enqueue("好。", { uid: 1 });
    advance(14000); // 第 5 句从第 13.2 秒读到第 16.5 秒
    assert.equal(synth.current?.text, "好。");
    assert.equal(tts.speaking, true);
    advance(2600);
    assert.equal(tts.speaking, false);
  } finally {
    synth.duration = () => 2000;
    tts.stop();
    mock.timers.reset();
  }
});

test("stop() 之后，旧句子的兜底计时不影响新排进来的句子", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const realSpeak = synth.speak;
  synth.speak = () => {};
  try {
    for (let i = 0; i < 3; i++) tts.enqueue("你好", { uid: 1 });
    advance(1000);
    tts.stop();
    assert.equal(tts.speaking, false);
    tts.enqueue("再见", { uid: 1 });
    advance(5000); // 旧句子的兜底陆续到点，新句子（估 1.8 秒 + 4 秒）还没到
    assert.equal(tts.speaking, true);
    advance(1000);
    assert.equal(tts.speaking, false);
  } finally {
    synth.speak = realSpeak;
    tts.stop();
    mock.timers.reset();
  }
});

test("有的句子漏发了 onend：读到下一句时，前面那句就算读完，不会拖住「在说话」", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const realNext = synth.next;
  synth.next = function () {
    // 第一句读完不发 onend，直接读下一句
    this.current = this.queue.shift() ?? null;
    const u = this.current;
    if (!u) return;
    u.onstart?.();
    setTimeout(() => {
      this.current = null;
      if (u.text !== "第一句。") u.onend?.();
      this.next();
    }, 2000);
  };
  try {
    tts.enqueue("第一句。", { uid: 1 });
    tts.enqueue("第二句。", { uid: 1 });
    advance(4100); // 第二句在第 4 秒读完；第一句的兜底（4 秒宽限）这时还没到点
    assert.equal(tts.speaking, false);
  } finally {
    synth.next = realNext;
    tts.stop();
    mock.timers.reset();
  }
});

test("stop() 之后旧句子迟到的 onstart，不会把新排进来的句子当成读完", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const realSpeak = synth.speak;
  const spoken = [];
  synth.speak = (u) => spoken.push(u); // 不自动读，事件由测试手动触发
  try {
    tts.enqueue("旧的一句", { uid: 1 });
    tts.stop();
    tts.enqueue("新的第一句", { uid: 1 });
    tts.enqueue("新的第二句", { uid: 1 });
    spoken[0].onstart(); // 被打断的旧句子，onstart 迟到了
    spoken[2].onend(); // 新的第二句读完（第一句还没读完）
    assert.equal(tts.speaking, true);
  } finally {
    synth.speak = realSpeak;
    tts.stop();
    mock.timers.reset();
  }
});
