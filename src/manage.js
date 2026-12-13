'use strict';
// /rename and /remove for server emojis and stickers.
const {
  SlashCommandBuilder, PermissionFlagsBits: Perm, InteractionContextType, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { UserError } = require('./media');
const { cleanName } = require('./names');
const { ephemeral, friendly } = require('./common');

const base = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description)
  .addStringOption((o) => o.setName('target').setDescription('Emoji or sticker').setRequired(true).setAutocomplete(true))
  .setDefaultMemberPermissions(Perm.ManageGuildExpressions)
  .setContexts(InteractionContextType.Guild);

const renameCommand = base('rename', 'Rename a server emoji or sticker')
  .addStringOption((o) => o.setName('name').setDescription('New name').setRequired(true).setMinLength(2).setMaxLength(32));
const removeCommand = base('remove', 'Delete a server emoji or sticker');

function guard(i) {
  if (!i.inCachedGuild()) throw new UserError('Use this inside a server.');
  if (!i.memberPermissions?.has(Perm.ManageGuildExpressions)) throw new UserError('You need the **Manage Expressions** permission.');
  if (!i.appPermissions?.has(Perm.ManageGuildExpressions)) throw new UserError('Give me the **Manage Expressions** permission first.');
}

const manager = (guild, type) => (type === 'e' ? guild.emojis : guild.stickers);
const label = (type, item) => (type === 'e' ? `emoji :${item.name}:` : `sticker ${item.name}`);

async function listAll(guild) {
  const [emojis, stickers] = await Promise.all([guild.emojis.fetch(), guild.stickers.fetch()]);
  return [...Array.from(emojis.values(), (item) => ({ type: 'e', item })), ...Array.from(stickers.values(), (item) => ({ type: 's', item }))];
}

async function autocomplete(i) {
  if (!i.inCachedGuild()) return;
  const typed = i.options.getFocused().toLowerCase().replace(/:/g, '');
  const all = await listAll(i.guild).catch(() => []);
  const list = all.filter((x) => (x.item.name || '').toLowerCase().includes(typed)).slice(0, 25);
  await i.respond(list.map((x) => ({ name: label(x.type, x.item).slice(0, 100), value: `${x.type}:${x.item.id}` }))).catch(() => {});
}

// Accepts the autocomplete value, a pasted custom emoji, or an exact name.
async function find(guild, value) {
  const all = await listAll(guild);
  const text = value.trim();
  const picked = text.match(/^([es]):(\d+)$/);
  const pasted = text.match(/^<a?:\w+:(\d+)>$/);
  const plain = text.replace(/:/g, '').toLowerCase();
  const found = all.find((x) => (picked ? x.type === picked[1] && x.item.id === picked[2]
    : pasted ? x.item.id === pasted[1] : (x.item.name || '').toLowerCase() === plain));
  if (!found) throw new UserError('I could not find that in this server. Pick one from the list.');
  return found;
}

async function onCommand(i) {
  guard(i);
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const { type, item } = await find(i.guild, i.options.getString('target'));
  if (i.commandName === 'rename') {
    const name = cleanName(i.options.getString('name'), type === 'e' ? 32 : 30);
    if (!name) throw new UserError('Use at least 2 letters, numbers or underscores.');
    const old = item.name;
    await manager(i.guild, type).edit(item.id, { name, reason: `Renamed by ${i.user.tag}` });
    return i.editReply(`✏️ Renamed \`${old}\` → \`${name}\``);
  }
  const button = (action, text, style) => new ButtonBuilder().setCustomId(`mg:${action}:${type}:${item.id}:${i.user.id}`).setLabel(text).setStyle(style);
  return i.editReply({
    content: `Delete ${label(type, item)}? This cannot be undone.`,
    components: [new ActionRowBuilder().addComponents(button('del', 'Yes, delete', ButtonStyle.Danger), button('no', 'Cancel', ButtonStyle.Secondary))],
  });
}

async function onComponent(i) {
  const [, action, type, id, userId] = i.customId.split(':');
  if (userId !== i.user.id) return i.reply(ephemeral('This is not your button.'));
  if (action === 'no') return i.update({ content: 'Cancelled.', components: [] });
  guard(i);
  await i.deferUpdate();
  let content = '🗑️ Deleted.';
  try { await manager(i.guild, type).delete(id, `Removed by ${i.user.tag}`); } catch (e) {
    content = `❌ ${e.code === 10014 || e.code === 10060 ? 'It is already gone.' : friendly(e)}`;
  }
  return i.editReply({ content, components: [] });
}

module.exports = { renameCommand, removeCommand, autocomplete, onCommand, onComponent };
