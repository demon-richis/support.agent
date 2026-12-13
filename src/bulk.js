'use strict';
// Steal many emojis: from another server, or many pasted emojis.
const crypto = require('node:crypto');
const {
  MessageFlags, SlashCommandBuilder, PermissionFlagsBits: Perm, InteractionContextType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const media = require('./media');
const names = require('./names');
const status = require('./status');
const { canManage, ephemeral, guard, uniqueName, friendly, isRateLimit } = require('./common');

const { UserError } = media;
const PAGE = 25;
const MAX_RUN = 50;
const TTL = 14 * 60 * 1000; // interaction tokens die after 15 min
const picks = new Map();
const busyGuilds = new Set();

const command = new SlashCommandBuilder().setName('stealserver').setDescription('Steal emojis from another server')
  .addStringOption((o) => o.setName('server').setDescription('Pick a server, or paste server ID / invite link').setRequired(true).setAutocomplete(true))
  .addStringOption((o) => o.setName('search').setDescription('Only emojis whose name contains this'))
  .setDefaultMemberPermissions(Perm.CreateGuildExpressions)
  .setContexts(InteractionContextType.Guild);

function parseEmojis(text) {
  const map = new Map();
  for (const m of String(text || '').matchAll(/<(a?):(\w{2,32}):(\d{15,22})>/g)) map.set(m[3], { id: m[3], name: m[2], animated: Boolean(m[1]) });
  return [...map.values()];
}

async function isMember(guild, userId) {
  return Boolean(await guild.members.fetch(userId).catch(() => null));
}

async function autocomplete(i) {
  const typed = i.options.getFocused().toLowerCase();
  const guilds = [...i.client.guilds.cache.values()]
    .filter((g) => g.id !== i.guildId && g.name.toLowerCase().includes(typed)).slice(0, 25);
  const found = [];
  const checks = guilds.map(async (g) => { if (await isMember(g, i.user.id)) found.push({ name: g.name.slice(0, 100), value: g.id }); });
  await Promise.race([Promise.all(checks), new Promise((r) => setTimeout(r, 2000).unref())]);
  await i.respond(found.slice(0, 25)).catch(() => {});
}

// Bot is in the server: user must be in it too. Otherwise only public (Discoverable) servers work.
async function loadServer(client, userId, value) {
  let id = value.trim();
  const invite = id.match(/(?:discord\.gg|discord(?:app)?\.com\/invite)\/([\w-]+)/i)?.[1];
  if (invite) id = (await client.fetchInvite(invite).catch(() => null))?.guild?.id || '';
  if (!/^\d{15,22}$/.test(id)) throw new UserError('Pick a server from the list, or paste a server ID / invite link.');
  const guild = client.guilds.cache.get(id);
  let source = guild;
  if (guild) {
    if (!(await isMember(guild, userId))) throw new UserError('You need to be in that server too.');
  } else {
    source = await client.fetchGuildPreview(id).catch(() => null);
    if (!source) throw new UserError('I can’t see that server. Add me there too (private server), or just paste its emojis into /steal.');
  }
  const list = guild ? await guild.emojis.fetch() : source.emojis;
  return { title: source.name, items: Array.from(list.values(), (e) => ({ id: e.id, name: e.name, animated: Boolean(e.animated) })) };
}

const pageItems = (s) => s.items.slice(s.page * PAGE, (s.page + 1) * PAGE);
const chosen = (s) => (s.selected.size ? s.items.filter((e) => s.selected.has(e.id)) : pageItems(s)).slice(0, MAX_RUN);

function view(id, s) {
  const pages = Math.ceil(s.items.length / PAGE);
  const list = pageItems(s);
  const b = (action, label, style, off = false) => new ButtonBuilder().setCustomId(`sv:${action}:${id}`).setLabel(label).setStyle(style).setDisabled(off);
  const menu = new StringSelectMenuBuilder().setCustomId(`sv:select:${id}`).setPlaceholder('Pick emojis (none = whole page)')
    .setMinValues(0).setMaxValues(list.length)
    .addOptions(list.map((e) => ({ label: e.name.slice(0, 100), value: e.id, description: e.animated ? 'animated' : 'static', default: s.selected.has(e.id) })));
  return {
    content: `📦 **${s.title}**: ${s.items.length} emojis • page ${s.page + 1}/${pages}\nPicked: ${s.selected.size || 'whole page'} (max ${MAX_RUN} per run) • Text names: ${s.textNames ? 'ON 🔤' : 'OFF'}`,
    components: [
      new ActionRowBuilder().addComponents(menu),
      new ActionRowBuilder().addComponents(
        b('go', `Steal ${chosen(s).length}`, ButtonStyle.Success), b('text', 'Text names', s.textNames ? ButtonStyle.Primary : ButtonStyle.Secondary),
        b('prev', '◀', ButtonStyle.Secondary, s.page === 0), b('next', '▶', ButtonStyle.Secondary, s.page >= pages - 1),
        b('cancel', 'Cancel', ButtonStyle.Danger)),
    ],
  };
}

// The interaction must already be deferred.
async function show(i, title, items) {
  if (!items.length) throw new UserError('No emojis found there.');
  for (const [k, v] of picks) if (v.expires < Date.now()) picks.delete(k);
  const id = crypto.randomBytes(8).toString('hex');
  const s = { userId: i.user.id, guildId: i.guildId, title, items, page: 0, selected: new Set(), textNames: false, running: false, stop: false, expires: Date.now() + TTL };
  picks.set(id, s);
  await i.editReply(view(id, s));
}

async function openPasted(i, items) {
  guard(i);
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await show(i, 'Pasted emojis', items);
}

async function onCommand(i) {
  guard(i);
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await i.editReply('🕵️ Sneaking into that server…');
  const { title, items } = await loadServer(i.client, i.user.id, i.options.getString('server'));
  const search = (i.options.getString('search') || '').toLowerCase();
  await show(i, title, items.filter((e) => e.name.toLowerCase().includes(search)));
}

async function grab(emoji, textNames) {
  const { body } = await media.download(`https://cdn.discordapp.com/emojis/${emoji.id}.${emoji.animated ? 'gif' : 'png'}?size=128`);
  const kind = media.sniff(body);
  if (!kind) throw new UserError('Broken emoji file.');
  // Upload untouched when it already fits, so quality is not lost.
  const file = ['png', 'gif'].includes(kind) && body.length <= media.LIMITS.emoji
    ? { buf: body, ext: kind } : await media.convert(body, kind, 'emoji');
  // Keep the original name when the emoji has no readable text.
  const name = (textNames && await names.readText(file.buf, file.ext)) || emoji.name;
  return { file, name };
}

async function run(i, id, s) {
  const targets = chosen(s);
  const stopRow = [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`sv:stop:${id}`).setLabel('Stop').setStyle(ButtonStyle.Danger))];
  const added = [];
  const full = new Set();
  let failed = 0;
  let skipped = 0;
  let why = '';
  let done = 0;
  let lastEdit = 0;
  const progress = async (label, force) => {
    if (!force && Date.now() - lastEdit < 1500) return;
    lastEdit = Date.now();
    await i.editReply({ content: `🥷 **Yoinking…** ${label}\n${status.bar(done, targets.length)}\n✅ ${added.length}  ❌ ${failed}  ⏭️ ${skipped}`, components: stopRow }).catch(() => {});
  };
  await progress('warming up', true);
  const taken = new Set(Array.from((await i.guild.emojis.fetch()).values(), (e) => (e.name || '').toLowerCase()));
  for (const emoji of targets) {
    if (s.stop) { why = 'Stopped by you.'; break; }
    if (Date.now() > s.expires) { why = 'Time limit hit, run it again for the rest.'; break; }
    if (full.has(emoji.animated)) { skipped++; done++; continue; }
    await progress(`\`:${emoji.name}:\``);
    try {
      const { file, name } = await grab(emoji, s.textNames);
      const created = await i.guild.emojis.create({ attachment: file.buf, name: uniqueName(name, taken, 32), reason: `Stolen by ${i.user.tag}` });
      taken.add(created.name.toLowerCase());
      added.push(String(created));
    } catch (e) {
      if (e.code === 30008 || e.code === 30018) { full.add(emoji.animated); why = friendly(e); skipped++; }
      else if (isRateLimit(e) || e.code === 50013) { why = friendly(e); break; }
      else { failed++; why = friendly(e); }
    }
    done++;
  }
  let content = `${added.length ? '🎉 **Heist complete!**' : '💀 **Heist flopped.**'} ✅ ${added.length}  ❌ ${failed}  ⏭️ ${targets.length - added.length - failed}`;
  if (why) content += `\n-# ${why}`;
  for (const e of added) if (content.length + e.length < 1900) content += ` ${e}`;
  await i.editReply({ content, components: [] }).catch((e) => console.error('Summary failed:', e.message));
}

async function onComponent(i) {
  const [, action, id] = i.customId.split(':');
  const s = picks.get(id);
  if (!s || s.expires < Date.now()) return i.reply(ephemeral('This picker expired. Run the command again.'));
  if (s.userId !== i.user.id || s.guildId !== i.guildId) return i.reply(ephemeral('This is not your picker.'));
  if (!canManage(i.memberPermissions)) return i.reply(ephemeral('You no longer have permission.'));
  if (action === 'stop') { s.stop = true; return i.deferUpdate(); }
  if (s.running) return i.reply(ephemeral('Already running.'));
  if (action === 'cancel') { picks.delete(id); return i.update({ content: 'Cancelled.', components: [] }); }
  if (action === 'go') {
    if (busyGuilds.has(i.guildId)) return i.reply(ephemeral('Another heist is running in this server. Wait a bit.'));
    s.running = true;
    busyGuilds.add(i.guildId);
    try {
      await i.deferUpdate();
      await status.track(() => run(i, id, s));
    } finally {
      busyGuilds.delete(i.guildId);
      picks.delete(id);
    }
    return;
  }
  if (action === 'select') {
    for (const e of pageItems(s)) s.selected.delete(e.id);
    for (const v of i.values) s.selected.add(v);
  } else if (action === 'text') s.textNames = !s.textNames;
  else if (action === 'next') s.page = Math.min(s.page + 1, Math.ceil(s.items.length / PAGE) - 1);
  else if (action === 'prev') s.page = Math.max(s.page - 1, 0);
  return i.update(view(id, s));
}

module.exports = { command, parseEmojis, autocomplete, onCommand, onComponent, openPasted, loadServer, picks };
