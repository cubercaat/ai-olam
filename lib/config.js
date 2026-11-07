"use strict";
// All settings come from environment variables (see README / .env.example).
const list = v => String(v || "").split(",").map(s => s.trim()).filter(Boolean);

const CFG = {
  token: process.env.BOT_TOKEN || "",
  publicUrl: (process.env.PUBLIC_URL || "").replace(/\/$/, ""),
  port: +process.env.PORT || 3000,
  dev: process.env.DEV === "1",

  ownerIg: process.env.OWNER_IG || "zafarx",
  ownerContact: process.env.OWNER_CONTACT || "@zafarx",
  // What every crossroads ad pillar shows until the owner puts something else there
  defaultAd: { text: process.env.DEFAULT_AD_TEXT || "CHORRAHA", sub: process.env.DEFAULT_AD_SUB || "Ilovani yuklab oling", link: process.env.DEFAULT_AD_LINK || "" },          // shown on empty wall screens: "reklama uchun"
  ownerId: +process.env.OWNER_ID || 0,                          // bot owner: everything free, unlimited, no follow needed
  adminIds: [...new Set([...list(process.env.ADMIN_IDS).map(Number), +process.env.OWNER_ID || 0].filter(Boolean))],
  adminChatId: process.env.ADMIN_CHAT_ID || "",                 // where Stars-shop checks go (group or admin id)

  // Building prices (Telegram Stars)
  // FLOOR_PRICES: price of floor 2, 3, 4, ... ; the last value repeats for every higher floor
  floorPrices: list(process.env.FLOOR_PRICES || "10,10,10,10,20").map(Number),
  extraBuilding: +(process.env.EXTRA_BUILDING_PRICE || 50),    // 2nd, 3rd ... building
  maxFloors: +(process.env.MAX_FLOORS || 50),
  plotCount: +process.env.PLOT_COUNT || require("../public/layout.js").PLOTS.length,
  maxBuildingsPerUser: +(process.env.MAX_BUILDINGS_PER_USER || 0),  // 0 = unlimited
  yardPrice: +(process.env.YARD_PRICE || 30),                   // yard on the empty lot next door
  adMinFloors: +(process.env.AD_MIN_FLOORS || 10),              // rooftop flag with an ad from this height
  maxBillboards: +(process.env.MAX_BILLBOARDS || 30),
  // Hot-air balloon ads: hours:stars
  balloonPrices: list(process.env.BALLOON_PRICES || "1:20,12:100,24:150").map(p => { const [hours, stars] = p.split(":").map(Number); return { hours, stars }; }).filter(p => p.hours > 0 && p.stars > 0),

  // Referrals: stars for each invited friend who opens the Mini App and builds a house (admin panel can change it)
  refReward: +(process.env.REF_REWARD || 2),
  refMinWithdraw: +(process.env.REF_MIN_WITHDRAW || 50),       // Telegram sends Stars from 50

  // Voice room
  stageLimit: +(process.env.STAGE_LIMIT || 6),
  openStage: process.env.OPEN_STAGE === "1",                    // 1 = anyone can speak without raising a hand
  iceServers: (() => {
    const s = [{ urls: "stun:stun.l.google.com:19302" }];
    if (process.env.TURN_URL) s.push({ urls: process.env.TURN_URL, username: process.env.TURN_USER || "", credential: process.env.TURN_PASS || "" });
    return s;
  })(),

  // Stars shop (bot)
  starsPackages: list(process.env.STARS_PACKAGES || "50:12000,100:23000,250:56000,500:110000,1000:215000")
    .map(p => { const [stars, som] = p.split(":").map(Number); return { stars, som }; })
    .filter(p => p.stars > 0 && p.som > 0),
  payCard: process.env.PAY_CARD || "",
  payCardHolder: process.env.PAY_CARD_HOLDER || "",
  starsProvider: process.env.STARS_PROVIDER || "manual",        // manual | http
  starsApiUrl: process.env.STARS_API_URL || "",
  starsApiKey: process.env.STARS_API_KEY || "",
};

const BUILDING_KINDS = {
  uy:          { name: "Uy",              biz: false },
  honadon:     { name: "Ko'p qavatli uy", biz: false },
  magazin:     { name: "Do'kon",          biz: true },
  supermarket: { name: "Supermarket",     biz: true },
  barbershop:  { name: "Sartaroshxona",   biz: true },
  kafe:        { name: "Kafe",            biz: true },
  gameclub:    { name: "Game club",       biz: true },
  ofis:        { name: "Ofis",            biz: true },
};
const HOUSE_STYLES = ["kulba", "gumbaz", "minora", "zamonaviy"];
const DECORS = ["daraxt", "chiroq", "bayroq", "hovuz"];
const YARD_ITEMS = ["basseyn", "favvora", "bog", "bolalar", "shiypon", "mashina", "gulzor", "mangal"];

module.exports = { CFG, BUILDING_KINDS, HOUSE_STYLES, DECORS, YARD_ITEMS };
