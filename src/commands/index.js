const commands=['agent','agent-reset','agent-usage','agent-model'].map(name=>require(`./${name}`).toJSON());
async function register(client){const {REST,Routes}=require('discord.js');const rest=new REST({version:'10'}).setToken(process.env.DISCORD_TOKEN);await rest.put(Routes.applicationCommands(process.env.CLIENT_ID),{body:commands});}
module.exports={commands,register};
