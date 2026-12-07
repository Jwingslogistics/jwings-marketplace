// shared/pwa.js — registers the service worker and offers "Install app".
(function () {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/sw.js").catch(function () {});
    });
  }

  var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return;

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  // Don't nag: after "Not now", wait 7 days.
  var snoozed = Number(get("jw_install_snooze") || 0);
  if (Date.now() < snoozed) return;

  var deferred = null;
  var bar = null;

  function build(text, sub, showInstall) {
    if (bar) return;
    bar = document.createElement("div");
    bar.className = "jw-install";
    bar.innerHTML =
      '<img src="/assets/icons/icon-192.png" alt="">' +
      "<span>" + text + "<small>" + sub + "</small></span>" +
      (showInstall ? '<button class="go" type="button">Install</button>' : "") +
      '<button class="no" type="button" aria-label="Dismiss">Not now</button>';
    document.body.appendChild(bar);
    requestAnimationFrame(function () { bar.classList.add("show"); });
    bar.querySelector(".no").onclick = function () {
      set("jw_install_snooze", String(Date.now() + 7 * 86400000));
      bar.classList.remove("show");
    };
    var go = bar.querySelector(".go");
    if (go) go.onclick = function () {
      if (!deferred) return;
      deferred.prompt();
      deferred.userChoice.finally(function () { deferred = null; bar.classList.remove("show"); });
    };
  }

  // Android / Chrome / Edge
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    build("Install JWings", "Faster access, works like an app", true);
  });
  window.addEventListener("appinstalled", function () { if (bar) bar.classList.remove("show"); });

  // iPhone / iPad Safari has no install prompt, so show a hint instead.
  var ua = navigator.userAgent;
  var isIOS = /iphone|ipad|ipod/i.test(ua) && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
  if (isIOS) {
    window.addEventListener("load", function () {
      setTimeout(function () {
        build("Install JWings", "Tap Share, then “Add to Home Screen”", false);
      }, 2500);
    });
  }
})();
