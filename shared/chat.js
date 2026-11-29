// Delivery chat for one shipment. Private to the customer and the rider of that
// delivery; every message is deleted by the database when the delivery is done.
// Used by customer/chat.html and rider/chat.html:
//   JWingsChat.init({ loginUrl, backUrl, closedText });
(function () {
  const db = window.JWingsDB;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function tokenSub(token) {
    try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub; } catch (e) { return null; }
  }
  function fmtTime(iso) {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  let audioCtx = null;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t = audioCtx.currentTime;
      [660, 880].forEach((f, i) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + i * 0.15);
        g.gain.exponentialRampToValueAtTime(0.3, t + i * 0.15 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.15 + 0.18);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t + i * 0.15); o.stop(t + i * 0.15 + 0.2);
      });
    } catch (e) { /* sound is optional */ }
  }

  async function init(opts) {
    const session = db.getSession();
    const shipmentId = new URLSearchParams(location.search).get("shipment");
    if (!session) {
      location.href = `${opts.loginUrl}?redirect=${encodeURIComponent(location.pathname + location.search)}`;
      return;
    }

    const $ = (id) => document.getElementById(id);
    const list = $("chatList"), input = $("chatInput"), sendBtn = $("chatSend"), errBox = $("chatError");
    const me = tokenSub(session.access_token);
    let lastCount = -1, lastIds = "", closed = false, timer = null, sending = false;

    function showClosed() {
      closed = true;
      clearInterval(timer);
      $("composeArea").innerHTML = `<div class="chat-closed">${opts.closedText}<br/><a href="${opts.backUrl}">Back</a></div>`;
      if (!list.children.length) list.innerHTML = "";
    }

    if (!shipmentId) { showClosed(); return; }

    // Who am I talking to?
    let info = null;
    try {
      const rows = await db.rpc("chat_info", { p_shipment_id: shipmentId }, db.getSession().access_token);
      info = Array.isArray(rows) ? rows[0] : rows;
    } catch (e) { /* treated as closed below */ }
    if (!info) { $("chatTitle").textContent = "Chat"; showClosed(); return; }

    $("chatTitle").textContent = info.other_name;
    $("chatSub").textContent = `Delivery ${info.tracking_id}`;
    document.title = `Chat with ${info.other_name} — JWings`;

    const callBtn = $("callBtn");
    if (callBtn && window.JWingsCall) {
      callBtn.style.display = "";
      callBtn.addEventListener("click", () => window.JWingsCall.start(shipmentId, info.other_name));
    }

    function render(msgs) {
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
      if (msgs.length === 0) {
        list.innerHTML = `<div class="chat-empty">No messages yet.<br/>Say hello to ${esc(info.other_name)} 👋</div>`;
      } else {
        list.innerHTML = msgs.map((m) => `
          <div class="bubble ${m.sender_id === me ? "mine" : "theirs"}">${esc(m.body)}<span class="time">${fmtTime(m.created_at)}</span></div>`).join("");
      }
      if (nearBottom || lastCount === -1) list.scrollTop = list.scrollHeight;
    }

    async function poll() {
      if (closed || document.hidden) return;
      try {
        const token = db.getSession().access_token;
        const msgs = await db.select(
          "delivery_messages",
          `select=id,sender_id,body,created_at&shipment_id=eq.${shipmentId}&order=created_at.asc&limit=500`,
          token
        );
        const ids = msgs.map((m) => m.id).join(",");
        if (ids !== lastIds) {
          const incoming = lastCount >= 0 && msgs.length > lastCount && msgs[msgs.length - 1].sender_id !== me;
          render(msgs);
          if (incoming) beep();
          lastIds = ids; lastCount = msgs.length;
          if (msgs.some((m) => m.sender_id !== me)) db.rpc("mark_chat_read", { p_shipment_id: shipmentId }, token).catch(() => {});
        }
        errBox.textContent = "";
        // If the delivery was finished, the database has wiped the room: confirm it is closed.
        if (msgs.length === 0 && lastCount <= 0) {
          const rows = await db.rpc("chat_info", { p_shipment_id: shipmentId }, token).catch(() => null);
          if (Array.isArray(rows) && rows.length === 0) showClosed();
        }
      } catch (e) {
        errBox.textContent = "Reconnecting…";
      }
    }

    async function send() {
      const text = input.value.trim();
      if (!text || sending || closed) return;
      sending = true; sendBtn.disabled = true;
      beepWarm();
      try {
        await db.rpc("send_chat_message", { p_shipment_id: shipmentId, p_body: text }, db.getSession().access_token);
        input.value = ""; input.style.height = "auto";
        lastIds = ""; await poll();
        list.scrollTop = list.scrollHeight;
      } catch (e) {
        const m = e.message || "";
        if (m.includes("CHAT_CLOSED")) { showClosed(); return; }
        errBox.textContent = m.includes("SLOW_DOWN") ? "You're sending messages too fast — wait a moment." : "Couldn't send. Please try again.";
      }
      sending = false; sendBtn.disabled = false; input.focus();
    }
    // Unlock the browser's audio on the first tap so incoming-message sounds can play.
    function beepWarm() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) {} }

    sendBtn.addEventListener("click", send);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    });
    input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 120) + "px"; });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });

    await poll();
    timer = setInterval(poll, 3000);
  }

  window.JWingsChat = { init };
})();
