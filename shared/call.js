// Free in-app voice calls between the customer and the rider of a delivery.
// Audio goes phone-to-phone (WebRTC); our database only passes the connection
// details back and forth, and forgets the call when the delivery is finished.
//   JWingsCall.watchIncoming()          - ring when the other person calls (include on pages people keep open)
//   JWingsCall.start(shipmentId, name)  - start a call (used by the chat pages)
(function () {
  const db = window.JWingsDB;
  const TURN_URL = "https://jalswkctkuidzucocrmh.supabase.co/functions/v1/turn-credentials";
  const FALLBACK_ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];

  let call = null;            // the call in progress, if any
  let watcher = null;
  let dismissedId = null;     // an incoming call the person already declined / ignored
  let ui = null;
  let audioCtx = null, ringTimer = null;

  const token = () => (db.getSession() || {}).access_token;
  const rpc = (name, args) => db.rpc(name, args || {}, token());

  // ---------- Overlay ----------
  function buildUI() {
    if (ui) return ui;
    const css = document.createElement("style");
    css.textContent = `
      .jwcall { position: fixed; inset: 0; z-index: 9999; display: none; flex-direction: column; align-items: center; justify-content: center;
        gap: 14px; background: rgba(15,26,92,0.97); color: #fff; font-family: "Inter", -apple-system, sans-serif; padding: 24px; text-align: center; }
      .jwcall.show { display: flex; }
      .jwcall .av { width: 92px; height: 92px; border-radius: 50%; background: rgba(255,255,255,0.14); display: grid; place-items: center; font-size: 40px; }
      .jwcall .who { font-size: 24px; font-weight: 700; }
      .jwcall .st { font-size: 15px; opacity: 0.8; min-height: 22px; }
      .jwcall .row { display: flex; gap: 22px; margin-top: 22px; }
      .jwcall button { width: 68px; height: 68px; border-radius: 50%; border: none; font-size: 26px; cursor: pointer; color: #fff; }
      .jwcall .lbl { font-size: 12px; opacity: 0.8; margin-top: 6px; }
      .jwcall .red { background: #d64545; } .jwcall .green { background: #1e9e6a; } .jwcall .grey { background: rgba(255,255,255,0.2); }
      .jwcall .grey.on { background: #fff; color: #0f1a5c; }
      .jwcall .col { display: flex; flex-direction: column; align-items: center; }
    `;
    document.head.appendChild(css);
    const el = document.createElement("div");
    el.className = "jwcall";
    el.innerHTML = `<div class="av">📞</div><div class="who" id="jwcWho"></div><div class="st" id="jwcSt"></div><div class="row" id="jwcRow"></div>`;
    document.body.appendChild(el);
    const audio = document.createElement("audio");
    audio.autoplay = true; audio.setAttribute("playsinline", "");
    document.body.appendChild(audio);
    ui = { el, audio, who: el.querySelector("#jwcWho"), st: el.querySelector("#jwcSt"), row: el.querySelector("#jwcRow") };
    return ui;
  }
  function show(who, status, buttons) {
    buildUI();
    ui.who.textContent = who; ui.st.textContent = status;
    ui.row.innerHTML = "";
    (buttons || []).forEach((b) => {
      const wrap = document.createElement("div"); wrap.className = "col";
      const btn = document.createElement("button"); btn.className = b.cls; btn.textContent = b.icon;
      btn.addEventListener("click", () => b.onClick(btn));
      const l = document.createElement("div"); l.className = "lbl"; l.textContent = b.label;
      wrap.appendChild(btn); wrap.appendChild(l); ui.row.appendChild(wrap);
    });
    ui.el.classList.add("show");
  }
  function hideSoon(msg) {
    if (msg) ui.st.textContent = msg;
    ui.row.innerHTML = "";
    setTimeout(() => { if (!call) ui.el.classList.remove("show"); }, 1600);
  }

  // ---------- Ring sounds ----------
  function tone(f1, f2) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t = audioCtx.currentTime;
      [f1, f2].forEach((f) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.frequency.value = f; o.type = "sine";
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + 1);
      });
    } catch (e) {}
  }
  function startRing(incoming) {
    stopRing();
    const play = () => { tone(incoming ? 880 : 440, incoming ? 1100 : 480); if (incoming && navigator.vibrate) navigator.vibrate([500, 300, 500]); };
    play(); ringTimer = setInterval(play, 2200);
  }
  function stopRing() { clearInterval(ringTimer); ringTimer = null; if (navigator.vibrate) navigator.vibrate(0); }

  // ---------- WebRTC ----------
  async function getIceServers() {
    try {
      const r = await fetch(TURN_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token()}` }, body: "{}" });
      if (r.ok) { const j = await r.json(); if (j.iceServers && j.iceServers.length) return j.iceServers; }
    } catch (e) {}
    return FALLBACK_ICE;
  }
  async function getMic() {
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { return null; }
  }
  function makePeer(iceServers, stream, callIdRef) {
    const pc = new RTCPeerConnection({ iceServers });
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ontrack = (e) => { buildUI().audio.srcObject = e.streams[0]; buildUI().audio.play().catch(() => {}); };
    pc.onicecandidate = (e) => {
      if (e.candidate && callIdRef.id) rpc("add_call_ice", { p_call_id: callIdRef.id, p_candidate: e.candidate.toJSON() }).catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (!call) return;
      if (pc.connectionState === "connected") onConnected();
      if (pc.connectionState === "failed") finish("Connection failed. Please try again.");
    };
    return pc;
  }
  function onConnected() {
    if (call.connectedAt) return;
    call.connectedAt = Date.now();
    stopRing();
    const tick = () => {
      const s = Math.floor((Date.now() - call.connectedAt) / 1000);
      ui.st.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    };
    tick(); call.clock = setInterval(tick, 1000);
    showInCallButtons();
  }
  function showInCallButtons() {
    show(call.name, ui.st.textContent, [
      { icon: "🎤", label: "Mute", cls: "grey", onClick: (btn) => {
          const t = call.stream.getAudioTracks()[0]; if (!t) return;
          t.enabled = !t.enabled; btn.classList.toggle("on", !t.enabled); btn.textContent = t.enabled ? "🎤" : "🔇";
        } },
      { icon: "📵", label: "End", cls: "red", onClick: () => endByMe() },
    ]);
  }

  // Polls the call every second: applies the other side's answer/connection details, notices hang-ups.
  function startPolling() {
    call.applied = 0;
    call.poll = setInterval(async () => {
      if (!call || call.polling) return;
      call.polling = true;
      try {
        const rows = await rpc("get_call", { p_call_id: call.id });
        const r = Array.isArray(rows) ? rows[0] : null;
        if (!call) return;
        if (!r) return finish("Call ended");
        if (["ended", "declined", "missed"].includes(r.status)) {
          return finish(r.status === "declined" ? "Call declined" : r.status === "missed" ? "No answer" : "Call ended");
        }
        if (call.role === "caller" && r.status === "active" && r.answer && !call.remoteSet) {
          await call.pc.setRemoteDescription(r.answer); call.remoteSet = true; ui.st.textContent = "Connecting…"; stopRing();
        }
        if (call.remoteSet && Array.isArray(r.other_ice)) {
          for (; call.applied < r.other_ice.length; call.applied++) {
            try { await call.pc.addIceCandidate(r.other_ice[call.applied]); } catch (e) {}
          }
        }
      } catch (e) { /* network blip: try again next tick */ }
      if (call) call.polling = false;
    }, 1000);
  }

  function cleanup() {
    if (!call) return;
    clearInterval(call.poll); clearInterval(call.clock); clearTimeout(call.ringTimeout);
    try { call.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { call.pc.close(); } catch (e) {}
    try { ui.audio.srcObject = null; } catch (e) {}
    call = null; stopRing();
  }
  function finish(msg) { cleanup(); hideSoon(msg); }
  function endByMe() {
    const id = call && call.id;
    if (id) rpc("end_call", { p_call_id: id }).catch(() => {});
    finish("Call ended");
  }

  // ---------- Starting a call ----------
  async function start(shipmentId, name) {
    if (call) return;
    buildUI();
    if (!window.RTCPeerConnection || !navigator.mediaDevices) { alert("Calls aren't supported on this browser. Please use Chrome or Safari."); return; }
    const stream = await getMic();
    if (!stream) { alert("Please allow the microphone to make a call."); return; }
    show(name, "Calling…", [{ icon: "📵", label: "Cancel", cls: "red", onClick: () => endByMe() }]);
    const ref = { id: null };
    call = { role: "caller", name, stream, id: null, pc: null };
    try {
      const ice = await getIceServers();
      call.pc = makePeer(ice, stream, ref);
      const offer = await call.pc.createOffer();
      await call.pc.setLocalDescription(offer);
      const id = await rpc("start_call", { p_shipment_id: shipmentId, p_offer: { type: offer.type, sdp: offer.sdp } });
      call.id = ref.id = id;
      startRing(false);
      startPolling();
      call.ringTimeout = setTimeout(() => { if (call && !call.connectedAt) endByMe(); }, 50000);
    } catch (e) {
      const m = (e && e.message) || "";
      cleanup();
      if (m.includes("INCOMING_CALL")) { hideSoon(""); checkIncoming(); return; }
      hideSoon(m.includes("CALL_IN_PROGRESS") ? "A call is already in progress." : m.includes("CHAT_CLOSED") ? "Calls have ended for this delivery." : "Couldn't start the call. Please try again.");
    }
  }

  // ---------- Receiving a call ----------
  async function checkIncoming() {
    if (call) return;
    let row = null;
    try { const rows = await rpc("incoming_call"); row = Array.isArray(rows) ? rows[0] : null; } catch (e) { return; }
    if (!row || row.call_id === dismissedId) return;
    ringFor(row);
  }
  function ringFor(row) {
    call = { role: "callee", id: row.call_id, name: row.caller_name, ringing: true };
    show(row.caller_name, "Incoming call…", [
      { icon: "📵", label: "Decline", cls: "red", onClick: () => { dismissedId = row.call_id; rpc("end_call", { p_call_id: row.call_id }).catch(() => {}); const c = call; call = null; stopRing(); clearInterval(c.watch); hideSoon("Call declined"); } },
      { icon: "📞", label: "Answer", cls: "green", onClick: () => answer(row) },
    ]);
    startRing(true);
    // While it rings, watch for the caller giving up.
    call.watch = setInterval(async () => {
      if (!call || !call.ringing) return;
      try {
        const rows = await rpc("get_call", { p_call_id: row.call_id });
        const r = Array.isArray(rows) ? rows[0] : null;
        if (!r || r.status !== "ringing") { const c = call; call = null; clearInterval(c.watch); stopRing(); dismissedId = row.call_id; hideSoon("Missed call"); }
      } catch (e) {}
    }, 1500);
  }
  async function answer(row) {
    const ringState = call;
    clearInterval(ringState.watch); stopRing();
    ui.st.textContent = "Connecting…";
    const stream = await getMic();
    if (!stream) { alert("Please allow the microphone to answer."); call = null; hideSoon("Microphone blocked"); rpc("end_call", { p_call_id: row.call_id }).catch(() => {}); return; }
    call = { role: "callee", id: row.call_id, name: row.caller_name, stream, pc: null, remoteSet: false };
    const ref = { id: row.call_id };
    try {
      const ice = await getIceServers();
      call.pc = makePeer(ice, stream, ref);
      await call.pc.setRemoteDescription(row.offer); call.remoteSet = true;
      const ans = await call.pc.createAnswer();
      await call.pc.setLocalDescription(ans);
      await rpc("answer_call", { p_call_id: row.call_id, p_answer: { type: ans.type, sdp: ans.sdp } });
      startPolling();
    } catch (e) {
      cleanup(); hideSoon("Couldn't connect the call.");
    }
  }

  function watchIncoming() {
    if (watcher) return;
    buildUI();
    // Browsers only let a page play sound after a tap; unlock audio on the first one.
    document.addEventListener("click", () => { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) {} }, { once: true });
    watcher = setInterval(() => { if (!document.hidden) checkIncoming(); }, 3000);
    checkIncoming();
  }

  window.JWingsCall = { start, watchIncoming };
})();
