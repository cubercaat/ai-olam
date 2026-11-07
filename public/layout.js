// City plan shared by the server (require) and the Mini App (<script src="layout.js">).
// 51 named streets x 50 lots x 2 sides of the avenue x 2 sides of the street = 10 200 lots.
(function (root) {
  "use strict";
  const STREET_GAP = 24, LOT = 9, AVENUE = 8, ROWS = 25, LOTS = 50, CROSS = 7;
  const NAMES = ["Navro'z","Chinor","Ipak yo'li","Bodomzor","Lola","Oqtepa","Yulduz","Sharq","Bahor","Zafar","Anhor","Gulobod","Mehr","Do'stlik","Bunyodkor","Olmazor","Ziyo","Kamalak","Tong","Nur","Baxt","Orzu","Umid","Istiqlol","Bog'bon","Sayhun","Jayhun","Afrosiyob","Registon","Samarqand","Buxoro","Xiva","Farg'ona","Termiz","Navoiy","Qo'qon","Marg'ilon","Zarafshon","Chorsu","Beshyog'och","Uchtepa","Qushbegi","Paxtakor","Shodlik","Tinchlik","Ilm","Kitob","Musiqa","Ustoz","Yoshlik","Sevgi"];
  const streetZ = s => s * STREET_GAP;
  const streetName = s => NAMES[(s + ROWS) % NAMES.length] + " ko'chasi";
  const lotX = j => AVENUE / 2 + 5 + j * LOT + Math.floor(j / 10) * CROSS;
  const LIMIT_X = lotX(LOTS - 1) + 10, LIMIT_Z = ROWS * STREET_GAP + 14;

  const PLOTS = [];
  for (let s = -ROWS; s <= ROWS; s++) for (let j = 0; j < LOTS; j++) for (const xs of [1, -1]) for (const side of [1, -1]) {
    const x = xs * lotX(j), z = streetZ(s) + side * 7.5;
    PLOTS.push({ x, z, s, j, xs, side, num: j * 4 + (xs > 0 ? 1 : 3) + (side > 0 ? 0 : 1), d: x * x * 0.7 + z * z });
  }
  PLOTS.sort((a, b) => a.d - b.d || a.x - b.x || a.z - b.z);
  const key = (s, j, xs, side) => s + ":" + j + ":" + xs + ":" + side;
  const INDEX = new Map(PLOTS.map((p, i) => [key(p.s, p.j, p.xs, p.side), i]));

  // Lots directly left and right on the same street side (a yard must touch the building, not cross a road).
  function neighbors(i) {
    const p = PLOTS[i]; if (!p) return [];
    const out = [];
    for (const dj of [1, -1]) {
      const j = p.j + dj;
      if (j < 0 || j >= LOTS || Math.floor(j / 10) !== Math.floor(p.j / 10)) continue;
      const n = INDEX.get(key(p.s, j, p.xs, p.side));
      if (n != null) out.push(n);
    }
    return out;
  }
  // Road crossings: the main avenue (x=0) and every cross street, on every street.
  const CROSS_X = [0];
  for (let k = 1; k < LOTS / 10; k++) { const x = (lotX(k * 10 - 1) + lotX(k * 10)) / 2; CROSS_X.push(x, -x); }
  function nearestCrossing(x, z) {
    let bx = 0, bd = Infinity;
    for (const cx of CROSS_X) { const d = Math.abs(cx - x); if (d < bd) { bd = d; bx = cx; } }
    const s = Math.max(-ROWS, Math.min(ROWS, Math.round(z / STREET_GAP)));
    return { x: bx, z: streetZ(s), s };
  }
  const isCrossing = (x, z) => CROSS_X.some(cx => Math.abs(cx - x) < 0.01) && Math.abs(z / STREET_GAP - Math.round(z / STREET_GAP)) < 0.001 && Math.abs(z) <= ROWS * STREET_GAP;

  // City wall covered edge to edge by giant ad screens, watchtowers on the corners and in the middle of each side.
  const WALL_X = LIMIT_X + 14, WALL_Z = LIMIT_Z + 14, WALL_H = 74, SCREEN_Y = 39, SCREEN_H = 66, GAP = 1.2;
  const SCREENS = [], TOWERS = [];
  function side(n, half, make) { const w = (2 * half) / n; for (let i = 0; i < n; i++) make(i, -half + (i + 0.5) * w, w - GAP); }
  side(10, WALL_X, (i, x, w) => { SCREENS.push({ id: "N" + (i + 1), x, z: -WALL_Z, rot: 0, w, h: SCREEN_H, y: SCREEN_Y, side: "Shimoliy devor" }); SCREENS.push({ id: "S" + (i + 1), x, z: WALL_Z, rot: Math.PI, w, h: SCREEN_H, y: SCREEN_Y, side: "Janubiy devor" }); });
  side(12, WALL_Z, (i, z, w) => { SCREENS.push({ id: "W" + (i + 1), x: -WALL_X, z, rot: Math.PI / 2, w, h: SCREEN_H, y: SCREEN_Y, side: "G'arbiy devor" }); SCREENS.push({ id: "E" + (i + 1), x: WALL_X, z, rot: -Math.PI / 2, w, h: SCREEN_H, y: SCREEN_Y, side: "Sharqiy devor" }); });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) TOWERS.push({ x: sx * WALL_X, z: sz * WALL_Z });
  for (const sx of [-1, 1]) TOWERS.push({ x: sx * WALL_X, z: 0 });
  for (const sz of [-1, 1]) TOWERS.push({ x: 0, z: sz * WALL_Z });
  const BALLOONS = 24;

  const L = { WALL_X, WALL_Z, WALL_H, SCREEN_H, SCREENS, BALLOONS, TOWERS, STREET_GAP, LOT, AVENUE, ROWS, LOTS, CROSS, NAMES, LIMIT_X, LIMIT_Z, PLOTS, CROSS_X, streetZ, streetName, lotX, neighbors, nearestCrossing, isCrossing,
    plotAt: i => PLOTS[i], address: p => `${streetName(p.s)}, ${p.num}-uy` };
  if (typeof module !== "undefined" && module.exports) module.exports = L; else root.CityLayout = L;
})(typeof self !== "undefined" ? self : this);
