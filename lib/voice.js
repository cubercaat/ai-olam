"use strict";
// Group voice room ("Shahar maydoni"), Telegram-voice-chat style.
// Audio goes peer-to-peer (WebRTC). Every listener connects to every speaker,
// so the stage is limited (STAGE_LIMIT). The server only relays signaling and
// keeps the room state: who is in, who is on stage, raised hands, mutes.
const { CFG } = require("./config");
const { broadcast, sendTo, isAdmin, isOnline, listeners } = require("./hub");
listeners.ban = uid => leave(uid);
const { Fail, senderInfo, muteLeft, setMute, isBanned } = require("./city");

const room = new Map();  // uid -> {uid, name, nick, admin, speaker, hand, mic, joinedAt}
const MAX_ROOM = +(process.env.VOICE_MAX || 60);

function view() {
  return {
    stageLimit: CFG.stageLimit, openStage: CFG.openStage,
    people: [...room.values()].map(p => ({ ...p, mutedUntil: muteLeft(p.uid) })),
  };
}
const push = () => broadcast("voice", view());
const speakers = () => [...room.values()].filter(p => p.speaker).length;

function join(uid) {
  if (isBanned(uid)) throw new Fail("banned");
  if (!room.has(uid)) {
    if (room.size >= MAX_ROOM) throw new Fail("room_full");
    const me = senderInfo(uid);
    room.set(uid, { uid, name: me.name, nick: me.nick, home: me.home, admin: me.admin, speaker: me.admin && speakers() < CFG.stageLimit, hand: false, mic: false, joinedAt: Date.now() });
    push();
  }
  return { iceServers: CFG.iceServers, state: view() };
}
function leave(uid) { if (room.delete(uid)) push(); }

function hand(uid, up) {
  const p = room.get(uid); if (!p) throw new Fail("not_in_room");
  if (muteLeft(uid)) throw new Fail("muted", { until: muteLeft(uid) });
  if (up && (CFG.openStage || p.admin)) {
    if (speakers() >= CFG.stageLimit) throw new Fail("stage_full");
    p.speaker = true; p.hand = false;
  } else p.hand = !!up && !p.speaker;
  push();
}
function mic(uid, on) {
  const p = room.get(uid); if (!p) throw new Fail("not_in_room");
  if (on && (!p.speaker || muteLeft(uid))) throw new Fail("muted", { until: muteLeft(uid) });
  p.mic = !!on; push();
}
function stage(adminId, uid, on) {
  if (!isAdmin(adminId)) throw new Fail("forbidden");
  const p = room.get(uid); if (!p) throw new Fail("not_in_room");
  if (on && !p.speaker && speakers() >= CFG.stageLimit) throw new Fail("stage_full");
  p.speaker = !!on; p.hand = false; if (!on) p.mic = false;
  push();
}
function mute(adminId, uid, minutes) {
  const until = setMute(adminId, uid, minutes);
  const p = room.get(uid);
  if (p && until) { p.speaker = false; p.mic = false; p.hand = false; }
  sendTo(uid, "muted", { until });
  push();
  return until;
}
function stepDown(uid) { const p = room.get(uid); if (p) { p.speaker = false; p.mic = false; p.hand = false; push(); } }

// Relay one WebRTC signaling message (offer / answer / ice) to another participant.
function signal(from, to, data) {
  if (!room.has(from) || !room.has(+to)) throw new Fail("not_in_room");
  const json = JSON.stringify(data || {});
  if (json.length > 20000) throw new Fail("too_big");
  sendTo(+to, "signal", { from, data });
}

// Drop people whose app has been closed for a while.
listeners.disconnect.push(uid => setTimeout(() => { if (!isOnline(uid)) leave(uid); }, 15000));
// Lift expired mutes in the room view.
setInterval(() => { if ([...room.values()].length) push(); }, 60000).unref();

module.exports = { join, leave, hand, mic, stage, mute, stepDown, signal, view };
