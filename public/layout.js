// City plan shared by the server (require) and the Mini App (<script src="layout.js">).
// 61 east-west streets × 80 lots × 2 sides of the main avenue × 2 sides of the street = 19 520 lots.
// Lot numbers stay stable when the city grows: the old 10 200-lot core keeps its order, new lots come after it.
// Every 10 lots a small cross street (traffic lights, zebra crossings), every 20 lots a cross avenue
// (roundabouts, some with an ad pillar). Every 5th street is a wide boulevard with trees.
(function (root) {
  "use strict";
  const STREET_GAP = 50, LOT = 14, AVENUE = 16, ROWS = 30, LOTS = 80;
  const CORE_ROWS = 25, CORE_LOTS = 50;                            // the first city: its lot numbers never change
  const MINOR_GAP = 12, MAJOR_GAP = 20, HOUSE_OFFSET = 14;       // house centre distance from the street centre
  const NAMES = ["Navro'z","Chinor","Ipak yo'li","Bodomzor","Lola","Oqtepa","Yulduz","Sharq","Bahor","Zafar","Anhor","Gulobod","Mehr","Do'stlik","Bunyodkor","Olmazor","Ziyo","Kamalak","Tong","Nur","Baxt","Orzu","Umid","Istiqlol","Bog'bon","Sayhun","Jayhun","Afrosiyob","Registon","Samarqand","Buxoro","Xiva","Farg'ona","Termiz","Navoiy","Qo'qon","Marg'ilon","Zarafshon","Chorsu","Beshyog'och","Uchtepa","Qushbegi","Paxtakor","Shodlik","Tinchlik","Ilm","Kitob","Musiqa","Ustoz","Yoshlik","Sevgi","Guliston","Oydin","Shirin","Chashma","Kumush","Oltin","Saodat","Ma'rifat","Hamkor","Yangiobod"];
  const streetZ = s => s * STREET_GAP;
  const isBoulevard = s => s % 5 === 0;
  const streetName = s => NAMES[(((s + CORE_ROWS) % NAMES.length) + NAMES.length) % NAMES.length] + (isBoulevard(s) ? " shoh ko'chasi" : " ko'chasi");
  const streetWidth = s => (isBoulevard(s) ? 16 : 10);
  // x of lot j (0 = next to the main avenue)
  const lotX = j => AVENUE / 2 + 9 + j * LOT + Math.floor(j / 10) * MINOR_GAP + Math.floor(j / 20) * (MAJOR_GAP - MINOR_GAP);
  const LIMIT_X = lotX(LOTS - 1) + 14, LIMIT_Z = ROWS * STREET_GAP + 24;

  const PLOTS = [];
  for (let s = -ROWS; s <= ROWS; s++) for (let j = 0; j < LOTS; j++) for (const xs of [1, -1]) for (const side of [1, -1]) {
    const x = xs * lotX(j), z = streetZ(s) + side * HOUSE_OFFSET;
    PLOTS.push({ x, z, s, j, xs, side, num: j * 4 + (xs > 0 ? 1 : 3) + (side > 0 ? 0 : 1), d: x * x * 0.55 + z * z });
  }
  const core = p => Math.abs(p.s) <= CORE_ROWS && p.j < CORE_LOTS;
  PLOTS.sort((a, b) => (core(b) - core(a)) || a.d - b.d || a.x - b.x || a.z - b.z);
  const key = (s, j, xs, side) => s + ":" + j + ":" + xs + ":" + side;
  const INDEX = new Map(PLOTS.map((p, i) => [key(p.s, p.j, p.xs, p.side), i]));

  // Lots directly left and right on the same block (a yard must touch the building, not cross a road).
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

  // Cross streets: "major" = avenue with roundabouts and ad pillars, "minor" = small street with traffic lights.
  const CROSSES = [{ x: 0, kind: "major", width: AVENUE }];
  for (let k = 1; k < LOTS / 10; k++) {
    const x = (lotX(k * 10 - 1) + lotX(k * 10)) / 2, major = k % 2 === 0;
    for (const sx of [1, -1]) CROSSES.push({ x: sx * x, kind: major ? "major" : "minor", width: major ? 14 : 8 });
  }
  const MAJOR_X = CROSSES.filter(c => c.kind === "major").map(c => c.x);
  const CROSS_X = CROSSES.map(c => c.x);
  // Ad pillars stand on every other roundabout, in a staggered pattern, not on the main square.
  const AD_SPOTS = [];
  for (let s = -ROWS; s <= ROWS; s++) MAJOR_X.forEach((x, k) => { if (((s + k) % 2 + 2) % 2 === 0 && !(x === 0 && s === 0)) AD_SPOTS.push({ x, z: streetZ(s), s }); });
  function nearestCrossing(x, z) {           // nearest ad pillar
    let best = AD_SPOTS[0], bd = Infinity;
    for (const p of AD_SPOTS) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p; } }
    return best;
  }
  const isCrossing = (x, z) => AD_SPOTS.some(p => Math.abs(p.x - x) < 0.01 && Math.abs(p.z - z) < 0.01);

  // City wall covered edge to edge by giant ad screens; watchtowers on the corners and in the middle of each side.
  const WALL_X = LIMIT_X + 24, WALL_Z = LIMIT_Z + 24, WALL_H = 96, SCREEN_Y = 50, SCREEN_H = 86, GAP = 1.5;
  const SCREENS = [], TOWERS = [];
  function side(n, half, make) { const w = (2 * half) / n; for (let i = 0; i < n; i++) make(i, -half + (i + 0.5) * w, w - GAP); }
  const nX = Math.round((2 * WALL_X) / 130), nZ = Math.round((2 * WALL_Z) / 130);
  side(nX, WALL_X, (i, x, w) => { SCREENS.push({ id: "N" + (i + 1), x, z: -WALL_Z, rot: 0, w, h: SCREEN_H, y: SCREEN_Y, side: "Shimoliy devor" }); SCREENS.push({ id: "S" + (i + 1), x, z: WALL_Z, rot: Math.PI, w, h: SCREEN_H, y: SCREEN_Y, side: "Janubiy devor" }); });
  side(nZ, WALL_Z, (i, z, w) => { SCREENS.push({ id: "W" + (i + 1), x: -WALL_X, z, rot: Math.PI / 2, w, h: SCREEN_H, y: SCREEN_Y, side: "G'arbiy devor" }); SCREENS.push({ id: "E" + (i + 1), x: WALL_X, z, rot: -Math.PI / 2, w, h: SCREEN_H, y: SCREEN_Y, side: "Sharqiy devor" }); });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) TOWERS.push({ x: sx * WALL_X, z: sz * WALL_Z });
  for (const sx of [-1, 1]) TOWERS.push({ x: sx * WALL_X, z: 0 });
  for (const sz of [-1, 1]) TOWERS.push({ x: 0, z: sz * WALL_Z });
  const BALLOONS = 32;

  const L = { AD_SPOTS, STREET_GAP, LOT, AVENUE, ROWS, LOTS, NAMES, LIMIT_X, LIMIT_Z, PLOTS, CROSSES, CROSS_X, MAJOR_X, HOUSE_OFFSET,
    WALL_X, WALL_Z, WALL_H, SCREEN_H, SCREENS, TOWERS, BALLOONS,
    streetZ, streetName, streetWidth, isBoulevard, lotX, neighbors, nearestCrossing, isCrossing,
    plotAt: i => PLOTS[i], address: p => `${streetName(p.s)}, ${p.num}-uy` };
  if (typeof module !== "undefined" && module.exports) module.exports = L; else root.CityLayout = L;
})(typeof self !== "undefined" ? self : this);
