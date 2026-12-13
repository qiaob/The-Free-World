// 程序化低多边形角色：不依赖任何外部模型文件。
// 一个角色 = 头（五官可切换表情）+ 躯干 + 手臂 + 腿 + 发型/帽子/配饰。

import * as THREE from "three";
import { toonMaterial } from "./materials.js";

const SKINS = ["#f6d2b4", "#eec19b", "#e0ac83", "#c98e63", "#f3cfae"];
const HAIRS = ["#2b2220", "#3b2a20", "#5a3a22", "#7a4b2a", "#1f1f24", "#8a6a4a"];
const BRIGHT = ["#e76f51", "#2a9d8f", "#e9c46a", "#457b9d", "#8e6fb5", "#f4a261", "#6a994e", "#d1495b"];

// 核心街坊与老板的形象
const PRESETS = {
  shopkeeper: { skin: "#f3cfae", hair: { style: "short", color: "#3b2a20" }, top: "#f7f3ea", bottom: "#4a4a52", apron: "#3f8f5f", scale: 1.0 },
  wang_yi: { skin: "#f2c9a5", hair: { style: "bun", color: "#c9c9cf" }, top: "#d9738f", bottom: "#6b5b73", cardigan: "#f0d6dc", scale: 0.93, glasses: true },
  xiao_lin: { skin: "#f6d2b4", hair: { style: "messy", color: "#1f1f24" }, top: "#3d4f7a", bottom: "#4a6a9a", glasses: true, backpack: "#c0392b", hood: true, scale: 0.98 },
  lao_zhao: { skin: "#d9a074", hair: { style: "short", color: "#2b2220" }, top: "#4f7cac", bottom: "#3a3a3a", hat: { style: "cap", color: "#24324d" }, mustache: true, scale: 1.06, wide: 1.12 },
};

// 路人：按职业给出主题，再用 uid 做随机变化
const OCCUPATION_STYLE = {
  外卖小哥: { hat: { style: "helmet", color: "#f5c518" }, top: "#f5c518", bottom: "#2f3640" },
  写字楼白领: { top: "#f4f4f4", tie: "#c0392b", bottom: "#2c3e50" },
  大学生: { backpack: "random", top: "random", bottom: "#4a6a9a" },
  退休大爷: { hair: { style: "sparse", color: "#d5d5d5" }, top: "#8d6e63", bottom: "#5d5d5d", scale: 0.94 },
  宝妈: { hair: { style: "ponytail" }, top: "#f6b5a0", bottom: "#7d8ca3" },
  程序员: { glasses: true, top: "#5d7d5a", bottom: "#3a3a3a", hood: true },
  装修师傅: { hat: { style: "hardhat", color: "#f39c12" }, top: "#e67e22", bottom: "#555555", wide: 1.08 },
  健身教练: { hat: { style: "headband", color: "#e74c3c" }, top: "#e74c3c", bottom: "#222222", wide: 1.1 },
};

function rngFrom(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function specForCustomer(customer) {
  if (customer.npcId && PRESETS[customer.npcId]) return { ...PRESETS[customer.npcId] };
  const r = rngFrom(customer.uid + 17);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const base = OCCUPATION_STYLE[customer.title] ?? {};
  const spec = {
    skin: pick(SKINS),
    hair: { style: pick(["short", "short", "messy", "long", "ponytail", "bun"]), color: pick(HAIRS) },
    top: pick(BRIGHT),
    bottom: pick(["#34495e", "#4a6a9a", "#5d4037", "#2f3640"]),
    scale: 0.94 + r() * 0.12,
    ...base,
  };
  if (base.hair) spec.hair = { ...spec.hair, ...base.hair };
  if (spec.top === "random") spec.top = pick(BRIGHT);
  if (spec.backpack === "random") spec.backpack = pick(BRIGHT);
  return spec;
}

export function specForShopkeeper() {
  return { ...PRESETS.shopkeeper };
}

// —— 构建 ——

function mesh(geo, color, opts = {}) {
  const m = new THREE.Mesh(geo, toonMaterial(color, opts));
  m.castShadow = true;
  m.receiveShadow = false;
  return m;
}

function limb(radius, length, color) {
  // 关节在 group 原点，肢体向下延伸
  const g = new THREE.Group();
  const m = mesh(new THREE.CapsuleGeometry(radius, length, 4, 8), color);
  m.position.y = -length / 2 - radius * 0.4;
  g.add(m);
  return g;
}

function buildHair(head, hair) {
  const c = hair.color ?? "#2b2220";
  const R = 0.275;
  if (hair.style === "sparse") {
    const ring = mesh(new THREE.TorusGeometry(0.24, 0.05, 6, 16, Math.PI * 1.3), c);
    ring.rotation.set(Math.PI / 2, 0, Math.PI * 0.85);
    ring.position.set(0, 0.03, -0.03);
    head.add(ring);
    return;
  }
  const cap = mesh(new THREE.SphereGeometry(R + 0.012, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), c);
  cap.rotation.x = -0.35;
  cap.position.set(0, 0.02, -0.01);
  head.add(cap);
  // 刘海
  const fringe = mesh(new THREE.SphereGeometry(R * 0.55, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), c);
  fringe.scale.set(1.6, 0.55, 0.9);
  fringe.position.set(0, 0.17, 0.12);
  fringe.rotation.x = 0.5;
  head.add(fringe);
  if (hair.style === "bun") {
    const bun = mesh(new THREE.SphereGeometry(0.11, 12, 10), c);
    bun.position.set(0, 0.25, -0.15);
    head.add(bun);
  } else if (hair.style === "long") {
    const back = mesh(new THREE.CapsuleGeometry(0.2, 0.28, 4, 10), c);
    back.scale.set(1.15, 1, 0.55);
    back.position.set(0, -0.15, -0.16);
    head.add(back);
  } else if (hair.style === "ponytail") {
    const tail = mesh(new THREE.CapsuleGeometry(0.065, 0.28, 4, 8), c);
    tail.position.set(0, -0.08, -0.3);
    tail.rotation.x = 0.5;
    head.add(tail);
  } else if (hair.style === "messy") {
    for (let i = 0; i < 6; i++) {
      const spike = mesh(new THREE.ConeGeometry(0.06, 0.14, 5), c);
      const a = (i / 6) * Math.PI * 2;
      spike.position.set(Math.cos(a) * 0.14, 0.25, Math.sin(a) * 0.12 - 0.04);
      spike.rotation.set(Math.sin(a) * 0.6, 0, -Math.cos(a) * 0.6);
      head.add(spike);
    }
  }
}

function buildHat(head, hat) {
  const c = hat.color;
  if (hat.style === "cap") {
    const top = mesh(new THREE.SphereGeometry(0.29, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.45), c);
    top.position.y = 0.04;
    head.add(top);
    const brim = mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.025, 16, 1, false, -Math.PI / 2, Math.PI), c);
    brim.position.set(0, 0.1, 0.22);
    brim.scale.set(1.1, 1, 1.1);
    head.add(brim);
  } else if (hat.style === "helmet" || hat.style === "hardhat") {
    const dome = mesh(new THREE.SphereGeometry(0.31, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), c);
    dome.position.y = 0.04;
    head.add(dome);
    const brim = mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.025, 20), c);
    brim.position.y = 0.05;
    if (hat.style === "helmet") brim.scale.set(0.95, 1, 0.95);
    head.add(brim);
  } else if (hat.style === "headband") {
    const band = mesh(new THREE.TorusGeometry(0.275, 0.03, 6, 20), c);
    band.rotation.x = Math.PI / 2 - 0.25;
    band.position.y = 0.1;
    head.add(band);
  }
}

function buildFace(head) {
  const face = new THREE.Group();
  const dark = "#2b2220";
  const eyeGeo = new THREE.SphereGeometry(0.034, 10, 8);
  const eyeL = mesh(eyeGeo, dark);
  const eyeR = mesh(eyeGeo, dark);
  eyeL.position.set(-0.095, 0.02, 0.245);
  eyeR.position.set(0.095, 0.02, 0.245);
  eyeL.scale.set(1, 1.25, 0.6);
  eyeR.scale.set(1, 1.25, 0.6);
  const browGeo = new THREE.BoxGeometry(0.085, 0.018, 0.02);
  const browL = mesh(browGeo, dark);
  const browR = mesh(browGeo, dark);
  browL.position.set(-0.095, 0.11, 0.25);
  browR.position.set(0.095, 0.11, 0.25);
  // 嘴：上半圆弧（∩）旋转 180° 就是笑（∪）
  const mouthArc = mesh(new THREE.TorusGeometry(0.05, 0.013, 6, 12, Math.PI), "#8a3b2e");
  mouthArc.position.set(0, -0.09, 0.25);
  const mouthFlat = mesh(new THREE.BoxGeometry(0.07, 0.016, 0.02), "#8a3b2e");
  mouthFlat.position.set(0, -0.095, 0.255);
  const mouthO = mesh(new THREE.TorusGeometry(0.03, 0.012, 6, 12), "#8a3b2e");
  mouthO.position.set(0, -0.1, 0.25);
  const blushGeo = new THREE.SphereGeometry(0.04, 8, 6);
  const blushL = mesh(blushGeo, "#f08a8a", { transparent: true, opacity: 0.55 });
  const blushR = mesh(blushGeo, "#f08a8a", { transparent: true, opacity: 0.55 });
  blushL.position.set(-0.16, -0.05, 0.2);
  blushR.position.set(0.16, -0.05, 0.2);
  blushL.scale.set(1, 0.6, 0.4);
  blushR.scale.set(1, 0.6, 0.4);
  const sweat = mesh(new THREE.SphereGeometry(0.03, 8, 6), "#8fd3ff", { transparent: true, opacity: 0.85 });
  sweat.scale.set(0.8, 1.3, 0.8);
  sweat.position.set(0.21, 0.12, 0.17);
  face.add(eyeL, eyeR, browL, browR, mouthArc, mouthFlat, mouthO, blushL, blushR, sweat);
  for (const m of face.children) m.castShadow = false;
  head.add(face);
  return { eyeL, eyeR, browL, browR, mouthArc, mouthFlat, mouthO, blushL, blushR, sweat };
}

export class Character {
  constructor(spec) {
    this.spec = spec;
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    const wide = spec.wide ?? 1;
    this.body.scale.set(spec.scale * wide, spec.scale, spec.scale * wide);

    // 腿
    this.legL = limb(0.085, 0.38, spec.bottom);
    this.legR = limb(0.085, 0.38, spec.bottom);
    this.legL.position.set(-0.1, 0.6, 0);
    this.legR.position.set(0.1, 0.6, 0);
    const shoeGeo = new THREE.BoxGeometry(0.15, 0.08, 0.24);
    for (const leg of [this.legL, this.legR]) {
      const shoe = mesh(shoeGeo, "#3b302a");
      shoe.position.set(0, -0.56, 0.04);
      leg.add(shoe);
    }
    // 躯干
    this.torso = new THREE.Group();
    this.torso.position.y = 0.62;
    const chest = mesh(new THREE.CapsuleGeometry(0.22, 0.3, 4, 12), spec.top);
    chest.position.y = 0.3;
    chest.scale.set(1, 1, 0.78);
    this.torso.add(chest);
    if (spec.cardigan) {
      const c = mesh(new THREE.CapsuleGeometry(0.235, 0.26, 4, 12), spec.cardigan);
      c.position.y = 0.3;
      c.scale.set(1, 1, 0.74);
      c.position.z = -0.012;
      this.torso.add(c);
      chest.position.z = 0.02;
      chest.scale.set(0.7, 0.95, 0.78);
    }
    if (spec.apron) {
      const apron = mesh(new THREE.BoxGeometry(0.34, 0.5, 0.03), spec.apron);
      apron.position.set(0, 0.2, 0.17);
      this.torso.add(apron);
      const pocket = mesh(new THREE.BoxGeometry(0.16, 0.08, 0.02), "#347a50");
      pocket.position.set(0, 0.12, 0.19);
      this.torso.add(pocket);
    }
    if (spec.tie) {
      const tie = mesh(new THREE.BoxGeometry(0.06, 0.28, 0.02), spec.tie);
      tie.position.set(0, 0.38, 0.175);
      this.torso.add(tie);
    }
    if (spec.hood) {
      const hood = mesh(new THREE.TorusGeometry(0.15, 0.05, 6, 14), spec.top);
      hood.rotation.x = Math.PI / 2 + 0.3;
      hood.position.set(0, 0.6, -0.05);
      this.torso.add(hood);
    }
    if (spec.backpack) {
      const bag = mesh(new THREE.BoxGeometry(0.34, 0.4, 0.16), spec.backpack);
      bag.position.set(0, 0.32, -0.24);
      this.torso.add(bag);
    }
    this.body.add(this.legL, this.legR, this.torso);

    // 手臂（关节在肩膀）
    this.armL = limb(0.062, 0.34, spec.top);
    this.armR = limb(0.062, 0.34, spec.top);
    this.armL.position.set(-0.27, 0.57, 0);
    this.armR.position.set(0.27, 0.57, 0);
    this.armL.rotation.z = -0.12;
    this.armR.rotation.z = 0.12;
    const handGeo = new THREE.SphereGeometry(0.065, 10, 8);
    for (const arm of [this.armL, this.armR]) {
      const hand = mesh(handGeo, spec.skin);
      hand.position.y = -0.47;
      arm.add(hand);
    }
    this.torso.add(this.armL, this.armR);

    // 头
    this.head = new THREE.Group();
    this.head.position.y = 0.88;
    const skull = mesh(new THREE.SphereGeometry(0.27, 20, 16), spec.skin);
    this.head.add(skull);
    const earGeo = new THREE.SphereGeometry(0.05, 8, 6);
    for (const x of [-0.27, 0.27]) {
      const ear = mesh(earGeo, spec.skin);
      ear.position.set(x, 0, 0);
      this.head.add(ear);
    }
    const nose = mesh(new THREE.SphereGeometry(0.03, 8, 6), spec.skin);
    nose.position.set(0, -0.025, 0.27);
    this.head.add(nose);
    this.face = buildFace(this.head);
    if (spec.hair) buildHair(this.head, spec.hair);
    if (spec.hat) buildHat(this.head, spec.hat);
    if (spec.glasses) {
      const frame = "#2b2b2b";
      for (const x of [-0.095, 0.095]) {
        const ring = mesh(new THREE.TorusGeometry(0.06, 0.011, 6, 16), frame);
        ring.position.set(x, 0.02, 0.262);
        this.head.add(ring);
      }
      const bridge = mesh(new THREE.BoxGeometry(0.07, 0.012, 0.012), frame);
      bridge.position.set(0, 0.03, 0.27);
      this.head.add(bridge);
    }
    if (spec.mustache) {
      const m = mesh(new THREE.BoxGeometry(0.13, 0.03, 0.03), spec.hair?.color ?? "#2b2220");
      m.position.set(0, -0.06, 0.262);
      this.head.add(m);
    }
    this.torso.add(this.head);

    // 购物袋（成交后拎着走）
    this.bag = mesh(new THREE.BoxGeometry(0.2, 0.24, 0.12), "#f7f1e3");
    this.bag.position.set(0, -0.6, 0.04);
    this.bag.visible = false;
    this.armR.add(this.bag);

    // 头顶标签锚点
    this.anchor = new THREE.Object3D();
    this.anchor.position.y = 2.12 * spec.scale;
    this.root.add(this.anchor);

    this.clock = 0;
    this.state = { walking: false, talkUntil: 0, emotion: "neutral", bob: Math.random() * 10, nod: 0 };
    this.path = [];
    this.speed = 1.6;
    this.facing = 0;
    this.setEmotion("neutral");
  }

  setEmotion(emotion) {
    const f = this.face;
    this.state.emotion = emotion;
    f.mouthArc.visible = f.mouthFlat.visible = f.mouthO.visible = false;
    f.blushL.visible = f.blushR.visible = f.sweat.visible = false;
    f.browL.rotation.z = f.browR.rotation.z = 0;
    f.browL.position.y = f.browR.position.y = 0.11;
    f.eyeL.scale.y = f.eyeR.scale.y = 1.25;
    switch (emotion) {
      case "happy":
      case "satisfied":
        f.mouthArc.visible = true;
        f.mouthArc.rotation.z = Math.PI;
        f.mouthArc.position.y = -0.07;
        f.blushL.visible = f.blushR.visible = true;
        if (emotion === "happy") f.eyeL.scale.y = f.eyeR.scale.y = 0.6;
        break;
      case "angry":
        f.mouthArc.visible = true;
        f.mouthArc.rotation.z = 0;
        f.mouthArc.position.y = -0.12;
        f.browL.rotation.z = -0.45;
        f.browR.rotation.z = 0.45;
        f.browL.position.y = f.browR.position.y = 0.09;
        break;
      case "annoyed":
        f.mouthFlat.visible = true;
        f.browL.rotation.z = -0.25;
        f.browR.rotation.z = 0.25;
        f.eyeL.scale.y = f.eyeR.scale.y = 0.8;
        break;
      case "sad":
        f.mouthArc.visible = true;
        f.mouthArc.rotation.z = 0;
        f.mouthArc.position.y = -0.12;
        f.browL.rotation.z = 0.35;
        f.browR.rotation.z = -0.35;
        break;
      case "hesitant":
        f.mouthO.visible = true;
        f.sweat.visible = true;
        f.browL.rotation.z = 0.2;
        f.browR.rotation.z = -0.1;
        break;
      case "tired":
        f.mouthFlat.visible = true;
        f.sweat.visible = true;
        f.eyeL.scale.y = f.eyeR.scale.y = 0.55;
        break;
      default:
        f.mouthFlat.visible = true;
    }
  }

  /** 沿路径点行走，到达后 resolve */
  walk(points, speed = 1.6) {
    this.path = points.map((p) => new THREE.Vector3(p[0], 0, p[1]));
    this.speed = speed;
    this.state.walking = true;
    return new Promise((resolve) => (this.onArrive = resolve));
  }

  faceTowards(x, z) {
    this.targetFacing = Math.atan2(x - this.root.position.x, z - this.root.position.z);
  }

  talk(seconds = 1.6) {
    this.state.talkUntil = this.clock + seconds; // 与 update() 收到的场景时间同一时基
  }

  stopTalking() {
    this.state.talkUntil = 0;
  }

  nod() {
    this.state.nod = 1;
  }

  holdBag(v = true) {
    this.bag.visible = v;
  }

  update(dt, t) {
    this.clock = t;
    const s = this.state;
    if (s.walking && this.path.length) {
      const target = this.path[0];
      const pos = this.root.position;
      const dx = target.x - pos.x;
      const dz = target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const step = this.speed * dt;
      this.targetFacing = Math.atan2(dx, dz);
      if (dist <= step) {
        pos.x = target.x;
        pos.z = target.z;
        this.path.shift();
        if (!this.path.length) {
          s.walking = false;
          const cb = this.onArrive;
          this.onArrive = null;
          cb?.();
        }
      } else {
        pos.x += (dx / dist) * step;
        pos.z += (dz / dist) * step;
      }
    }
    // 平滑转身
    if (this.targetFacing !== undefined) {
      let diff = this.targetFacing - this.root.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.root.rotation.y += diff * Math.min(1, dt * 8);
    }

    const walking = s.walking;
    const w = t * 9;
    const swing = walking ? Math.sin(w) * 0.6 : 0;
    this.legL.rotation.x = swing;
    this.legR.rotation.x = -swing;
    this.armL.rotation.x = -swing * 0.8;
    this.armR.rotation.x = this.bag.visible ? 0 : swing * 0.8;
    this.body.position.y = walking ? Math.abs(Math.sin(w)) * 0.05 : Math.sin(t * 2 + s.bob) * 0.012;

    // 说话：点头 + 张嘴
    const talking = t < s.talkUntil;
    const f = this.face;
    const open = talking ? (Math.sin(t * 18) + 1) / 2 : 0;
    for (const m of [f.mouthArc, f.mouthFlat, f.mouthO]) m.scale.y = 1 + open * 2.2;
    if (talking) {
      this.head.rotation.x = Math.sin(t * 12) * 0.05;
    } else {
      this.head.rotation.x = s.nod > 0 ? Math.sin(s.nod * Math.PI * 2) * 0.25 : 0;
    }
    if (s.nod > 0) s.nod = Math.max(0, s.nod - dt * 1.5);
    this.head.rotation.z = s.emotion === "hesitant" ? Math.sin(t * 1.5) * 0.08 : 0;
    // 眨眼
    const blink = (t + s.bob) % 4 < 0.12;
    const baseEye = s.emotion === "happy" ? 0.6 : s.emotion === "annoyed" ? 0.8 : s.emotion === "tired" ? 0.55 : 1.25;
    f.eyeL.scale.y = f.eyeR.scale.y = blink ? 0.15 : baseEye;
  }
}
