const { PermissionFlagsBits } = require('discord.js');
const ids = s => (s || '').split(',').map(x=>x.trim()).filter(Boolean);
function isAllowed(member,userId) { if (member?.guild?.ownerId === userId) return true; const users=ids(process.env.ALLOWED_USER_IDS), roles=ids(process.env.ALLOWED_ROLE_IDS); return users.includes(userId) || Boolean(member?.roles?.cache?.some(r=>roles.includes(r.id))); }
function requirePermission(member, permission) { if(!member?.permissions?.has(PermissionFlagsBits[permission])) throw new Error(`You need the ${permission} permission to perform this action.`); }
function requireBotPermission(guild, permission) { const me=guild.members.me; if(!me?.permissions?.has(PermissionFlagsBits[permission])) throw new Error(`The bot is missing ${permission}.`); }
module.exports={isAllowed,requirePermission,requireBotPermission};
