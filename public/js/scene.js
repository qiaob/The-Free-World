// 3D 店铺场景（Three.js，全部程序化建模，无外部素材）
//
// 坐标约定（单位≈米）：
//   店内地面 x∈[-5,5]、z∈[-4,3.5]；后墙 z=-4（货架、冰柜）；左墙 x=-5（门、橱窗，外面是街道）
//   柜台在右侧 x≈2.6；老板站在柜台后 (3.6,0,0) 面朝 -x；顾客站在柜台前 (1.45,0,0.1)

import * as THREE from "three";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { toonMaterial, canvasTexture } from "./materials.js";
import { Character, specForCustomer, specForShopkeeper } from "./characters.js";

export const SPOTS = {
  outside: [-8.2, 1.4],
  door: [-4.4, 1.4],
  aisle: [-1.4, 1.2],
  counter: [1.45, 0.1],
  shopkeeper: [3.6, 0],
};

const CAMERA_PRESETS = {
  overview: { pos: [7.6, 6.4, 9.8], target: [-0.7, 0.9, -0.9] },
  dialogue: { pos: [5.4, 2.35, 2.0], target: [1.35, 0.95, -0.1] },
  shelves: { pos: [1.6, 3.2, 3.6], target: [-1.6, 1.2, -3.6] },
  night: { pos: [8.6, 7.4, 11.2], target: [-0.7, 0.8, -0.9] },
};

// 每种商品放在哪一排
const SHELF_ROWS = {
  noodles: { unit: "A", level: 3 },
  bread: { unit: "A", level: 2 },
  coffee: { unit: "A", level: 1 },
  notebook: { unit: "A", level: 0 },
  mask: { unit: "B", level: 3 },
  bandaid: { unit: "B", level: 2 },
  battery: { unit: "B", level: 1 },
  tape: { unit: "B", level: 0 },
  water: { unit: "F", level: 0 },
  redbull: { unit: "F", level: 1 },
  milk: { unit: "F", level: 2 },
};
const UNITS = { A: -3.6, B: -1.6, C: 0.4 };
const LEVEL_Y = [0.37, 0.92, 1.47, 2.02];
const FRIDGE = { x: 2.45, z: -3.62, levels: [0.42, 0.98, 1.54] };

function box(w, h, d, color, opts) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), toonMaterial(color, opts));
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function at(obj, x, y, z) {
  obj.position.set(x, y, z);
  return obj;
}

// ———————————————— 商品模型 ————————————————

const productGeo = {};
function geo(key, make) {
  return (productGeo[key] ??= make());
}

function makeProduct(itemId, i) {
  const g = new THREE.Group();
  const add = (m) => {
    m.castShadow = true;
    g.add(m);
    return m;
  };
  switch (itemId) {
    case "water": {
      add(new THREE.Mesh(geo("bottle", () => new THREE.CylinderGeometry(0.05, 0.055, 0.22, 10)), toonMaterial("#bfe6ff", { transparent: true, opacity: 0.75 }))).position.y = 0.11;
      add(new THREE.Mesh(geo("bottleLabel", () => new THREE.CylinderGeometry(0.056, 0.056, 0.06, 10)), toonMaterial("#3a8dde"))).position.y = 0.1;
      add(new THREE.Mesh(geo("cap", () => new THREE.CylinderGeometry(0.025, 0.025, 0.035, 8)), toonMaterial("#2f6db3"))).position.y = 0.24;
      break;
    }
    case "redbull": {
      add(new THREE.Mesh(geo("can", () => new THREE.CylinderGeometry(0.045, 0.045, 0.15, 12)), toonMaterial("#1f4e9e"))).position.y = 0.075;
      add(new THREE.Mesh(geo("canBand", () => new THREE.CylinderGeometry(0.046, 0.046, 0.05, 12)), toonMaterial("#e8b923"))).position.y = 0.08;
      break;
    }
    case "milk": {
      add(new THREE.Mesh(geo("carton", () => new THREE.BoxGeometry(0.11, 0.2, 0.11)), toonMaterial("#fbfbf7"))).position.y = 0.1;
      const top = add(new THREE.Mesh(geo("gable", () => new THREE.ConeGeometry(0.08, 0.07, 4)), toonMaterial("#4a90d9")));
      top.position.y = 0.235;
      top.rotation.y = Math.PI / 4;
      break;
    }
    case "coffee": {
      add(new THREE.Mesh(geo("coffeeBox", () => new THREE.BoxGeometry(0.15, 0.2, 0.09)), toonMaterial("#6f4e37"))).position.y = 0.1;
      add(new THREE.Mesh(geo("coffeeLabel", () => new THREE.BoxGeometry(0.152, 0.05, 0.092)), toonMaterial("#f1e3c8"))).position.y = 0.12;
      break;
    }
    case "noodles": {
      add(new THREE.Mesh(geo("cup", () => new THREE.CylinderGeometry(0.085, 0.065, 0.13, 12)), toonMaterial(i % 2 ? "#d64933" : "#e9a23b"))).position.y = 0.065;
      add(new THREE.Mesh(geo("lid", () => new THREE.CylinderGeometry(0.088, 0.088, 0.012, 12)), toonMaterial("#f5f0e6"))).position.y = 0.135;
      break;
    }
    case "bread": {
      const loaf = add(new THREE.Mesh(geo("loaf", () => new THREE.CapsuleGeometry(0.07, 0.1, 4, 8)), toonMaterial("#d9a25f")));
      loaf.rotation.z = Math.PI / 2;
      loaf.position.y = 0.07;
      break;
    }
    case "notebook": {
      const colors = ["#c0392b", "#2980b9", "#27ae60", "#8e44ad"];
      add(new THREE.Mesh(geo("book", () => new THREE.BoxGeometry(0.16, 0.22, 0.03)), toonMaterial(colors[i % colors.length]))).position.y = 0.11;
      break;
    }
    case "mask": {
      add(new THREE.Mesh(geo("maskBox", () => new THREE.BoxGeometry(0.16, 0.1, 0.08)), toonMaterial("#a8d8ea"))).position.y = 0.05;
      break;
    }
    case "tape": {
      const roll = add(new THREE.Mesh(geo("tape", () => new THREE.TorusGeometry(0.05, 0.022, 8, 14)), toonMaterial("#c8a165")));
      roll.position.y = 0.075;
      break;
    }
    case "battery": {
      add(new THREE.Mesh(geo("card", () => new THREE.BoxGeometry(0.13, 0.17, 0.02)), toonMaterial("#f1c40f"))).position.y = 0.085;
      for (const x of [-0.03, 0.03]) {
        const cell = add(new THREE.Mesh(geo("cell", () => new THREE.CylinderGeometry(0.018, 0.018, 0.09, 8)), toonMaterial("#2c3e50")));
        cell.position.set(x, 0.08, 0.025);
      }
      break;
    }
    case "bandaid": {
      add(new THREE.Mesh(geo("bandBox", () => new THREE.BoxGeometry(0.13, 0.09, 0.05)), toonMaterial("#f2c6a0"))).position.y = 0.045;
      add(new THREE.Mesh(geo("cross", () => new THREE.BoxGeometry(0.04, 0.04, 0.052)), toonMaterial("#e74c3c"))).position.y = 0.05;
      break;
    }
    case "umbrella": {
      const colors = ["#e74c3c", "#3498db", "#f1c40f", "#9b59b6"];
      const canopy = add(new THREE.Mesh(geo("canopy", () => new THREE.ConeGeometry(0.07, 0.6, 8)), toonMaterial(colors[i % colors.length])));
      canopy.position.y = 0.55;
      canopy.rotation.x = Math.PI;
      const handle = add(new THREE.Mesh(geo("handle", () => new THREE.TorusGeometry(0.04, 0.012, 6, 10, Math.PI)), toonMaterial("#5d4037")));
      handle.position.y = 0.9;
      break;
    }
  }
  g.userData.itemId = itemId;
  return g;
}

// ———————————————— 场景 ————————————————

export class ShopScene {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = "labels-layer";
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 120);
    this.cam = {
      pos: new THREE.Vector3(...CAMERA_PRESETS.overview.pos),
      target: new THREE.Vector3(...CAMERA_PRESETS.overview.target),
      wantPos: new THREE.Vector3(...CAMERA_PRESETS.overview.pos),
      wantTarget: new THREE.Vector3(...CAMERA_PRESETS.overview.target),
      mode: "overview",
    };

    this.buildLights();
    this.buildRoom();
    this.buildOutside();
    this.buildShelves();
    this.buildCounter();
    this.buildRain();

    this.productRoot = new THREE.Group();
    this.scene.add(this.productRoot);
    this.priceTags = new THREE.Group();
    this.scene.add(this.priceTags);

    this.shopkeeper = new Character(specForShopkeeper());
    at(this.shopkeeper.root, SPOTS.shopkeeper[0], 0, SPOTS.shopkeeper[1]);
    this.shopkeeper.root.rotation.y = -Math.PI / 2;
    this.shopkeeper.faceTowards(0, 0);
    this.scene.add(this.shopkeeper.root);
    this.characters = new Set([this.shopkeeper]);
    this.customer = null;
    this.floaters = [];

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.renderer.domElement.addEventListener("click", (e) => this.handleClick(e));

    this.lastTime = performance.now() / 1000;
    this.elapsed = 0;
    this.onResize();
    window.addEventListener("resize", () => this.onResize());
    this.renderer.setAnimationLoop(() => this.tick());
    this.setTimeOfDay("morning");
    this.setWeather("sunny");
  }

  // —— 灯光与天气 ——

  buildLights() {
    this.hemi = new THREE.HemisphereLight("#fff6e8", "#8a7560", 1.2);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff1d6", 2.2);
    this.sun.position.set(-9, 12, 6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -12;
    sc.right = 12;
    sc.top = 10;
    sc.bottom = -10;
    sc.far = 40;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun);
    this.lamps = [];
    for (const [x, z] of [[-2.2, -1.6], [1.8, -0.4]]) {
      const light = new THREE.PointLight("#ffd59a", 0, 9, 1.6);
      light.position.set(x, 2.55, z);
      this.scene.add(light);
      this.lamps.push(light);
      const cord = box(0.02, 0.5, 0.02, "#333");
      at(cord, x, 3.0, z);
      const shade = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.26, 16, 1, true), toonMaterial("#2f5d50"));
      shade.material.side = THREE.DoubleSide;
      at(shade, x, 2.72, z);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), new THREE.MeshBasicMaterial({ color: "#fff3c4" }));
      at(bulb, x, 2.6, z);
      this.scene.add(cord, shade, bulb);
    }
  }

  setTimeOfDay(phase) {
    this.timeOfDay = phase;
    this.applyAtmosphere();
  }

  setWeather(id) {
    if (this.weather === id) return;
    this.weather = id;
    this.rain.visible = id === "rain";
    this.applyAtmosphere();
  }

  applyAtmosphere() {
    const night = this.timeOfDay === "night";
    const evening = this.timeOfDay === "evening";
    const w = this.weather;
    let bg = { sunny: "#cfe7f7", rain: "#9eabb8", hot: "#f7d9a8" }[w] ?? "#cfe7f7";
    if (this.timeOfDay === "morning") bg = w === "rain" ? "#aab4c0" : "#f4e4c9";
    if (evening) bg = "#e9a77a";
    if (night) bg = "#1c2238";
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, 26, 48);
    this.sun.intensity = night ? 0.15 : evening ? 1.2 : w === "rain" ? 0.9 : w === "hot" ? 2.8 : 2.2;
    this.sun.color.set(evening ? "#ffae6b" : w === "hot" ? "#ffe2b0" : "#fff1d6");
    this.hemi.intensity = night ? 0.35 : w === "rain" ? 0.95 : 1.2;
    this.hemi.color.set(night ? "#5a6a9a" : "#fff6e8");
    for (const l of this.lamps) l.intensity = night ? 9 : evening ? 5 : w === "rain" ? 4 : 1.5;
    if (this.windowGlass) this.windowGlass.material.color.set(night ? "#2a3558" : w === "rain" ? "#9fb3c6" : "#cfeaff");
  }

  buildRain() {
    const count = 900;
    const pos = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const x = -5.3 - Math.random() * 10;
      const y = Math.random() * 7;
      const z = -7 + Math.random() * 14;
      pos.set([x, y, z, x + 0.03, y - 0.28, z], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: "#d8e6f2", transparent: true, opacity: 0.6 }));
    this.rain.visible = false;
    this.scene.add(this.rain);
  }

  // —— 店铺 ——

  buildRoom() {
    // 地台（像一个立体模型）
    const base = box(10.6, 0.5, 8.1, "#7a5a3f");
    at(base, 0, -0.26, -0.25);
    const floorTex = canvasTexture(512, 512, (c, w, h) => {
      const n = 8;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          c.fillStyle = (i + j) % 2 ? "#e9dcc6" : "#d9c6a6";
          c.fillRect((i * w) / n, (j * h) / n, w / n, h / n);
        }
    }, { repeat: [2.5, 2] });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 7.5), toonMaterial("#ffffff", { map: floorTex }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.001, -0.25);
    floor.receiveShadow = true;
    this.scene.add(base, floor);

    const wallTex = canvasTexture(256, 256, (c, w, h) => {
      c.fillStyle = "#f3e6cf";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#ead8b8";
      for (let x = 0; x < w; x += 32) c.fillRect(x, 0, 12, h);
    }, { repeat: [6, 2] });
    const wallMat = toonMaterial("#ffffff", { map: wallTex });
    const wall = (w, h, d) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      m.receiveShadow = true;
      m.castShadow = true;
      return m;
    };
    // 后墙
    this.scene.add(at(wall(10.2, 3.2, 0.2), 0, 1.6, -4.1));
    this.scene.add(at(box(10.2, 0.9, 0.05, "#a9825a"), 0, 0.45, -3.98));
    // 左墙（门 z∈[0.6,2.2]，橱窗 z∈[-3.2,-0.8]、y∈[1.0,2.3]）
    const L = -5.1;
    this.scene.add(at(wall(0.2, 3.2, 0.9), L, 1.6, -3.65));
    this.scene.add(at(wall(0.2, 1.0, 2.4), L, 0.5, -2.0));
    this.scene.add(at(wall(0.2, 0.9, 2.4), L, 2.75, -2.0));
    this.scene.add(at(wall(0.2, 3.2, 1.4), L, 1.6, -0.1));
    this.scene.add(at(wall(0.2, 0.9, 1.6), L, 2.75, 1.4));
    this.scene.add(at(wall(0.2, 3.2, 1.4), L, 1.6, 2.9));
    // 橱窗
    this.windowGlass = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.3), new THREE.MeshBasicMaterial({ color: "#cfeaff", transparent: true, opacity: 0.35 }));
    this.windowGlass.rotation.y = Math.PI / 2;
    at(this.windowGlass, L, 1.65, -2.0);
    this.scene.add(this.windowGlass);
    for (const [y, h, z, d] of [[1.0, 0.08, -2.0, 2.5], [2.3, 0.08, -2.0, 2.5], [1.65, 1.3, -2.0, 0.06], [1.65, 1.3, -3.2, 0.08], [1.65, 1.3, -0.8, 0.08]]) {
      this.scene.add(at(box(0.24, h, d, "#5a3e2b"), L, y, z));
    }
    // 门框 + 打开的门 + 门铃
    for (const z of [0.6, 2.2]) this.scene.add(at(box(0.26, 2.3, 0.08, "#5a3e2b"), L, 1.15, z));
    this.scene.add(at(box(0.26, 0.08, 1.7, "#5a3e2b"), L, 2.3, 1.4));
    const door = new THREE.Group();
    const panel = box(0.06, 2.2, 1.5, "#7fb3a6");
    panel.position.set(0, 1.1, -0.75);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.1), new THREE.MeshBasicMaterial({ color: "#e8f6ff", transparent: true, opacity: 0.5 }));
    glass.rotation.y = Math.PI / 2;
    glass.position.set(0.04, 1.4, -0.75);
    door.add(panel, glass);
    door.position.set(-4.95, 0, 2.2);
    door.rotation.y = -Math.PI * 0.42;
    this.door = door;
    this.scene.add(door);
    const bell = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.12, 10), toonMaterial("#e8b923"));
    at(bell, -4.85, 2.15, 1.4);
    this.bell = bell;
    this.scene.add(bell);
    // 门垫
    this.scene.add(at(box(1.1, 0.02, 1.3, "#b5523b"), -4.3, 0.01, 1.4));
    // 墙上装饰：时钟、招牌、海报
    const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.05, 24), toonMaterial("#fdfaf3"));
    clock.rotation.x = Math.PI / 2;
    at(clock, 1.6, 2.75, -3.98);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.03, 8, 24), toonMaterial("#5a3e2b"));
    at(rim, 1.6, 2.75, -3.96);
    this.scene.add(clock, rim);
    const signTex = canvasTexture(512, 128, (c, w, h) => {
      c.fillStyle = "#b5523b";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#f6d68c";
      c.lineWidth = 8;
      c.strokeRect(8, 8, w - 16, h - 16);
      c.fillStyle = "#fff3d6";
      c.font = "bold 64px 'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("街角杂货铺", w / 2, h / 2 + 4);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.6), toonMaterial("#ffffff", { map: signTex }));
    at(sign, -1.6, 2.78, -3.99);
    this.scene.add(sign);
    const posterTex = canvasTexture(256, 320, (c, w, h) => {
      c.fillStyle = "#fff8e7";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#2f5d50";
      c.font = "bold 40px 'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif";
      c.textAlign = "center";
      c.fillText("今日推荐", w / 2, 70);
      c.font = "28px 'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif";
      c.fillStyle = "#5a3e2b";
      ["热牛奶", "红牛提神", "雨天备伞"].forEach((t, i) => c.fillText(t, w / 2, 140 + i * 56));
    });
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.0), toonMaterial("#ffffff", { map: posterTex }));
    poster.rotation.y = Math.PI / 2;
    at(poster, -4.99, 1.7, -0.1);
    this.scene.add(poster);
    // 绿植
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.17, 0.35, 12), toonMaterial("#c0704a"));
    at(pot, 4.3, 0.18, -3.4);
    const leaves = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), toonMaterial("#4f9a5a"));
    at(leaves, 4.3, 0.72, -3.4);
    pot.castShadow = leaves.castShadow = true;
    this.scene.add(pot, leaves);
  }

  buildOutside() {
    const sidewalk = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 16), toonMaterial("#c9c2b8"));
    sidewalk.rotation.x = -Math.PI / 2;
    at(sidewalk, -7.45, -0.02, 0);
    sidewalk.receiveShadow = true;
    const road = new THREE.Mesh(new THREE.PlaneGeometry(8, 16), toonMaterial("#5f6368"));
    road.rotation.x = -Math.PI / 2;
    at(road, -13.7, -0.03, 0);
    road.receiveShadow = true;
    this.scene.add(sidewalk, road);
    for (let z = -7; z <= 7; z += 2.2) this.scene.add(at(box(0.15, 0.01, 1.1, "#f2f2f2"), -13.7, -0.02, z));
    // 对面的楼
    const facadeTex = canvasTexture(512, 512, (c, w, h) => {
      c.fillStyle = "#d8b59a";
      c.fillRect(0, 0, w, h);
      for (let y = 30; y < h; y += 120)
        for (let x = 30; x < w; x += 120) {
          c.fillStyle = "#6f8fae";
          c.fillRect(x, y, 70, 80);
          c.fillStyle = "#f2e6d6";
          c.fillRect(x - 4, y + 80, 78, 8);
        }
    }, { repeat: [3, 1] });
    const facade = new THREE.Mesh(new THREE.BoxGeometry(1, 9, 18), toonMaterial("#ffffff", { map: facadeTex }));
    at(facade, -18.2, 4.5, 0);
    this.scene.add(facade);
    // 树和路灯
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 1.4, 8), toonMaterial("#7a5230"));
    at(trunk, -6.6, 0.7, -2.6);
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.9, 0), toonMaterial("#5aa05f"));
    at(crown, -6.6, 2.1, -2.6);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 3.2, 8), toonMaterial("#3d4148"));
    at(pole, -6.8, 1.6, 3.6);
    const head = box(0.5, 0.12, 0.22, "#3d4148");
    at(head, -6.6, 3.2, 3.6);
    for (const m of [trunk, crown, pole]) m.castShadow = true;
    this.scene.add(trunk, crown, pole, head);
  }

  buildShelves() {
    this.shelfMeshes = [];
    for (const [key, x] of Object.entries(UNITS)) {
      const g = new THREE.Group();
      const wood = "#9b6b43";
      g.add(at(box(0.06, 2.3, 0.5, wood), -0.93, 1.15, 0), at(box(0.06, 2.3, 0.5, wood), 0.93, 1.15, 0));
      g.add(at(box(1.9, 2.3, 0.04, "#b68a5e"), 0, 1.15, -0.23));
      for (const y of [0.1, ...LEVEL_Y.map((l) => l - 0.03), 2.3]) g.add(at(box(1.9, 0.05, 0.5, wood), 0, y, 0));
      g.position.set(x, 0, -3.72);
      g.userData.shelf = key;
      g.traverse((m) => (m.userData.shelf = key));
      this.shelfMeshes.push(g);
      this.scene.add(g);
    }
    // C 架摆装饰零食（不对应库存）
    const snackColors = ["#e76f51", "#f4a261", "#2a9d8f", "#e9c46a", "#d1495b", "#8e6fb5"];
    for (let level = 0; level < 4; level++)
      for (let i = 0; i < 7; i++) {
        const bag = box(0.18, 0.22 + (i % 3) * 0.03, 0.1, snackColors[(i + level) % snackColors.length]);
        at(bag, UNITS.C - 0.66 + i * 0.22, LEVEL_Y[level] + 0.12, -3.65);
        bag.rotation.z = ((i % 2) - 0.5) * 0.08;
        this.scene.add(bag);
      }
    // 冰柜
    const f = new THREE.Group();
    f.add(at(box(1.3, 2.1, 0.72, "#f4f4f2"), 0, 1.05, 0));
    f.add(at(box(1.16, 1.75, 0.04, "#dff2ff", { emissive: "#bfe6ff" }), 0, 1.06, -0.24));
    for (const x of [-0.6, 0.6]) f.add(at(box(0.04, 1.75, 0.6, "#e8f4fb"), x, 1.06, 0.07));
    for (const y of FRIDGE.levels) f.add(at(box(1.14, 0.03, 0.58, "#cfd8dc"), 0, y - 0.02, 0.07));
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.16, 1.75), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.18 }));
    at(glass, 0, 1.06, 0.37);
    f.add(glass);
    const logo = box(1.3, 0.22, 0.05, "#d64933");
    at(logo, 0, 2.0, 0.37);
    f.add(logo);
    f.position.set(FRIDGE.x, 0, FRIDGE.z);
    f.traverse((m) => (m.userData.shelf = "F"));
    this.shelfMeshes.push(f);
    this.scene.add(f);
    // 伞桶（门边）
    const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.5, 14, 1, true), toonMaterial("#5b7c99"));
    bucket.material.side = THREE.DoubleSide;
    at(bucket, -4.45, 0.25, 2.95);
    bucket.userData.shelf = "U";
    this.shelfMeshes.push(bucket);
    this.scene.add(bucket);
  }

  buildCounter() {
    const g = new THREE.Group();
    g.add(at(box(0.85, 1.0, 2.8, "#8b5e34"), 0, 0.5, 0));
    g.add(at(box(0.05, 0.7, 2.6, "#a9764a"), -0.44, 0.5, 0));
    g.add(at(box(1.0, 0.07, 3.0, "#5a3e2b"), 0, 1.03, 0));
    // 收银机
    const reg = new THREE.Group();
    reg.add(at(box(0.42, 0.16, 0.4, "#3d4148"), 0, 0.08, 0));
    const screen = box(0.32, 0.2, 0.03, "#7fd1b9", { emissive: "#3aa58a" });
    screen.position.set(-0.05, 0.27, 0);
    screen.rotation.z = 0.35;
    screen.rotation.y = Math.PI / 2;
    reg.add(screen);
    reg.add(at(box(0.1, 0.12, 0.1, "#3d4148"), 0.08, 0.2, 0));
    reg.position.set(0.05, 1.07, -0.75);
    g.add(reg);
    // 糖果罐
    const jar = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.26, 14), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.35 }));
    at(jar, -0.15, 1.2, 0.95);
    g.add(jar);
    for (let i = 0; i < 8; i++) {
      const candy = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), toonMaterial(["#e74c3c", "#f1c40f", "#3498db", "#2ecc71"][i % 4]));
      at(candy, -0.15 + Math.cos(i) * 0.06, 1.1 + (i % 3) * 0.05, 0.95 + Math.sin(i) * 0.06);
      g.add(candy);
    }
    g.position.set(2.6, 0, 0);
    this.scene.add(g);
    this.registerPos = new THREE.Vector3(2.65, 1.5, -0.75);
    // 老板身后的小凳子
    this.scene.add(at(box(0.4, 0.5, 0.4, "#6d4c33"), 4.3, 0.25, -0.9));
  }

  // —— 库存可视化 ——

  setInventory(inventory, { showTags = false } = {}) {
    this.productRoot.clear();
    for (const tag of [...this.priceTags.children]) {
      tag.element?.remove();
      this.priceTags.remove(tag);
    }
    for (const it of inventory) {
      const slot = SHELF_ROWS[it.itemId];
      const shown = Math.min(it.stock, it.itemId === "umbrella" ? 4 : 7);
      let anchor;
      if (it.itemId === "umbrella") {
        for (let i = 0; i < shown; i++) {
          const u = makeProduct("umbrella", i);
          u.position.set(-4.45 + Math.cos(i * 1.6) * 0.07, 0.02, 2.95 + Math.sin(i * 1.6) * 0.07);
          u.rotation.z = Math.cos(i * 1.6) * 0.12;
          this.productRoot.add(u);
        }
        anchor = new THREE.Vector3(-4.45, 1.25, 2.95);
      } else if (slot.unit === "F") {
        const y = FRIDGE.levels[slot.level];
        for (let i = 0; i < shown; i++) {
          const p = makeProduct(it.itemId, i);
          p.position.set(FRIDGE.x - 0.45 + i * 0.15, y, FRIDGE.z + 0.1);
          this.productRoot.add(p);
        }
        anchor = new THREE.Vector3(FRIDGE.x, y + 0.05, FRIDGE.z + 0.42);
      } else {
        const x0 = UNITS[slot.unit] - 0.68;
        const y = LEVEL_Y[slot.level];
        for (let i = 0; i < shown; i++) {
          const p = makeProduct(it.itemId, i);
          p.position.set(x0 + i * 0.22, y, -3.62);
          this.productRoot.add(p);
        }
        anchor = new THREE.Vector3(UNITS[slot.unit], y - 0.02, -3.45);
      }
      if (showTags) {
        const el = document.createElement("div");
        el.className = `price-tag ${it.stock === 0 ? "empty" : ""}`;
        el.textContent = `${it.name} ¥${it.price} · ${it.stock}`;
        const label = new CSS2DObject(el);
        label.position.copy(anchor);
        this.priceTags.add(label);
      }
    }
  }

  // —— 角色 ——

  /** 顾客从门外走到柜台前 */
  async customerEnter(customer, { instant = false } = {}) {
    const c = new Character(specForCustomer(customer));
    c.uid = customer.uid;
    this.scene.add(c.root);
    this.characters.add(c);
    this.customer = c;
    if (instant) {
      at(c.root, SPOTS.counter[0], 0, SPOTS.counter[1]);
    } else {
      at(c.root, SPOTS.outside[0], 0, SPOTS.outside[1]);
      this.ringBell();
      await c.walk([SPOTS.door, SPOTS.aisle, SPOTS.counter], 2.0);
    }
    c.faceTowards(SPOTS.shopkeeper[0], SPOTS.shopkeeper[1]);
    this.shopkeeper.nod();
    return c;
  }

  /** 顾客离开（不阻塞） */
  customerLeave(c, mood = "neutral") {
    if (!c) return;
    if (this.customer === c) this.customer = null;
    c.setEmotion(mood);
    c.overhead?.remove();
    const speed = mood === "angry" ? 2.8 : 1.9;
    c.walk([[-1.2, 1.9], SPOTS.door, [SPOTS.outside[0] - 3, SPOTS.outside[1] + 1.5]], speed).then(() => {
      this.scene.remove(c.root);
      this.characters.delete(c);
    });
    setTimeout(() => this.ringBell(), 1500);
  }

  ringBell() {
    this.bellRing = 1;
  }

  /** 头顶 HTML 标签（耐心、情绪、想法） */
  attachLabel(character, className) {
    const el = document.createElement("div");
    el.className = className;
    const obj = new CSS2DObject(el);
    character.anchor.add(obj);
    return { el, obj, remove: () => { el.remove(); obj.removeFromParent(); } };
  }

  floatText(text, worldPos, className = "float-money") {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    const obj = new CSS2DObject(el);
    obj.position.copy(worldPos);
    this.scene.add(obj);
    this.floaters.push({ obj, el, life: 0, y0: worldPos.y });
  }

  // —— 相机 ——

  setCameraMode(mode) {
    if (this.cam.mode === mode) return;
    this.cam.mode = mode;
    this.applyCameraPreset();
  }

  applyCameraPreset() {
    const p = CAMERA_PRESETS[this.cam.mode];
    const target = new THREE.Vector3(...p.target);
    const pos = new THREE.Vector3(...p.pos);
    // 竖屏时拉远一些
    const aspect = this.camera.aspect;
    if (aspect < 1.2 && this.cam.mode !== "dialogue") pos.sub(target).multiplyScalar(1.2 / Math.max(aspect, 0.5)).add(target);
    // 竖屏对话：画面整体上移过（见 onResize），这里把镜头再抬一点，让顾客的头不顶到 HUD
    if (aspect < 0.9 && this.cam.mode === "dialogue") {
      target.y += 0.45;
      pos.y += 0.2;
    }
    this.cam.wantPos.copy(pos);
    this.cam.wantTarget.copy(target);
  }

  onResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 50 : 38;
    // 竖屏时对白框占了下半屏：把画面中心往上挪，让店铺落在对白框上方
    if (w / h < 0.9) this.camera.setViewOffset(w, h, 0, Math.round(h * 0.2), w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.applyCameraPreset();
  }

  // —— 点击货架 ——

  handleClick(e) {
    if (!this.onShelfClick) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects([...this.shelfMeshes, this.productRoot], true);
    for (const h of hits) {
      let o = h.object;
      while (o && !o.userData.shelf && !o.userData.itemId) o = o.parent;
      if (o) return this.onShelfClick(o.userData.itemId ?? o.userData.shelf);
    }
  }

  // —— 主循环 ——

  tick() {
    const now = performance.now() / 1000;
    const dt = Math.min(now - this.lastTime, 0.1);
    this.lastTime = now;
    this.elapsed += dt;
    const t = this.elapsed;
    const k = 1 - Math.exp(-dt * 2.6);
    this.cam.pos.lerp(this.cam.wantPos, k);
    this.cam.target.lerp(this.cam.wantTarget, k);
    const sway = this.cam.mode === "overview" ? Math.sin(t * 0.25) * 0.25 : 0;
    this.camera.position.set(this.cam.pos.x + sway, this.cam.pos.y, this.cam.pos.z);
    this.camera.lookAt(this.cam.target);

    for (const c of this.characters) c.update(dt, t);

    if (this.rain.visible) {
      const p = this.rain.geometry.attributes.position;
      for (let i = 0; i < p.count; i += 2) {
        let y = p.getY(i) - dt * 9;
        if (y < 0) y += 7;
        p.setY(i, y);
        p.setY(i + 1, y - 0.28);
      }
      p.needsUpdate = true;
    }
    if (this.bellRing > 0) {
      this.bellRing = Math.max(0, this.bellRing - dt * 1.2);
      this.bell.rotation.x = Math.sin(this.bellRing * 30) * 0.5 * this.bellRing;
    }
    this.floaters = this.floaters.filter((f) => {
      f.life += dt;
      f.obj.position.y = f.y0 + f.life * 0.6;
      f.el.style.opacity = String(Math.max(0, 1 - f.life / 1.8));
      if (f.life > 1.8) {
        f.el.remove();
        f.obj.removeFromParent();
        return false;
      }
      return true;
    });

    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }
}
