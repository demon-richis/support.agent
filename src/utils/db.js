const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');
const dir = path.join(__dirname, '../../data');
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'agent.db'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS usage(user_id TEXT NOT NULL, month TEXT NOT NULL, day TEXT NOT NULL, tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id,month,day));
CREATE TABLE IF NOT EXISTS notes(user_id TEXT NOT NULL, note_id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS history(user_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
const dateParts = () => { const d = new Date(); return { month: d.toISOString().slice(0,7), day: d.toISOString().slice(0,10) }; };
module.exports = {
 db,
 usage(userId) { const p=dateParts(); return {today:db.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE user_id=? AND day=?').get(userId,p.day).n, month:db.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE user_id=? AND month=?').get(userId,p.month).n, globalMonth:db.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE month=?').get(p.month).n}; },
 addUsage(userId,tokens) { if(!tokens) return; const p=dateParts(); db.prepare('INSERT INTO usage(user_id,month,day,tokens) VALUES(?,?,?,?) ON CONFLICT(user_id,month,day) DO UPDATE SET tokens=tokens+excluded.tokens').run(userId,p.month,p.day,tokens); },
 notes(userId) { return db.prepare('SELECT note_id,note,created_at FROM notes WHERE user_id=? ORDER BY note_id').all(userId); },
 saveNote(userId,note) { return db.prepare('INSERT INTO notes(user_id,note) VALUES(?,?)').run(userId,note).lastInsertRowid; },
 forgetNote(userId,id) { return id ? db.prepare('DELETE FROM notes WHERE user_id=? AND note_id=?').run(userId,id).changes : db.prepare('DELETE FROM notes WHERE user_id=?').run(userId).changes; },
 getHistory(userId) { return db.prepare('SELECT role,content FROM history WHERE user_id=? ORDER BY rowid DESC LIMIT 16').all(userId).reverse(); },
 addHistory(userId,role,content) { db.prepare('INSERT INTO history(user_id,role,content) VALUES(?,?,?)').run(userId,role,String(content).slice(0,10000)); db.prepare('DELETE FROM history WHERE user_id=? AND rowid NOT IN (SELECT rowid FROM history WHERE user_id=? ORDER BY rowid DESC LIMIT 16)').run(userId,userId); },
 clearHistory(userId) { db.prepare('DELETE FROM history WHERE user_id=?').run(userId); }
};
