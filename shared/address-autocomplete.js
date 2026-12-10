// shared/address-autocomplete.js — "start typing, pick your place" suggestions.
//
//   JWingsAddress.attach(inputEl, {
//     onPick(place) { ... },       // place = { label, line1, line2, street, city, state, lat, lng }
//     fillWith: "label" | "street" // what goes into the box (default "label")
//     near: () => ({ lat, lng })   // optional: favour results near this point
//   });
//
// While typing (3+ letters, after a short pause) a list of Nigerian places drops down.
// Choosing one fills the box and hands the exact coordinates to the page, so no guessing.
(function () {
  const FN = "https://jalswkctkuidzucocrmh.supabase.co/functions/v1/suggest-address";
  const cache = new Map();
  let styled = false;

  function addStyles() {
    if (styled) return; styled = true;
    const s = document.createElement("style");
    s.textContent = `
      .jw-sug{position:fixed;z-index:100000;background:#fff;border:1px solid #e6e8f0;border-radius:12px;
        box-shadow:0 10px 30px rgba(15,26,92,.18);max-height:min(300px,42vh);overflow-y:auto;display:none;
        -webkit-overflow-scrolling:touch;font-family:Inter,system-ui,sans-serif}
      .jw-sug.open{display:block}
      .jw-sug [role=option]{display:flex;gap:10px;align-items:flex-start;padding:10px 14px;min-height:48px;cursor:pointer;
        border-bottom:1px solid #f0f1f6}
      .jw-sug [role=option]:last-child{border-bottom:0}
      .jw-sug [role=option].on,.jw-sug [role=option]:hover{background:#f5f6ff}
      .jw-sug .pin{flex:0 0 auto;font-size:16px;line-height:1.3}
      .jw-sug .l1{font-size:14px;font-weight:600;color:#1c1f2e;line-height:1.3}
      .jw-sug .l2{font-size:12.5px;color:#666a80;line-height:1.3;margin-top:1px}
      .jw-sug .msg{padding:12px 14px;font-size:13px;color:#666a80}
    `;
    document.head.appendChild(s);
  }

  function esc(v) {
    return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function authHeaders() {
    const sess = window.JWingsDB && window.JWingsDB.getSession && window.JWingsDB.getSession();
    const h = { "Content-Type": "application/json" };
    if (sess && sess.access_token) h.Authorization = "Bearer " + sess.access_token;
    // global const from shared/supabase-client.js
    try { if (typeof SUPABASE_ANON_KEY !== "undefined") h.apikey = SUPABASE_ANON_KEY; } catch (e) {}
    return h;
  }

  function attach(input, opts) {
    if (!input || input.dataset.jwSuggest) return;
    input.dataset.jwSuggest = "1";
    opts = opts || {};
    addStyles();
    input.setAttribute("autocomplete", "off");
    input.setAttribute("autocapitalize", "words");
    input.setAttribute("aria-autocomplete", "list");

    const box = document.createElement("div");
    box.className = "jw-sug";
    box.setAttribute("role", "listbox");
    document.body.appendChild(box);

    let items = [], active = -1, timer = null, ctrl = null, seq = 0;

    function place() {
      const r = input.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      box.style.left = Math.max(8, r.left) + "px";
      box.style.width = Math.min(r.width, window.innerWidth - 16) + "px";
      if (below < 180 && r.top > below) { // little room below: open upwards
        box.style.top = "auto"; box.style.bottom = (window.innerHeight - r.top + 4) + "px";
      } else {
        box.style.bottom = "auto"; box.style.top = (r.bottom + 4) + "px";
      }
    }
    function close() { box.classList.remove("open"); active = -1; }
    function open() { place(); box.classList.add("open"); }

    function paint(list, message) {
      items = list; active = -1;
      if (message) { box.innerHTML = `<div class="msg">${esc(message)}</div>`; open(); return; }
      if (!list.length) { close(); return; }
      box.innerHTML = list.map((s, i) =>
        `<div role="option" data-i="${i}"><span class="pin">📍</span><span><div class="l1">${esc(s.line1)}</div>` +
        (s.line2 ? `<div class="l2">${esc(s.line2)}</div>` : "") + `</span></div>`).join("");
      open();
    }

    function highlight(n) {
      const nodes = box.querySelectorAll("[role=option]");
      nodes.forEach((x) => x.classList.remove("on"));
      active = n;
      if (nodes[n]) { nodes[n].classList.add("on"); nodes[n].scrollIntoView({ block: "nearest" }); }
    }

    function choose(i) {
      const s = items[i]; if (!s) return;
      const text = opts.fillWith === "street" ? (s.street || s.line1) : s.label;
      input.value = text;
      input.dataset.pickedValue = text;
      input.dataset.pickedLat = s.lat; input.dataset.pickedLng = s.lng;
      close();
      if (opts.onPick) opts.onPick(s, text);
    }

    async function search() {
      const q = input.value.trim();
      if (q.length < 3) { close(); return; }
      if (input.dataset.pickedValue === q) { close(); return; }
      const near = opts.near ? opts.near() : null;
      const key = q.toLowerCase() + (near ? "|" + near.lat.toFixed(1) + "," + near.lng.toFixed(1) : "");
      if (cache.has(key)) { paint(cache.get(key)); return; }
      if (ctrl) ctrl.abort();
      ctrl = new AbortController();
      const mine = ++seq;
      try {
        const res = await fetch(FN, {
          method: "POST", headers: authHeaders(), signal: ctrl.signal,
          body: JSON.stringify({ q, lat: near && near.lat, lng: near && near.lng }),
        });
        const data = await res.json();
        if (mine !== seq) return;
        if (!res.ok) { close(); return; }
        const list = data.suggestions || [];
        cache.set(key, list);
        if (document.activeElement === input) paint(list);
      } catch (e) { /* aborted or offline: stay quiet, normal address lookup still works */ }
    }

    input.addEventListener("input", () => {
      delete input.dataset.pickedValue;
      clearTimeout(timer); timer = setTimeout(search, 300);
    });
    input.addEventListener("focus", () => { if (items.length && input.value.trim().length >= 3 && input.dataset.pickedValue !== input.value.trim()) open(); });
    input.addEventListener("blur", () => setTimeout(close, 150));
    input.addEventListener("keydown", (e) => {
      if (!box.classList.contains("open")) return;
      if (e.key === "ArrowDown") { e.preventDefault(); highlight(Math.min(items.length - 1, active + 1)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); highlight(Math.max(0, active - 1)); }
      else if (e.key === "Enter" && active >= 0) { e.preventDefault(); choose(active); }
      else if (e.key === "Escape") { close(); }
    });
    // pointerdown (not click) so the choice happens before the box loses focus on phones
    box.addEventListener("pointerdown", (e) => {
      const el = e.target.closest("[role=option]");
      if (!el) return;
      e.preventDefault();
      choose(Number(el.dataset.i));
    });
    window.addEventListener("resize", () => { if (box.classList.contains("open")) place(); });
    window.addEventListener("scroll", () => { if (box.classList.contains("open")) place(); }, true);
  }

  // "Use my current location": asks the phone for its GPS position, turns it into a readable
  // address, and hands both to the page.
  //   JWingsAddress.locate(buttonEl, statusEl, (r) => { r = { lat, lng, place|null, in_akure } })
  function locate(btn, statusEl, onResult) {
    if (!btn || btn.dataset.jwLocate) return;
    btn.dataset.jwLocate = "1";
    const idle = btn.textContent;
    function say(msg, kind) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.className = "geo-status" + (kind ? " " + kind : "");
    }
    function done() { btn.disabled = false; btn.textContent = idle; }

    btn.addEventListener("click", function () {
      if (!navigator.geolocation) { say("This phone or browser can't share its location. Please type the address.", "err"); return; }
      btn.disabled = true; btn.textContent = "Finding your location…"; say("");
      navigator.geolocation.getCurrentPosition(async function (pos) {
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        let place = null, inAkure = null;
        try {
          btn.textContent = "Finding your address…";
          const res = await fetch(FN, { method: "POST", headers: authHeaders(), body: JSON.stringify({ reverse: true, lat: lat, lng: lng }) });
          if (res.ok) { const d = await res.json(); place = d.place || null; inAkure = d.in_akure; }
        } catch (e) { /* the coordinates alone are still usable */ }
        done();
        onResult({ lat: lat, lng: lng, accuracy: pos.coords.accuracy, place: place, in_akure: inAkure });
      }, function (err) {
        done();
        const msg = err && err.code === 1
          ? "Location is blocked. Allow location for this site in your browser or phone settings, then tap again."
          : err && err.code === 3
            ? "Couldn't get your location in time. Move to an open area and try again, or type the address."
            : "Couldn't get your location. Please type the address instead.";
        say(msg, "err");
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  window.JWingsAddress = { attach, locate };
})();
