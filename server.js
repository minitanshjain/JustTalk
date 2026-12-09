require("dotenv").config();
const path = require("path");
const fs = require("fs");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const Database = require("better-sqlite3");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Set JWT_SECRET to a random secret at least 32 characters long.");
  process.exit(1);
}
const DATA_DIR = path.resolve(process.env.DATA_DIR || "./data");
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, "uploads"));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(process.env.DB_PATH || path.join(DATA_DIR, "justtalk.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL COLLATE NOCASE UNIQUE,
 email TEXT NOT NULL COLLATE NOCASE UNIQUE,
 password_hash TEXT NOT NULL,
 display_name TEXT NOT NULL,
 bio TEXT DEFAULT '',
 avatar TEXT DEFAULT '',
 status TEXT DEFAULT 'online',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS conversations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 kind TEXT NOT NULL DEFAULT 'dm',
 title TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS conversation_members (
 conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(conversation_id,user_id)
);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 content TEXT NOT NULL,
 attachment TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 edited_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id,id);
CREATE TABLE IF NOT EXISTS friend_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(from_user,to_user)
);
`);

const app = express();
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/uploads", express.static(UPLOAD_DIR, { dotfiles: "deny", index: false }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CORS_ORIGIN || true, credentials: true } });
const online = new Map();

function tokenFor(user) {
  return jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: "7d" });
}
function publicUser(row) {
  return { id: row.id, username: row.username, display_name: row.display_name, bio: row.bio || "", avatar: row.avatar || "", status: online.has(row.id) ? "online" : (row.status || "offline") };
}
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : req.cookies?.token;
  if (!token) return res.status(401).json({ error: "Please sign in." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Your session expired. Please sign in again." });
  }
}
function isMember(conversationId, userId) {
  return !!db.prepare("SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=?").get(conversationId, userId);
}
function conversationForPair(a, b) {
  return db.prepare(`
    SELECT c.id FROM conversations c
    JOIN conversation_members m1 ON m1.conversation_id=c.id AND m1.user_id=?
    JOIN conversation_members m2 ON m2.conversation_id=c.id AND m2.user_id=?
    WHERE c.kind='dm'
    AND (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id=c.id)=2
    LIMIT 1
  `).get(a, b);
}
function messageRow(row) {
  return { id: row.id, conversation_id: row.conversation_id, user_id: row.user_id, content: row.content, attachment: row.attachment || "", created_at: row.created_at, edited_at: row.edited_at, author: publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(row.user_id)) };
}

app.get("/api/health", (_req, res) => res.json({ ok: true, app: "JustTalk", time: new Date().toISOString() }));

app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: "Username must be 3–20 characters using letters, numbers or underscores." });
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address." });
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: "Password must be at least 8 characters." });
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare("INSERT INTO users(username,email,password_hash,display_name) VALUES(?,?,?,?)").run(username, email, hash, username);
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(info.lastInsertRowid);
    res.status(201).json({ token: tokenFor(user), user: publicUser(user) });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ error: "That username or email is already registered." });
    console.error(e); res.status(500).json({ error: "Could not create your account." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const identity = String(req.body.identity || req.body.email || req.body.username || "").trim();
  const password = String(req.body.password || "");
  const user = db.prepare("SELECT * FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE").get(identity, identity);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: "Incorrect username/email or password." });
  res.json({ token: tokenFor(user), user: publicUser(user) });
});
app.get("/api/auth/me", auth, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id);
  if (!user) return res.status(401).json({ error: "Account not found." });
  res.json({ user: publicUser(user) });
});
app.post("/api/auth/logout", auth, (_req, res) => res.json({ ok: true }));

app.get("/api/users/search", auth, (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 40);
  if (!q) return res.json([]);
  const rows = db.prepare("SELECT * FROM users WHERE id<>? AND (username LIKE ? OR display_name LIKE ?) ORDER BY username LIMIT 20").all(req.user.id, `%${q}%`, `%${q}%`);
  res.json(rows.map(publicUser));
});
app.patch("/api/users/me", auth, (req, res) => {
  const display = String(req.body.display_name || "").trim().slice(0, 32);
  const bio = String(req.body.bio || "").trim().slice(0, 160);
  db.prepare("UPDATE users SET display_name=?,bio=? WHERE id=?").run(display || req.user.username, bio, req.user.id);
  res.json({ user: publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id)) });
});

app.get("/api/conversations", auth, (req, res) => {
  const rows = db.prepare(`
    SELECT c.id,c.kind,c.title,c.created_at,
      (SELECT MAX(m.id) FROM messages m WHERE m.conversation_id=c.id) AS last_message_id
    FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id
    WHERE cm.user_id=? ORDER BY COALESCE(last_message_id,0) DESC,c.id DESC
  `).all(req.user.id);
  res.json(rows.map(c => {
    const members = db.prepare("SELECT u.* FROM users u JOIN conversation_members cm ON cm.user_id=u.id WHERE cm.conversation_id=?").all(c.id);
    const last = c.last_message_id ? db.prepare("SELECT * FROM messages WHERE id=?").get(c.last_message_id) : null;
    return { ...c, members: members.map(publicUser), last_message: last ? messageRow(last) : null };
  }));
});
app.post("/api/conversations", auth, (req, res) => {
  const otherId = Number(req.body.user_id);
  if (!Number.isInteger(otherId) || otherId === req.user.id || !db.prepare("SELECT 1 FROM users WHERE id=?").get(otherId)) return res.status(400).json({ error: "Choose a valid user." });
  let conversation = conversationForPair(req.user.id, otherId);
  if (!conversation) {
    const create = db.transaction(() => {
      const result = db.prepare("INSERT INTO conversations(kind) VALUES('dm')").run();
      const id = Number(result.lastInsertRowid);
      const add = db.prepare("INSERT INTO conversation_members(conversation_id,user_id) VALUES(?,?)");
      add.run(id, req.user.id); add.run(id, otherId);
      return id;
    });
    conversation = { id: create() };
  }
  res.json({ id: conversation.id });
});
app.get("/api/conversations/:id/messages", auth, (req, res) => {
  const id = Number(req.params.id);
  if (!isMember(id, req.user.id)) return res.status(403).json({ error: "You are not in this conversation." });
  const before = Number(req.query.before || Number.MAX_SAFE_INTEGER);
  const rows = db.prepare("SELECT * FROM messages WHERE conversation_id=? AND id<? ORDER BY id DESC LIMIT 60").all(id, before).reverse();
  res.json(rows.map(messageRow));
});
app.post("/api/conversations/:id/messages", auth, (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body.content || "").trim().slice(0, 4000);
  if (!isMember(id, req.user.id)) return res.status(403).json({ error: "You are not in this conversation." });
  if (!content) return res.status(400).json({ error: "Write a message first." });
  const result = db.prepare("INSERT INTO messages(conversation_id,user_id,content) VALUES(?,?,?)").run(id, req.user.id, content);
  const msg = messageRow(db.prepare("SELECT * FROM messages WHERE id=?").get(result.lastInsertRowid));
  io.to("conversation:" + id).emit("new_message", msg);
  res.status(201).json(msg);
});
app.patch("/api/messages/:id", auth, (req, res) => {
  const row = db.prepare("SELECT * FROM messages WHERE id=?").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Message not found." });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: "You can only edit your own messages." });
  const content = String(req.body.content || "").trim().slice(0, 4000);
  if (!content) return res.status(400).json({ error: "Message cannot be empty." });
  db.prepare("UPDATE messages SET content=?,edited_at=CURRENT_TIMESTAMP WHERE id=?").run(content, row.id);
  const updated = messageRow(db.prepare("SELECT * FROM messages WHERE id=?").get(row.id));
  io.to("conversation:" + row.conversation_id).emit("message_updated", updated);
  res.json(updated);
});
app.delete("/api/messages/:id", auth, (req, res) => {
  const row = db.prepare("SELECT * FROM messages WHERE id=?").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Message not found." });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: "You can only delete your own messages." });
  db.prepare("DELETE FROM messages WHERE id=?").run(row.id);
  io.to("conversation:" + row.conversation_id).emit("message_deleted", { id: row.id, conversation_id: row.conversation_id });
  res.json({ ok: true });
});

app.get("/api/friends", auth, (req, res) => {
  const rows = db.prepare("SELECT * FROM friend_requests WHERE (from_user=? OR to_user=?) AND status='accepted'").all(req.user.id, req.user.id);
  res.json(rows.map(r => publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(r.from_user === req.user.id ? r.to_user : r.from_user))));
});
app.post("/api/friends/request", auth, (req, res) => {
  const other = Number(req.body.user_id);
  if (!other || other === req.user.id || !db.prepare("SELECT 1 FROM users WHERE id=?").get(other)) return res.status(400).json({ error: "Invalid user." });
  try {
    db.prepare("INSERT INTO friend_requests(from_user,to_user) VALUES(?,?)").run(req.user.id, other);
    res.status(201).json({ ok: true });
  } catch { res.status(409).json({ error: "A request already exists." }); }
});
app.get("/api/friends/requests", auth, (req, res) => {
  const rows = db.prepare("SELECT fr.id,fr.from_user,u.username,u.display_name,u.avatar FROM friend_requests fr JOIN users u ON u.id=fr.from_user WHERE fr.to_user=? AND fr.status='pending'").all(req.user.id);
  res.json(rows);
});
app.post("/api/friends/:id/accept", auth, (req, res) => {
  const r = db.prepare("SELECT * FROM friend_requests WHERE id=? AND to_user=? AND status='pending'").get(Number(req.params.id), req.user.id);
  if (!r) return res.status(404).json({ error: "Request not found." });
  db.prepare("UPDATE friend_requests SET status='accepted' WHERE id=?").run(r.id);
  res.json({ ok: true });
});
app.delete("/api/friends/:id", auth, (req, res) => {
  const other = Number(req.params.id);
  db.prepare("DELETE FROM friend_requests WHERE (from_user=? AND to_user=?) OR (from_user=? AND to_user=?)").run(req.user.id, other, other, req.user.id);
  res.json({ ok: true });
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString("hex") + path.extname(file.originalname).slice(0, 10).toLowerCase())
});
const upload = multer({ storage, limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: (_req, file, cb) => {
  const allowed = /^(image\/(png|jpeg|gif|webp)|application/pdf|text/plain)$/i.test(file.mimetype);
  cb(allowed ? null : new Error("Only images, PDF and text files are allowed."), allowed);
} });
app.post("/api/upload", auth, upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a file." });
  res.status(201).json({ url: "/uploads/" + req.file.filename, name: req.file.originalname, size: req.file.size });
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("Authentication required"));
    socket.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch { next(new Error("Invalid session")); }
});
io.on("connection", socket => {
  const userId = socket.user.id;
  online.set(userId, (online.get(userId) || 0) + 1);
  socket.join("user:" + userId);
  io.emit("presence", { user_id: userId, status: "online" });
  socket.on("join_conversation", id => { if (isMember(Number(id), userId)) socket.join("conversation:" + Number(id)); });
  socket.on("typing", data => {
    const id = Number(data?.conversation_id);
    if (isMember(id, userId)) socket.to("conversation:" + id).emit("typing", { conversation_id: id, user_id: userId, username: socket.user.username });
  });
  socket.on("disconnect", () => {
    const count = (online.get(userId) || 1) - 1;
    if (count <= 0) { online.delete(userId); io.emit("presence", { user_id: userId, status: "offline" }); }
    else online.set(userId, count);
  });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 400).json({ error: err.message || "Something went wrong." });
});
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "API route not found." });
  res.sendFile(path.join(__dirname, "public", "index.html"), err => { if (err) next(err); });
});

server.listen(PORT, "0.0.0.0", () => console.log(`JustTalk running on port ${PORT}`));