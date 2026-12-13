'use strict';
// Live progress messages + live bot presence.
const { ActivityType } = require('discord.js');

const STEPS = ['🔎 Sniffing the source', '🗜️ Squishing pixels', '🔤 Reading text on the image'];
const IDLE = ['👀 lurking for spicy emojis', '🥷 ready to yoink', '✨ try /steal', '📦 try /stealserver', '✏️ /rename and /remove', '😴 waiting for drip'];
let jobs = 0;

const bar = (done, total) => {
  const n = total ? Math.round((done / total) * 10) : 0;
  return `\`${'█'.repeat(n)}${'░'.repeat(10 - n)}\` ${done}/${total}`;
};

const stepText = (now) => STEPS.map((s, n) => `${n < now ? '✅' : n === now ? '⏳' : '▫️'} ${n === now ? `**${s}…**` : s}`).join('\n')
  + `\n${bar(now, STEPS.length)}`;

const report = (i, now) => i.editReply({ content: stepText(now) }).catch(() => {});

async function track(fn) {
  jobs++;
  try { return await fn(); } finally { jobs--; }
}

function startPresence(client) {
  let last = '';
  let tick = 0;
  const update = () => {
    const text = jobs ? `🍳 cooking ${jobs} job${jobs > 1 ? 's' : ''} rn` : IDLE[Math.floor(tick / 4) % IDLE.length];
    tick++;
    if (text === last) return;
    last = text;
    client.user.setPresence({ activities: [{ name: 'status', state: text, type: ActivityType.Custom }], status: jobs ? 'dnd' : 'online' });
  };
  update();
  setInterval(update, 5000).unref();
}

module.exports = { report, stepText, bar, track, startPresence };
