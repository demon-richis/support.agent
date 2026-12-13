'use strict';
const { MessageFlags, PermissionFlagsBits: Perm } = require('discord.js');
const { UserError } = require('./media');

const canManage = (perms) => Boolean(perms?.any([Perm.CreateGuildExpressions, Perm.ManageGuildExpressions]));
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });
const isRateLimit = (e) => String(e?.name).startsWith('RateLimitError');

function guard(i) {
  if (!i.inCachedGuild()) throw new UserError('Use this inside a server where the bot is added.');
  if (!canManage(i.memberPermissions)) throw new UserError('You need the **Create Expressions** permission.');
  if (!canManage(i.appPermissions)) throw new UserError('Give me the **Create Expressions** permission first.');
}

function uniqueName(base, taken, max) {
  let name = base.slice(0, max);
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, max - String(n).length - 1)}_${n}`;
  return name;
}

function friendly(e) {
  if (e instanceof UserError) return e.message;
  const codes = {
    30008: 'Emoji slots are full.', 30018: 'Animated emoji slots are full.', 30039: 'Sticker slots are full.',
    50013: 'I am missing the Create Expressions permission.', 50045: 'Discord says the file is too big.',
    50046: 'Discord rejected this file.', 40005: 'Discord says the file is too big.',
  };
  if (codes[e.code]) return codes[e.code];
  if (isRateLimit(e)) return 'Discord is rate limiting uploads. Try again later.';
  console.error(e);
  return 'Something broke. Check the bot console.';
}

module.exports = { canManage, ephemeral, guard, uniqueName, friendly, isRateLimit };
