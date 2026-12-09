const $ = id => document.getElementById(id);
const state = { token: localStorage.getItem("justtalk_token") || "", user: null, conversations: [], activeId: null, activePeer: null, socket: null, registering: false, view: "messages" };
const api = async (url, options = {}) => {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: "Bearer " + state.token } : {}), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
};
function toast(message) { $("toast").textContent = message; $("toast").classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => $("toast").classList.remove("show"), 2600); }
function initials(name) { return (name || "?").trim().slice(0, 1).toUpperCase(); }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c])); }
function setAuthMode(registering) {
  state.registering = registering;
  $("auth-title").textContent = registering ? "Create account" : "Sign in";
  $("auth-subtitle").textContent = registering ? "A few details and you're ready to go." : "Pick up where your conversations left off.";
  $("username-wrap").classList.toggle("hidden", !registering);
  $("email-wrap").classList.toggle("hidden", !registering);
  $("email-label").classList.toggle("hidden", registering);
  $("identity").required = !registering;
  $("email").required = registering;
  $("auth-submit").innerHTML = registering ? "Create account <span>→</span>" : "Sign in <span>→</span>";
  $("switch-auth").innerHTML = registering ? 'Already have an account? <button type="button" class="text-button" id="switch-button">Sign in</button>' : 'New to JustTalk? <button type="button" class="text-button" id="switch-button">Create an account</button>';
  $("switch-button").onclick = () => setAuthMode(!state.registering);
  $("identity").classList.toggle("hidden", registering);
  $("identity").required = !registering;
}
$("switch-button").onclick = () => setAuthMode(true);
$("auth-form").addEventListener("submit", async e => {
  e.preventDefault();
  const button = $("auth-submit"); button.disabled = true;
  try {
    const payload = state.registering
      ? { username: $("username").value.trim(), email: $("email").value.trim(), password: $("password").value }
      : { identity: $("identity").value.trim(), password: $("password").value };
    const result = await api(state.registering ? "/api/auth/register" : "/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
    state.token = result.token; state.user = result.user; localStorage.setItem("justtalk_token", state.token); await enterApp();
  } catch (err) { toast(err.message); }
  finally { button.disabled = false; }
});
async function enterApp() {
  $("auth-screen").classList.add("hidden"); $("app-screen").classList.remove("hidden");
  $("my-name").textContent = state.user.display_name; $("my-handle").textContent = "@" + state.user.username; $("my-avatar").textContent = initials(state.user.display_name);
  $("details-name").textContent = state.user.display_name; $("details-handle").textContent = "@" + state.user.username; $("details-avatar").textContent = initials(state.user.display_name);
  connectSocket(); await loadConversations(); showView("messages");
}
async function boot() {
  if (!state.token) return;
  try { const result = await api("/api/auth/me"); state.user = result.user; await enterApp(); }
  catch { state.token = ""; localStorage.removeItem("justtalk_token"); }
}
function connectSocket() {
  if (state.socket) state.socket.disconnect();
  state.socket = io({ auth: { token: state.token } });
  state.socket.on("connect", () => { $("connection").classList.add("online"); $("connection").innerHTML = "<i></i> Connected"; if (state.activeId) state.socket.emit("join_conversation", state.activeId); });
  state.socket.on("disconnect", () => { $("connection").classList.remove("online"); $("connection").innerHTML = "<i></i> Reconnecting"; });
  state.socket.on("new_message", msg => { if (Number(msg.conversation_id) === Number(state.activeId)) appendMessage(msg); loadConversations(); });
  state.socket.on("message_updated", msg => { const node = document.querySelector('[data-message="' + msg.id + '"] .bubble'); if (node) node.textContent = msg.content; });
  state.socket.on("message_deleted", msg => { document.querySelector('[data-message="' + msg.id + '"]')?.remove(); });
  state.socket.on("typing", data => { if (Number(data.conversation_id) === Number(state.activeId)) $("typing-indicator").textContent = data.username + " is typing…"; });
  state.socket.on("presence", () => loadConversations());
}
async function loadConversations() {
  try {
    state.conversations = await api("/api/conversations");
    renderConversations();
  } catch (err) { toast(err.message); }
}
function peerFor(c) { return (c.members || []).find(m => m.id !== state.user.id) || { username: c.title || "Conversation", display_name: c.title || "Conversation", id: 0 }; }
function renderConversations() {
  const list = $("conversation-list");
  if (!state.conversations.length) { list.innerHTML = '<div class="empty-small">No conversations yet.<br>Start one with ＋</div>'; return; }
  list.innerHTML = state.conversations.map(c => { const p = peerFor(c); return '<button class="conversation-item ' + (Number(c.id) === Number(state.activeId) ? "selected" : "") + '" data-id="' + c.id + '"><span class="avatar">' + escapeHtml(initials(p.display_name)) + '</span><span>' + escapeHtml(p.display_name || p.username) + '</span></button>'; }).join("");
  list.querySelectorAll("[data-id]").forEach(btn => btn.onclick = () => openConversation(Number(btn.dataset.id)));
}
async function openConversation(id) {
  const c = state.conversations.find(x => Number(x.id) === Number(id));
  if (!c) return;
  state.activeId = id; state.activePeer = peerFor(c); showView("messages");
  $("welcome-view").classList.add("hidden"); $("chat-view").classList.remove("hidden");
  $("chat-name").textContent = state.activePeer.display_name || state.activePeer.username;
  $("chat-status").textContent = state.activePeer.status === "online" ? "● Online" : "Direct message";
  $("chat-avatar").textContent = initials(state.activePeer.display_name);
  $("messages").innerHTML = '<div class="date-divider">YOUR CONVERSATION</div>';
  $("typing-indicator").textContent = "";
  if (state.socket?.connected) state.socket.emit("join_conversation", id);
  try { const messages = await api("/api/conversations/" + id + "/messages"); messages.forEach(appendMessage); }
  catch (err) { toast(err.message); }
  renderConversations();
  $("message-input").focus();
}
function appendMessage(msg) {
  if (document.querySelector('[data-message="' + msg.id + '"]')) return;
  const mine = msg.user_id === state.user.id;
  const row = document.createElement("div"); row.className = "message" + (mine ? " mine" : ""); row.dataset.message = msg.id;
  const author = msg.author?.display_name || (mine ? state.user.display_name : state.activePeer?.display_name) || "User";
  const time = msg.created_at ? new Date(msg.created_at.replace(" ", "T") + "Z").toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  row.innerHTML = '<div class="avatar">' + escapeHtml(initials(author)) + '</div><div class="message-body"><div class="message-meta">' + escapeHtml(author) + ' · ' + escapeHtml(time) + '</div><div class="bubble"></div></div>';
  row.querySelector(".bubble").textContent = msg.content;
  $("messages").appendChild(row); $("messages").scrollTop = $("messages").scrollHeight;
}
$("message-form").addEventListener("submit", async e => {
  e.preventDefault();
  const input = $("message-input"), content = input.value.trim();
  if (!content || !state.activeId) return;
  input.value = "";
  try { const msg = await api("/api/conversations/" + state.activeId + "/messages", { method: "POST", body: JSON.stringify({ content }) }); appendMessage(msg); await loadConversations(); }
  catch (err) { input.value = content; toast(err.message); }
});
let typingTimer;
$("message-input").addEventListener("input", () => {
  if (!state.activeId || !state.socket?.connected) return;
  state.socket.emit("typing", { conversation_id: state.activeId });
  clearTimeout(typingTimer); typingTimer = setTimeout(() => $("typing-indicator").textContent = "", 1200);
});
function showView(view) {
  state.view = view;
  $("welcome-view").classList.toggle("hidden", view !== "messages" || !!state.activeId);
  $("chat-view").classList.toggle("hidden", view !== "messages" || !state.activeId);
  $("friends-view").classList.toggle("hidden", view !== "friends");
  $("view-title").textContent = view === "friends" ? "Friends" : "Messages";
  $("top-eyebrow").textContent = view === "friends" ? "YOUR CONNECTIONS" : "YOUR SPACE";
  document.querySelectorAll(".nav-item").forEach(n => n.classList.toggle("active", n.dataset.view === view));
}
document.querySelectorAll(".nav-item").forEach(n => n.onclick = () => { if (n.dataset.view === "friends") loadFriends(); showView(n.dataset.view); });
function openPeople() { $("people-dialog").showModal(); $("people-search").value = ""; $("search-results").innerHTML = ""; $("people-search").focus(); }
$("new-dm").onclick = openPeople; $("welcome-new").onclick = openPeople; $("find-people").onclick = openPeople;
let searchTimer;
$("people-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("people-search").value.trim();
  if (q.length < 2) { $("search-results").innerHTML = ""; return; }
  searchTimer = setTimeout(async () => {
    try {
      const users = await api("/api/users/search?q=" + encodeURIComponent(q));
      $("search-results").innerHTML = users.length ? users.map(u => '<div class="person-row"><div class="avatar">' + escapeHtml(initials(u.display_name)) + '</div><div class="person-info"><strong>' + escapeHtml(u.display_name) + '</strong><small>@' + escapeHtml(u.username) + '</small></div><button class="primary" data-chat="' + u.id + '">Message</button></div>').join("") : '<div class="empty-small">No users found.</div>';
      $("search-results").querySelectorAll("[data-chat]").forEach(b => b.onclick = async () => {
        try { const result = await api("/api/conversations", { method: "POST", body: JSON.stringify({ user_id: Number(b.dataset.chat) }) }); $("people-dialog").close(); await loadConversations(); await openConversation(result.id); }
        catch (err) { toast(err.message); }
      });
    } catch (err) { toast(err.message); }
  }, 250);
});
async function loadFriends() {
  try {
    const friends = await api("/api/friends");
    $("friends-list").innerHTML = friends.length ? friends.map(u => '<div class="person-row"><div class="avatar">' + escapeHtml(initials(u.display_name)) + '</div><div class="person-info"><strong>' + escapeHtml(u.display_name) + '</strong><small>@' + escapeHtml(u.username) + '</small></div><button class="primary" data-friend-chat="' + u.id + '">Message</button></div>').join("") : '<div class="empty-small">No friends yet. Find people to connect.</div>';
    $("friends-list").querySelectorAll("[data-friend-chat]").forEach(b => b.onclick = async () => { const c = await api("/api/conversations", { method: "POST", body: JSON.stringify({ user_id: Number(b.dataset.friendChat) }) }); await loadConversations(); await openConversation(c.id); });
    const requests = await api("/api/friends/requests");
    $("requests-list").innerHTML = requests.length ? requests.map(r => '<div class="person-row"><div class="person-info"><strong>' + escapeHtml(r.display_name) + '</strong><small>@' + escapeHtml(r.username) + '</small></div><button class="primary" data-accept="' + r.id + '">Accept</button></div>').join("") : '<div class="empty-small">No incoming requests.</div>';
    $("requests-list").querySelectorAll("[data-accept]").forEach(b => b.onclick = async () => { await api("/api/friends/" + b.dataset.accept + "/accept", { method: "POST" }); toast("Friend request accepted."); loadFriends(); });
  } catch (err) { toast(err.message); }
}
$("profile-settings").onclick = () => { $("display-name").value = state.user.display_name || ""; $("bio").value = state.user.bio || ""; $("profile-dialog").showModal(); };
$("profile-form").onsubmit = async e => { e.preventDefault(); try { const result = await api("/api/users/me", { method: "PATCH", body: JSON.stringify({ display_name: $("display-name").value, bio: $("bio").value }) }); state.user = result.user; $("profile-dialog").close(); await enterApp(); toast("Profile updated."); } catch (err) { toast(err.message); } };
$("logout").onclick = () => { state.socket?.disconnect(); state.token = ""; state.user = null; state.activeId = null; localStorage.removeItem("justtalk_token"); $("app-screen").classList.add("hidden"); $("auth-screen").classList.remove("hidden"); $("password").value = ""; setAuthMode(false); };
$("close-details").onclick = () => $("details-panel").classList.toggle("hidden");
setAuthMode(false);
boot();