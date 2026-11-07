"use strict";
const { CFG } = require("./config");

// Price of a single floor (floor 1 is always free).
function floorPrice(f) {
  if (f <= 1) return 0;
  const p = CFG.floorPrices;
  return p[Math.min(f - 2, p.length - 1)];
}
// Total price to own floors 1..n
function floorsTotal(n) {
  let s = 0;
  for (let f = 2; f <= n; f++) s += floorPrice(f);
  return s;
}
// What the user pays now.
//   floors       – wanted floors
//   unlocked     – floors already paid for this building (1 for a new one)
//   isNew        – building does not exist yet
//   ownedCount   – how many buildings the user already has
//   newYard      – a yard is being bought now
//   owner        – the bot owner builds for free
function quote({ floors, unlocked = 1, isNew, ownedCount, newYard, owner }) {
  if (owner) return { stars: 0, floorsCost: 0, buildingFee: 0, yardFee: 0, owner: true };
  const floorsCost = Math.max(0, floorsTotal(floors) - floorsTotal(Math.max(1, unlocked)));
  const buildingFee = isNew && ownedCount >= 1 ? CFG.extraBuilding : 0;
  const yardFee = newYard ? CFG.yardPrice : 0;
  return { stars: floorsCost + buildingFee + yardFee, floorsCost, buildingFee, yardFee };
}
function table() {
  const rows = [];
  for (let f = 1; f <= CFG.maxFloors; f++) rows.push({ floor: f, price: floorPrice(f), total: floorsTotal(f) });
  return rows;
}
module.exports = { floorPrice, floorsTotal, quote, table };
