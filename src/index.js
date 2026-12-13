'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline/promises');
const { execFileSync } = require('node:child_process');
const {
  Client, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits: Perm, StickerFormatType,
  SlashCommandBuilder, ContextMenuCommandBuilder, ApplicationCommandType, InteractionContextType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const media = require('./media');
const names = require('./names');
const manage = require('./manage');
const bulk = require('./bulk');
const status = require('./status');
const { canManage, ephemeral, guard, uniqueName, friendly } = require('./common');

const { UserError } = media;
const ENV = path.join(__dirname, '..', '.env');
const SESSION_TTL = 10 * 60 * 1000;
const sessions = new Map();
const cooldowns = new Map();

/* ---------- Setup ---------- */
function loadEnv() {
  if (!fs.existsSync(ENV)) return;
  for (const line of fs.readFileSync(ENV, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

async function firstRunSetup() {
  if (process.env.DISCORD_TOKEN) return;
  if (!process.stdin.isTTY) throw new Error('Set DISCORD_TOKEN in .env or environment.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const token = (await rl.question('Paste Discord bot token: ')).trim();
  rl.close();
  if (!token) throw new Error('Bot token is required.');
  process.env.DISCORD_TOKEN = token;
  fs.writeFileSync(ENV, `DISCORD_TOKEN=${token}\n`, { mode: 0o600 });
  console.log('Saved to .env');
}

const commands = [
  new SlashCommandBuilder().setName('steal').setDescription('Turn any image/GIF/link into a server emoji or sticker')
    .addAttachmentOption((o) => o.setName('image').setDescription('Upload an image, GIF or short video'))
    .addStringOption((o) => o.setName('link').setDescription('Any link, or paste a custom emoji'))
    .addStringOption((o) => o.setName('name').setDescription('Your own name (else text on the image is used)').setMaxLength(32))
    .setDefaultMemberPermissions(Perm.CreateGuildExpressions)
    .setContexts(InteractionContextType.Guild),
  bulk.command,
  manage.renameCommand,
  manage.removeCommand,
  new ContextMenuCommandBuilder().setName('Steal Emoji').setType(ApplicationCommandType.Message)
    .setDefaultMemberPermissions(Perm.CreateGuildExpressions)
    .setContexts(InteractionContextType.Guild),
];

/* ---------- Sources ---------- */
const emojiUrl = (animated, id) => `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'png'}?size=128`;

function parseLink(text) {
  const t = text.trim();
  const emoji = t.match(/<(a?):\w+:(\d{15,22})>/);
  if (emoji) return emojiUrl(emoji[1], emoji[2]);
  const url = t.match(/https?:\/\/[^\s<>|]+/i)?.[0];
  if (url) return url;
  if (/^[\w-]+(\.[\w-]+)+\/\S*$/.test(t)) return `https://${t}`;
  throw new UserError('Send a full link (https://…) or a custom emoji.');
}

function fromMessage(msg) {
  const found = [];
  for (const m of [msg, ...(msg.messageSnapshots?.values() ?? [])]) {
    for (const a of m.attachments?.values() ?? []) {
      if (/^(image|video)\//.test(a.contentType || '') || /\.(png|jpe?g|gif|webp|avif|mp4|webm|mov|bmp)$/i.test(a.name || '')) found.push(a.url);
    }
    for (const s of m.stickers?.values() ?? []) if (s.format !== StickerFormatType.Lottie) found.push(s.url);
    const content = m.content || '';
    for (const e of content.matchAll(/<(a?):\w+:(\d{15,22})>/g)) found.push(emojiUrl(e[1], e[2]));
    for (const u of content.replace(/<a?:\w+:\d+>/g, ' ').matchAll(/https?:\/\/[^\s<>|]+/g)) found.push(u[0].replace(/[).,!?'"\]]+$/, ''));
    for (const e of m.embeds ?? []) for (const u of [e.video?.url, e.image?.url, e.thumbnail?.url]) if (u) found.push(u);
  }
  return [...new Set(found)].slice(0, 5);
}

/* ---------- UI ---------- */
function view(id, s) {
  const b = (action, label, style) => new ButtonBuilder().setCustomId(`st:${action}:${id}`).setLabel(label).setStyle(style);
  return {
    content: `Name: \`${s.name}\` • ${s.emoji.animated ? 'animated' : 'static'} • ${Math.ceil(s.emoji.buf.length / 1024)} KB`
      + (s.note ? `\n-# ${s.note}` : ''),
    components: [new ActionRowBuilder().addComponents(
      b('emoji', 'Add Emoji', ButtonStyle.Success), b('sticker', 'Add Sticker', ButtonStyle.Primary),
      b('edit', 'Edit', ButtonStyle.Secondary), b('cancel', 'Cancel', ButtonStyle.Danger))],
  };
}

function saveSession(data) {
  const now = Date.now();
  for (const [k, v] of sessions) if (v.expires < now) sessions.delete(k);
  while (sessions.size >= 15) sessions.delete(sessions.keys().next().value);
  const id = crypto.randomBytes(8).toString('hex');
  sessions.set(id, { ...data, expires: now + SESSION_TTL });
  return id;
}

async function cook(i, links, ownName, original) {
  let src;
  let emoji;
  let link;
  let error;
  for (link of links) {
    try {
      await status.report(i, 0);
      src = await media.fetchMedia(link);
      await status.report(i, 1);
      emoji = await media.convert(src.buf, src.kind, 'emoji');
      break;
    } catch (e) { error = e; }
  }
  if (!emoji) throw error;

  // Priority: typed name > text on the image > original emoji/file name.
  let name = names.cleanName(ownName);
  let note;
  if (!name) {
    await status.report(i, 2);
    // Animated WebP cannot be read by ffmpeg, so use the converted GIF for it.
    name = src.kind === 'webp' && emoji.animated ? await names.readText(emoji.buf, emoji.ext) : await names.readText(src.buf, src.kind);
    if (!name) {
      name = names.cleanName(original) || names.nameFromLink(link) || 'emoji';
      note = 'No readable text on the image. Tap Edit to change the name.';
    }
  }
  return { src, emoji, name, note };
}

async function start(i, links, ownName, original) {
  guard(i);
  if (!links.length) throw new UserError('No image, GIF, emoji, sticker or link found.');
  const wait = (cooldowns.get(i.user.id) || 0) - Date.now();
  if (wait > 0) throw new UserError(`Chill, try again in ${Math.ceil(wait / 1000)}s.`);
  cooldowns.set(i.user.id, Date.now() + 5000);
  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const { src, emoji, name, note } = await status.track(() => cook(i, links, ownName, original));
  const session = { userId: i.user.id, guildId: i.guildId, src, emoji, name, note, busy: false };
  const id = saveSession(session);
  await i.editReply({ ...view(id, session), files: [{ attachment: emoji.buf, name: `preview.${emoji.ext}` }] });
}

async function add(i, id, s, type) {
  await i.deferUpdate();
  const reason = `Added by ${i.user.tag}`;
  const manager = type === 'emoji' ? i.guild.emojis : i.guild.stickers;
  const existing = await manager.fetch();
  const name = uniqueName(s.name, new Set(Array.from(existing.values(), (x) => (x.name || '').toLowerCase())), type === 'emoji' ? 32 : 30);
  let done;
  if (type === 'emoji') {
    const e = await manager.create({ attachment: s.emoji.buf, name, reason });
    done = { content: `✅ Added ${e} \`:${e.name}:\`` };
  } else {
    await i.editReply({ content: 'Making the sticker…', components: [] });
    const file = await status.track(() => media.convert(s.src.buf, s.src.kind, 'sticker'));
    await manager.create({ file: { attachment: file.buf, name: `sticker.${file.ext}` }, name, tags: '😂', description: name, reason });
    done = { content: `✅ Added sticker \`${name}\`` };
  }
  sessions.delete(id);
  await i.editReply({ ...done, components: [], attachments: [] });
}

async function onComponent(i) {
  const [prefix, action, id] = i.customId.split(':');
  if (prefix !== 'st') return;
  const s = sessions.get(id);
  if (!s || s.expires < Date.now()) return i.reply(ephemeral('This preview expired. Run /steal again.'));
  if (s.userId !== i.user.id || s.guildId !== i.guildId) return i.reply(ephemeral('This is not your preview.'));
  if (!canManage(i.memberPermissions)) return i.reply(ephemeral('You no longer have permission.'));

  if (action === 'modal') {
    const name = names.cleanName(i.fields.getTextInputValue('name'));
    if (!name) return i.reply(ephemeral('Use at least 2 letters, numbers or underscores.'));
    s.name = name;
    s.note = undefined;
    return i.update(view(id, s));
  }
  if (s.busy) return i.reply(ephemeral('Still working, one sec.'));
  if (action === 'edit') {
    const input = new TextInputBuilder().setCustomId('name').setLabel('Emoji name').setStyle(TextInputStyle.Short)
      .setMinLength(2).setMaxLength(32).setValue(s.name).setRequired(true);
    return i.showModal(new ModalBuilder().setCustomId(`st:modal:${id}`).setTitle('Edit name')
      .addComponents(new ActionRowBuilder().addComponents(input)));
  }
  if (action === 'cancel') {
    sessions.delete(id);
    return i.update({ content: 'Cancelled.', components: [], attachments: [] });
  }

  s.busy = true;
  try {
    if (action === 'emoji' || action === 'sticker') {
      try { await add(i, id, s, action); } catch (e) {
        if (!i.deferred) throw e;
        s.note = `❌ ${friendly(e)}`; // keep the preview so the user can retry
        await i.editReply(view(id, s));
      }
    }
  } finally { s.busy = false; }
}

async function onInteraction(i) {
  try {
    if (i.isAutocomplete()) {
      if (i.commandName === 'stealserver') await bulk.autocomplete(i);
      else if (['rename', 'remove'].includes(i.commandName)) await manage.autocomplete(i);
    } else if (i.isChatInputCommand() && ['rename', 'remove'].includes(i.commandName)) {
      await manage.onCommand(i);
    } else if (i.isChatInputCommand() && i.commandName === 'stealserver') {
      await bulk.onCommand(i);
    } else if (i.isChatInputCommand() && i.commandName === 'steal') {
      const file = i.options.getAttachment('image');
      const link = i.options.getString('link');
      if (!file && !link) throw new UserError('Add an image or a link.');
      const many = file ? [] : bulk.parseEmojis(link);
      if (many.length > 1) await bulk.openPasted(i, many);
      else await start(i, [file ? file.url : parseLink(link)], i.options.getString('name'), many[0]?.name);
    } else if (i.isMessageContextMenuCommand() && i.commandName === 'Steal Emoji') {
      const many = bulk.parseEmojis(i.targetMessage.content);
      if (many.length > 1) await bulk.openPasted(i, many);
      else await start(i, fromMessage(i.targetMessage), null, many[0]?.name || i.targetMessage.stickers?.first()?.name);
    } else if (i.customId?.startsWith('mg:')) {
      await manage.onComponent(i);
    } else if (i.customId?.startsWith('sv:')) {
      await bulk.onComponent(i);
    } else if (i.isButton() || (i.isModalSubmit() && i.isFromMessage())) {
      await onComponent(i);
    }
  } catch (e) {
    const content = `❌ ${friendly(e)}`;
    const send = i.deferred || i.replied ? i.editReply({ content, components: [] }) : i.reply(ephemeral(content));
    await send.catch((err) => console.error('Reply failed:', err.message));
  }
}

async function main() {
  loadEnv();
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch {
    throw new Error('ffmpeg not found. Termux: pkg install ffmpeg | Windows: winget install ffmpeg (then reopen the terminal)');
  }
  await firstRunSetup();
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: { parse: [] },
    // Emoji uploads can be limited for a very long time; fail instead of hanging.
    rest: { rejectOnRateLimit: (d) => (d.retryAfter ?? d.timeToReset) > 30000 },
  });
  client.on(Events.InteractionCreate, onInteraction);
  client.on(Events.Error, (e) => console.error('Client error:', e.message));
  client.once(Events.ClientReady, async (c) => {
    console.log(`Online as ${c.user.tag}`);
    status.startPresence(c);
    try {
      await c.application.commands.set(commands.map((x) => x.toJSON()));
      console.log('Commands registered.');
    } catch (e) { console.error('Command registration failed:', e.message); }
    const perms = Perm.CreateGuildExpressions | Perm.ManageGuildExpressions;
    console.log(`Invite: https://discord.com/oauth2/authorize?client_id=${c.user.id}&scope=bot+applications.commands&permissions=${perms}`);
  });
  try { await client.login(process.env.DISCORD_TOKEN); } catch (e) {
    throw new Error(`Login failed: ${e.message} (check internet; wrong token? delete .env and run again)`);
  }
}

process.on('unhandledRejection', (e) => console.error('Unhandled:', e));
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { onInteraction, parseLink, fromMessage, uniqueName, commands, sessions, cooldowns };
