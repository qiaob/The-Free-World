// 卡通（三阶色阶）材质，按颜色缓存复用。
import * as THREE from "three";

let gradient = null;
function gradientMap() {
  if (gradient) return gradient;
  const data = new Uint8Array([90, 170, 255]);
  gradient = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat);
  gradient.minFilter = gradient.magFilter = THREE.NearestFilter;
  gradient.needsUpdate = true;
  return gradient;
}

const cache = new Map();
export function toonMaterial(color, { transparent = false, opacity = 1, emissive = null, map = null } = {}) {
  const key = `${color}|${transparent}|${opacity}|${emissive}|${map ? map.uuid : ""}`;
  if (!map && cache.has(key)) return cache.get(key);
  const mat = new THREE.MeshToonMaterial({ color, gradientMap: gradientMap(), transparent, opacity, map });
  if (emissive) {
    mat.emissive = new THREE.Color(emissive);
    mat.emissiveIntensity = 0.6;
  }
  if (!map) cache.set(key, mat);
  return mat;
}

// 画布纹理（招牌、地板、外墙窗户等）
export function canvasTexture(width, height, draw, { repeat = null } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d"), width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}
