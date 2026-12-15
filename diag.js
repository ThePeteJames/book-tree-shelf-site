/* Book Bonsai diagnostics (v55). Loaded early (classic script) so it can keep a tiny ring buffer of
   JS errors from the start of the page. BookBonsaiDiag.collect() builds a compact, best-effort
   description of the device, browser, display and app for the feedback panel. Everything here is
   plain environment info: no cookies, no storage contents, no query strings, no IP address. */
(function () {
  "use strict";
  var MAX_ERRORS = 5;
  var errors = [];
  function base(u) { try { return String(u || "").split("?")[0].split("#")[0].split("/").pop(); } catch (e) { return ""; } }
  function push(msg, src) {
    errors.push({ at: Date.now(), m: String(msg == null ? "" : msg).replace(/\s+/g, " ").slice(0, 160), s: String(src || "").slice(0, 100) });
    if (errors.length > MAX_ERRORS) errors.shift();
  }
  addEventListener("error", function (e) {
    if (e && e.target && e.target !== window) return; // resource load errors are not script errors
    push(e && e.message, base(e && e.filename) + (e && e.lineno ? ":" + e.lineno + ":" + (e.colno || 0) : ""));
  });
  addEventListener("unhandledrejection", function (e) {
    var r = e && e.reason, line = "";
    try { line = String((r && r.stack) || "").split("\n").map(function (l) { return l.trim(); }).filter(function (l) { return /^at /.test(l); })[0] || ""; } catch (x) {}
    var m = line.match(/([^\/\s()]+:\d+:\d+)\)?$/);
    push("Unhandled rejection: " + ((r && r.message) || r), m ? m[1] : "");
  });

  function mq(q) { try { return matchMedia(q).matches; } catch (e) { return false; } }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : undefined; }
  function r1(v) { return typeof v === "number" ? Math.round(v * 100) / 100 : undefined; }

  function parseUA(ua) {
    var out = { os: {}, browser: {}, family: "", mobile: /Mobi|Android|iPhone|iPad|iPod/i.test(ua) };
    var m;
    if ((m = ua.match(/(iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/))) { out.os = { name: "iOS", version: m[2] + "." + m[3] }; out.family = m[1]; }
    else if ((m = ua.match(/Android[ ;]*([\d.]+)?/))) { out.os = { name: "Android", version: m[1] || "" }; }
    else if ((m = ua.match(/Windows NT ([\d.]+)/))) { out.os = { name: "Windows", version: m[1] }; }
    else if ((m = ua.match(/Mac OS X ([\d_.]+)/))) { out.os = { name: "macOS", version: m[1].replace(/_/g, ".") }; }
    else if (/CrOS/.test(ua)) out.os = { name: "ChromeOS" };
    else if (/Linux/.test(ua)) out.os = { name: "Linux" };
    if ((m = ua.match(/Android[^)]*;\s*([^;)]+?)(?:\sBuild|\))/)) && !/^(K|Linux|U)$/.test(m[1])) out.model = m[1].trim();
    if ((m = ua.match(/(EdgA?|Edg|EdgiOS)\/([\d.]+)/))) out.browser = { name: "Edge", version: m[2] };
    else if ((m = ua.match(/OPR\/([\d.]+)/))) out.browser = { name: "Opera", version: m[1] };
    else if ((m = ua.match(/SamsungBrowser\/([\d.]+)/))) out.browser = { name: "Samsung Internet", version: m[1] };
    else if ((m = ua.match(/(?:FxiOS|Firefox)\/([\d.]+)/))) out.browser = { name: "Firefox", version: m[1] };
    else if ((m = ua.match(/(?:CriOS|Chrome)\/([\d.]+)/))) out.browser = { name: "Chrome", version: m[1] };
    else if ((m = ua.match(/Version\/([\d.]+).*Safari/))) out.browser = { name: "Safari", version: m[1] };
    return out;
  }

  function insets() {
    try {
      var p = document.createElement("div");
      p.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
      document.documentElement.appendChild(p);
      var cs = getComputedStyle(p), o = { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
      p.remove();
      return o;
    } catch (e) { return undefined; }
  }

  function displayMode() {
    if (navigator.standalone === true) return { mode: "standalone (iOS home screen)", installed: true };
    var modes = ["window-controls-overlay", "fullscreen", "standalone", "minimal-ui"];
    for (var i = 0; i < modes.length; i++) if (mq("(display-mode: " + modes[i] + ")")) return { mode: modes[i], installed: true };
    return { mode: "browser tab", installed: false };
  }

  function orientation() {
    var so = screen.orientation;
    if (so && so.type) return { orientation: so.type, angle: num(so.angle) };
    if (typeof window.orientation === "number") return { orientation: Math.abs(window.orientation) === 90 ? "landscape" : "portrait", angle: window.orientation };
    return { orientation: mq("(orientation: landscape)") ? "landscape" : "portrait" };
  }

  function posture() {
    var out = {};
    try {
      var P = window.TreeBookPosture, s = P && P.state;
      if (s) {
        out.layout = s.layout === "book" ? "book (side by side)" : s.layout === "laptop" ? "laptop (stacked)" : "single screen";
        out.folded = !!s.folded;
        if (s.type) out.type = String(s.type);
        out.source = s.sim ? "simulated" : (s.source && s.source !== "none" ? String(s.source) : "");
        var seg = [s.a, s.b].filter(Boolean).map(function (r) { return Math.round(r.w) + "x" + Math.round(r.h) + "@" + Math.round(r.x) + "," + Math.round(r.y); });
        if (seg.length) out.segments = seg.join(" | ");
      }
    } catch (e) {}
    try { if (!out.type && navigator.devicePosture) out.type = String(navigator.devicePosture.type); } catch (e) {}
    try {
      var vs = window.viewport && window.viewport.segments;
      if (vs && vs.length > 1 && !out.segments) out.segments = vs.length + " (viewport.segments)";
    } catch (e) {}
    if (!out.segments) {
      if (mq("(horizontal-viewport-segments: 2)")) out.segments = "2 horizontal (CSS)";
      else if (mq("(vertical-viewport-segments: 2)")) out.segments = "2 vertical (CSS)";
    }
    return out;
  }

  function appContext(sw) {
    var A = window.BookBonsaiFeedback || {};
    var hash = location.hash || "";
    return { version: A.version, build: A.build, sw: sw, view: hash ? hash.slice(0, 80) : "shelf", path: (location.pathname || "").slice(0, 100) };
  }

  function swVersion() {
    if (!window.caches || !caches.keys) return Promise.resolve("");
    return Promise.race([
      caches.keys().then(function (ks) {
        var v = ks.map(function (k) { var m = k.match(/^tree-book-shell-(v\d+)$/); return m ? m[1] : ""; }).filter(Boolean).sort().pop();
        return v || "";
      }),
      new Promise(function (r) { setTimeout(function () { r(""); }, 800); }),
    ]).catch(function () { return ""; });
  }

  function highEntropy() {
    var uad = navigator.userAgentData;
    if (!uad || !uad.getHighEntropyValues) return Promise.resolve(null);
    return Promise.race([
      uad.getHighEntropyValues(["model", "platform", "platformVersion", "architecture", "fullVersionList"]).catch(function () { return null; }),
      new Promise(function (r) { setTimeout(function () { r(null); }, 800); }),
    ]);
  }

  // Best-effort name for the kind of device (the hardware itself is often hidden by the browser).
  function deviceFamily(u, he, post, os, dpr) {
    var model = (he && he.model) || u.model || "";
    if (/surface duo/i.test(model) || /surface duo/i.test(navigator.userAgent)) return /duo 2|duo2/i.test(model) ? "Surface Duo 2" : "Surface Duo";
    var dual = post.layout && post.layout.indexOf("single") !== 0;
    if (os.name === "iOS" && (dual || post.folded || post.segments)) return "iPhone Duo (foldable iPhone)";
    if (os.name === "iOS" && navigator.devicePosture) return "iPhone with fold-posture API (iPhone Duo?)";
    if (dual && os.name === "Android") return "Android dual-screen / foldable";
    if (dual) return "Dual-screen device";
    if (model) return model;
    if (os.name === "iOS") return (u.family || "iOS device") + " (model hidden by iOS)";
    if (os.name === "Android") return "Android " + (u.mobile ? "phone/tablet" : "device") + " (model hidden)";
    if (os.name) return os.name + (u.mobile ? " mobile" : " desktop");
    return "";
  }

  function collect() {
    var ua = navigator.userAgent || "";
    var u = parseUA(ua);
    return Promise.all([highEntropy(), swVersion()]).then(function (res) {
      var he = res[0], sw = res[1];
      var chromium = !u.browser.name || /^(Chrome|Edge|Opera|Samsung Internet)$/.test(u.browser.name);
      if (/iPhone|iPad|iPod/.test(ua) || !chromium) he = null; // iOS browsers are WebKit; the client hints would be wrong
      var os = { name: u.os.name || "", version: u.os.version || "" };
      var browser = { name: u.browser.name || "", version: u.browser.version || "" };
      var device = { mobile: he ? !!navigator.userAgentData.mobile : u.mobile };
      if (he) {
        if (he.model) device.model = he.model;
        if (he.platform) { device.platform = he.platform; if (!os.name) os.name = he.platform; }
        if (he.platformVersion) {
          device.platformVersion = he.platformVersion;
          // Android reports a clean version here; Windows 11 shows as 13+.
          if (he.platform === "Windows") os.version = parseInt(he.platformVersion, 10) >= 13 ? "11+ (" + he.platformVersion + ")" : "10 (" + he.platformVersion + ")";
          else if (he.platform === "Android" || he.platform === "macOS") os.version = he.platformVersion;
        }
        if (he.architecture) device.arch = he.architecture;
        var fl = he.fullVersionList || [];
        for (var i = 0; i < fl.length; i++) {
          if (/Chrom|Edge|Opera|Samsung/i.test(fl[i].brand) && !/Not.?A.?Brand/i.test(fl[i].brand)) { browser.version = fl[i].version; if (!browser.name) browser.name = fl[i].brand; break; }
        }
      } else if (u.model) device.model = u.model;
      var post = posture();
      device.family = deviceFamily(u, he, post, os, window.devicePixelRatio);
      var dm = displayMode(), ori = orientation();
      var screenInfo = { w: num(screen.width), h: num(screen.height), vw: num(innerWidth), vh: num(innerHeight), dpr: r1(window.devicePixelRatio), orientation: ori.orientation, angle: ori.angle };
      var conn = navigator.connection || {};
      var tz = ""; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {}
      var d = new Date(), off = -d.getTimezoneOffset(), sgn = off < 0 ? "-" : "+", ao = Math.abs(off);
      var local = d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2) + " " + ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2) + " " + sgn + ("0" + Math.floor(ao / 60)).slice(-2) + ":" + ("0" + (ao % 60)).slice(-2);
      var now = Date.now();
      return {
        device: device, browser: browser, os: os, display: dm, screen: screenInfo, posture: post, insets: insets(),
        prefs: { scheme: mq("(prefers-color-scheme: dark)") ? "dark" : "light", motion: mq("(prefers-reduced-motion: reduce)") ? "reduced" : "no-preference", lang: navigator.language || "", tz: tz, local: local },
        net: { online: navigator.onLine, type: conn.effectiveType || "", saveData: conn.saveData === true ? true : undefined, downlink: num(conn.downlink) },
        input: { touch: num(navigator.maxTouchPoints), pointer: mq("(pointer: coarse)") ? "coarse" : mq("(pointer: fine)") ? "fine" : "" },
        hw: { mem: num(navigator.deviceMemory), cores: num(navigator.hardwareConcurrency) },
        app: appContext(sw),
        errors: errors.map(function (e) { return { m: e.m, s: e.s, ago: Math.max(0, Math.round((now - e.at) / 1000)) }; }),
      };
    });
  }

  window.BookBonsaiDiag = { collect: collect, errors: function () { return errors.slice(); }, parseUA: parseUA };
})();

/* v58: last-resort service worker registration. app.js normally registers sw.js and owns the update
   toasts; if app.js could not (it failed, or its SW section did), register here so the app still works
   offline and still updates. Runs 3 s after load, and only when no registration exists. */
(function () {
  if (!("serviceWorker" in navigator)) return;
  function check() {
    setTimeout(function () {
      navigator.serviceWorker.getRegistration("./").then(function (reg) {
        if (!reg) return navigator.serviceWorker.register("sw.js", { scope: "./" });
      }).catch(function () {});
    }, 3000);
  }
  if (document.readyState === "complete") check();
  else addEventListener("load", check, { once: true });
})();
