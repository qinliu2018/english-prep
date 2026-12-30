/* 英语预习小助手 —— 全部逻辑在此，无任何外部依赖 */
(function () {
  'use strict';

  const app = document.getElementById('app');
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $all = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const shuffle = arr => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  let STORE_QUOTA_WARNED = false;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ep_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) {
      const key = 'ep_' + k;
      const val = JSON.stringify(v);
      try {
        localStorage.setItem(key, val);
        STORE_QUOTA_WARNED = false; /* 写入成功，撤销之前的配额告警标记 */
        return true;
      } catch (e) {
        /* 配额溢出（QuotaExceededError）或隐私模式下写入被拒。
           学习数据（错题本、复习记录、打卡）可能悄悄丢失，必须让用户知道。
           处理：① 尝试删掉体积最大的可再生键（音频索引副本）腾空间重试一次；
           ② 仍失败则弹出一次性提示，引导用户导出备份。 */
        if (e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22)) {
          if (!store._triedRecover) {
            store._triedRecover = true;
            /* 音频索引副本可再生（联网即重新拉取），删掉它腾空间 */
            try { localStorage.removeItem('ep_audio_index'); } catch (e2) {}
            try {
              localStorage.setItem(key, val);
              STORE_QUOTA_WARNED = false;
              store._triedRecover = false;
              return true;
            } catch (e3) { /* 继续走提示 */ }
          }
          if (!STORE_QUOTA_WARNED) {
            STORE_QUOTA_WARNED = true;
            ttsWarn('⚠️ 存储空间不足，学习数据可能无法保存。请到「报告」页导出备份，或清理浏览器缓存后重试。');
          }
        }
        return false;
      }
    }
  };
  /* 学习数据导出/导入：遍历所有 ep_ 前缀键，防清缓存丢数据 */
  function exportData() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf('ep_') === 0) {
        try { data[k.slice(3)] = JSON.parse(localStorage.getItem(k)); } catch (e) { data[k.slice(3)] = localStorage.getItem(k); }
      }
    }
    /* 压缩音频索引：索引值恒为 <md5(文本)>.mp3，32 位哈希可由文本现算，
       导出只存文本键数组（省掉每条约 40B 的哈希+引号），导入时还原。
       仅对「值全部是 md5.mp3 形态」的键生效，其他键原样导出。
       副本可能是 { v, data } 版本包装或纯对象/数组，统一取出 data 部分处理。 */
    if (data.audio_index) {
      var raw = data.audio_index;
      var idx = (raw && typeof raw === 'object' && raw.data) ? raw.data : raw;
      if (idx && typeof idx === 'object' && !Array.isArray(idx)) {
        const keys = Object.keys(idx);
        if (keys.length && keys.every(k => /^[0-9a-f]{32}\.mp3$/.test(idx[k]))) {
          data.audio_index = keys; /* 压缩态：数组 */
        }
      }
    }
    return { app: 'english-prep', version: 1, exported: new Date().toISOString(), data: data };
  }
  function importData(obj) {
    if (!obj || obj.app !== 'english-prep' || !obj.data || typeof obj.data !== 'object') {
      throw new Error('文件格式不正确（需要 english-prep 导出的 JSON）');
    }
    let count = 0;
    Object.keys(obj.data).forEach(k => {
      let v = obj.data[k];
      /* 解压音频索引：导出时压缩成文本键数组，这里按 md5 规则还原。
         还原后统一包装成 { v: 当前版本, data }，与 loadAudioIndex 的校验一致，
         避免导入的旧副本因无版本号被当作过期作废。 */
      if (k === 'audio_index') {
        let idx;
        if (Array.isArray(v)) {
          idx = {};
          v.forEach(t => { idx[t] = md5(t) + '.mp3'; });
        } else if (v && typeof v === 'object' && v.data) {
          idx = v.data; /* 已是版本包装 */
        } else {
          idx = v; /* 纯对象旧格式 */
        }
        v = { v: AUDIO_INDEX_VERSION, data: idx };
      }
      try { localStorage.setItem('ep_' + k, JSON.stringify(v)); count++; } catch (e) {}
    });
    return count;
  }
  const TTS_OK = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';

  /* ---------------- 音效（Web Audio 合成，无音频文件） ---------------- */
  let AUDIO_CTX = null;
  function audioCtx() {
    if (!AUDIO_CTX) {
      try { AUDIO_CTX = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
    }
    if (AUDIO_CTX && AUDIO_CTX.state === 'suspended') AUDIO_CTX.resume();
    return AUDIO_CTX;
  }
  function tone(freq, start, dur, type, vol) {
    const ctx = audioCtx();
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, ctx.currentTime + start);
    g.gain.linearRampToValueAtTime(vol || 0.18, ctx.currentTime + start + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(ctx.currentTime + start);
    o.stop(ctx.currentTime + start + dur + 0.05);
  }
  function sfxRight() { tone(523, 0, 0.12); tone(659, 0.09, 0.12); tone(784, 0.18, 0.22); }
  function sfxWrong() { tone(330, 0, 0.16, 'triangle', 0.15); tone(220, 0.13, 0.26, 'triangle', 0.15); }
  function sfxStar() { tone(880, 0, 0.1); tone(1175, 0.08, 0.16); }

  /* ---------------- 发音（浏览器自带 TTS，免费无音频文件） ---------------- */
  let VOICE = null;
  let ttsWarned = false;
  function ttsWarn(msg) {
    if (ttsWarned) return;
    /* 同一提示 8 秒内不重复（防连点刷屏）；跨条消息/隔久了允许再提示 */
    if (ttsWarned === msg) return;
    ttsWarned = msg;
    let el = document.getElementById('ep_tts_tip');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ep_tts_tip';
      el.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:90vw;z-index:9999;background:#333;color:#fff;padding:10px 16px;border-radius:10px;font-size:13px;line-height:1.5;box-shadow:0 4px 16px rgba(0,0,0,.25);text-align:center;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
      if (ttsWarned === msg) ttsWarned = false;
    }, 8000);
  }
  function pickVoice() {
    if (!TTS_OK) return;
    const vs = speechSynthesis.getVoices() || [];
    // 优先本地语音：在线语音（online/network）在离线 PWA 场景下会直接不出声
    const local = v => !/online|network|remote/i.test(v.name);
    VOICE = vs.find(v => /en[-_]us/i.test(v.lang) && local(v) && /natural|siri|google|microsoft|enhanced/i.test(v.name))
      || vs.find(v => /en[-_]us/i.test(v.lang) && local(v))
      || vs.find(v => /en[-_]us/i.test(v.lang))
      || vs.find(v => /^en/i.test(v.lang))
      || null;
  }
  if (TTS_OK) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

  /* ---------------- 预生成音频（edge-tts 离线 MP3，优先于浏览器 TTS） ----------------
     audio/index.json: { "文本": "文件名.mp3" }；MD5(文本) 与文件名一致。
     命中则直接播放本地文件（离线可靠、发音稳定），未命中回退浏览器 TTS。 */
  let AUDIO_INDEX = null;
  let AUDIO_INDEX_LOADING = false;
  let AUDIO_INDEX_FAILED = false; /* 索引加载失败（离线/网络），直接走 TTS */
  let CURRENT_AUDIO = null;
  let PREVIEW_QUEUE = [];       // 索引加载完成后的待播队列（iOS 首次点击时索引未就绪）
  let PREVIEW_IN_FLIGHT = false;
  const _md5Cache = {};
  /* 标准 MD5（内联 blueimp-md5 实现，与 gen_tts.py 的 hashlib.md5 输出一致）
     用于索引未命中时按 MD5(文本).mp3 直接猜文件名（audio/ 目录里的文件就是 MD5 命名） */
  function md5(str) {
    if (_md5Cache[str]) return _md5Cache[str];
    var out = md5impl(str);
    _md5Cache[str] = out;
    return out;
  }
  /* blueimp-md5 完整实现（MIT License，逐行照抄算法） */
  function md5impl(string) {
    function safeAdd(x, y) {
      var lsw = (x & 0xffff) + (y & 0xffff);
      var msw = (x >> 16) + (y >> 16) + (lsw >> 16);
      return (msw << 16) | (lsw & 0xffff);
    }
    function bitRotateLeft(num, cnt) { return (num << cnt) | (num >>> (32 - cnt)); }
    function md5cmn(q, a, b, x, s, t) {
      return safeAdd(bitRotateLeft(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b);
    }
    function md5ff(a, b, c, d, x, s, t) { return md5cmn((b & c) | (~b & d), a, b, x, s, t); }
    function md5gg(a, b, c, d, x, s, t) { return md5cmn((b & d) | (c & ~d), a, b, x, s, t); }
    function md5hh(a, b, c, d, x, s, t) { return md5cmn(b ^ c ^ d, a, b, x, s, t); }
    function md5ii(a, b, c, d, x, s, t) { return md5cmn(c ^ (b | ~d), a, b, x, s, t); }
    function binlMD5(x, len) {
      x[len >> 5] |= 0x80 << (len % 32);
      x[(((len + 64) >>> 9) << 4) + 14] = len;
      var i, olda, oldb, oldc, oldd;
      var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
      for (i = 0; i < x.length; i += 16) {
        olda = a; oldb = b; oldc = c; oldd = d;
        a = md5ff(a, b, c, d, x[i], 7, -680876936);
        d = md5ff(d, a, b, c, x[i + 1], 12, -389564586);
        c = md5ff(c, d, a, b, x[i + 2], 17, 606105819);
        b = md5ff(b, c, d, a, x[i + 3], 22, -1044525330);
        a = md5ff(a, b, c, d, x[i + 4], 7, -176418897);
        d = md5ff(d, a, b, c, x[i + 5], 12, 1200080426);
        c = md5ff(c, d, a, b, x[i + 6], 17, -1473231341);
        b = md5ff(b, c, d, a, x[i + 7], 22, -45705983);
        a = md5ff(a, b, c, d, x[i + 8], 7, 1770035416);
        d = md5ff(d, a, b, c, x[i + 9], 12, -1958414417);
        c = md5ff(c, d, a, b, x[i + 10], 17, -42063);
        b = md5ff(b, c, d, a, x[i + 11], 22, -1990404162);
        a = md5ff(a, b, c, d, x[i + 12], 7, 1804603682);
        d = md5ff(d, a, b, c, x[i + 13], 12, -40341101);
        c = md5ff(c, d, a, b, x[i + 14], 17, -1502002290);
        b = md5ff(b, c, d, a, x[i + 15], 22, 1236535329);
        a = md5gg(a, b, c, d, x[i + 1], 5, -165796510);
        d = md5gg(d, a, b, c, x[i + 6], 9, -1069501632);
        c = md5gg(c, d, a, b, x[i + 11], 14, 643717713);
        b = md5gg(b, c, d, a, x[i], 20, -373897302);
        a = md5gg(a, b, c, d, x[i + 5], 5, -701558691);
        d = md5gg(d, a, b, c, x[i + 10], 9, 38016083);
        c = md5gg(c, d, a, b, x[i + 15], 14, -660478335);
        b = md5gg(b, c, d, a, x[i + 4], 20, -405537848);
        a = md5gg(a, b, c, d, x[i + 9], 5, 568446438);
        d = md5gg(d, a, b, c, x[i + 14], 9, -1019803690);
        c = md5gg(c, d, a, b, x[i + 3], 14, -187363961);
        b = md5gg(b, c, d, a, x[i + 8], 20, 1163531501);
        a = md5gg(a, b, c, d, x[i + 13], 5, -1444681467);
        d = md5gg(d, a, b, c, x[i + 2], 9, -51403784);
        c = md5gg(c, d, a, b, x[i + 7], 14, 1735328473);
        b = md5gg(b, c, d, a, x[i + 12], 20, -1926607734);
        a = md5hh(a, b, c, d, x[i + 5], 4, -378558);
        d = md5hh(d, a, b, c, x[i + 8], 11, -2022574463);
        c = md5hh(c, d, a, b, x[i + 11], 16, 1839030562);
        b = md5hh(b, c, d, a, x[i + 14], 23, -35309556);
        a = md5hh(a, b, c, d, x[i + 1], 4, -1530992060);
        d = md5hh(d, a, b, c, x[i + 4], 11, 1272893353);
        c = md5hh(c, d, a, b, x[i + 7], 16, -155497632);
        b = md5hh(b, c, d, a, x[i + 10], 23, -1094730640);
        a = md5hh(a, b, c, d, x[i + 13], 4, 681279174);
        d = md5hh(d, a, b, c, x[i], 11, -358537222);
        c = md5hh(c, d, a, b, x[i + 3], 16, -722521979);
        b = md5hh(b, c, d, a, x[i + 6], 23, 76029189);
        a = md5hh(a, b, c, d, x[i + 9], 4, -640364487);
        d = md5hh(d, a, b, c, x[i + 12], 11, -421815835);
        c = md5hh(c, d, a, b, x[i + 15], 16, 530742520);
        b = md5hh(b, c, d, a, x[i + 2], 23, -995338651);
        a = md5ii(a, b, c, d, x[i], 6, -198630844);
        d = md5ii(d, a, b, c, x[i + 7], 10, 1126891415);
        c = md5ii(c, d, a, b, x[i + 14], 15, -1416354905);
        b = md5ii(b, c, d, a, x[i + 5], 21, -57434055);
        a = md5ii(a, b, c, d, x[i + 12], 6, 1700485571);
        d = md5ii(d, a, b, c, x[i + 3], 10, -1894986606);
        c = md5ii(c, d, a, b, x[i + 10], 15, -1051523);
        b = md5ii(b, c, d, a, x[i + 1], 21, -2054922799);
        a = md5ii(a, b, c, d, x[i + 8], 6, 1873313359);
        d = md5ii(d, a, b, c, x[i + 15], 10, -30611744);
        c = md5ii(c, d, a, b, x[i + 6], 15, -1560198380);
        b = md5ii(b, c, d, a, x[i + 13], 21, 1309151649);
        a = md5ii(a, b, c, d, x[i + 4], 6, -145523070);
        d = md5ii(d, a, b, c, x[i + 11], 10, -1120210379);
        c = md5ii(c, d, a, b, x[i + 2], 15, 718787259);
        b = md5ii(b, c, d, a, x[i + 9], 21, -343485551);
        a = safeAdd(a, olda); b = safeAdd(b, oldb); c = safeAdd(c, oldc); d = safeAdd(d, oldd);
      }
      return [a, b, c, d];
    }
    function binl2rstr(input) {
      var i, output = '';
      var length32 = input.length * 32;
      for (i = 0; i < length32; i += 8) {
        output += String.fromCharCode((input[i >> 5] >>> (i % 32)) & 0xff);
      }
      return output;
    }
    function rstr2binl(input) {
      var i, output = [];
      output[(input.length >> 2) - 1] = undefined;
      for (i = 0; i < output.length; i += 1) output[i] = 0;
      var length8 = input.length * 8;
      for (i = 0; i < length8; i += 8) {
        output[i >> 5] |= (input.charCodeAt(i / 8) & 0xff) << (i % 32);
      }
      return output;
    }
    function rstrMD5(s) { return binl2rstr(binlMD5(rstr2binl(s), s.length * 8)); }
    function rstr2hex(input) {
      var hexTab = '0123456789abcdef', output = '', x, i;
      for (i = 0; i < input.length; i += 1) {
        x = input.charCodeAt(i);
        output += hexTab.charAt((x >>> 4) & 0x0f) + hexTab.charAt(x & 0x0f);
      }
      return output;
    }
    function str2rstrUTF8(input) { return unescape(encodeURIComponent(input)); }
    function hexMD5(s) { return rstr2hex(rstrMD5(str2rstrUTF8(s))); }
    return hexMD5(string);
  }
  /* 音频索引副本版本号：索引内容更新（如补生成例句/句子音频）后必须 +1，
     否则旧副本一直命中、新增音频永远用不上（曾导致例句补齐后旧缓存仍无声）。
     规则：副本带版本号且与当前一致才可用；旧版/无版本一律作废重拉。 */
  const AUDIO_INDEX_VERSION = 16;
  function loadAudioIndex() {
    if (AUDIO_INDEX || AUDIO_INDEX_LOADING) return;
    AUDIO_INDEX_LOADING = true;
    /* ① 先读 localStorage 副本（0 延迟）：索引内容极少变化，上次成功加载
       后已存一份。有副本立即用它解锁播放，不再等网络。
       副本必须是 { v: 版本号, data: {...} } 结构且版本匹配才可用。 */
    try {
      var cached = store.get('audio_index', null);
      if (cached && typeof cached === 'object' && cached.v === AUDIO_INDEX_VERSION &&
          cached.data && typeof cached.data === 'object' && Object.keys(cached.data).length) {
        AUDIO_INDEX = cached.data;
        AUDIO_INDEX_FAILED = false; /* 副本可用，撤销此前的失败标记 */
        AUDIO_INDEX_LOADING = false;
        flushPreviewQueue();
      } else if (cached) {
        /* 旧版/无版本副本：作废，强制走网络拉最新（避免旧索引缺音频） */
        try { store.set('audio_index', null); } catch (e2) {}
      }
    } catch (e) {}
    /* ② 网络拉最新索引：成功则覆盖内存 + 更新本地副本（下次秒开）；
       失败但内存已有副本 → 不动，继续用副本（离线场景）。 */
    fetch('audio/index.json', { cache: 'no-cache' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j && typeof j === 'object' && Object.keys(j).length) {
          AUDIO_INDEX = j;
          AUDIO_INDEX_LOADING = false;
          try { store.set('audio_index', { v: AUDIO_INDEX_VERSION, data: j }); } catch (e) {}
          flushPreviewQueue();
        } else if (!AUDIO_INDEX) {
          AUDIO_INDEX_FAILED = true; /* 网络失败且无本地副本 → 走 TTS */
          AUDIO_INDEX_LOADING = false;
        }
      })
      .catch(() => {
        if (!AUDIO_INDEX) {
          /* 无副本且网络失败：标记不可用，之后直接走 TTS，
             避免每次点击都盲猜 MD5 文件名再 404 */
          AUDIO_INDEX = null;
          AUDIO_INDEX_FAILED = true;
          AUDIO_INDEX_LOADING = false;
          /* 排队的音频改走 TTS */
          while (PREVIEW_QUEUE.length) {
            var item = PREVIEW_QUEUE.shift();
            try { speak(item.text, item.rate); } catch (e) {}
          }
        } else {
          AUDIO_INDEX_LOADING = false; /* 有本地副本，网络失败不影响 */
        }
      });
  }
  const _probeCache = {}; /* 文件探测结果：true=存在 / false=404 / null=探测中 */
  function audioFileFor(text) {
    if (!AUDIO_INDEX) return null;
    var fn = AUDIO_INDEX[text];
    if (fn) return 'audio/' + fn;
    /* 索引未命中的兜底：MD5(文本).mp3（与 gen_tts.py 命名一致） */
    fn = md5(text) + '.mp3';
    var src = 'audio/' + fn;
    if (_probeCache[src] === false) return null; /* 已确认不存在，走 TTS */
    return src;
  }
  function stopAudio() {
    if (CURRENT_AUDIO) {
      try { CURRENT_AUDIO.pause(); CURRENT_AUDIO.src = ''; } catch (e) {}
      CURRENT_AUDIO = null;
    }
  }
  /* 索引加载完成后，播放排队的音频（iOS 首次点击时索引未就绪的场景） */
  function flushPreviewQueue() {
    if (PREVIEW_IN_FLIGHT || !PREVIEW_QUEUE.length) return;
    PREVIEW_IN_FLIGHT = true;
    (function step() {
      if (!PREVIEW_QUEUE.length) { PREVIEW_IN_FLIGHT = false; return; }
      var item = PREVIEW_QUEUE.shift();
      if (playPreAudio(item.text, item.rate)) { setTimeout(step, 60); }
      else { PREVIEW_IN_FLIGHT = false; }
    })();
  }
  /* 返回 true 表示已用预生成音频播放（调用方无需再走 TTS） */
  function playPreAudio(text, rate) {
    if (AUDIO_INDEX_FAILED) return false; /* 索引加载失败，直接走 TTS */
    if (!AUDIO_INDEX) {
      /* 索引还没加载完：排队，等加载完成后自动播放（iOS 首次点击场景） */
      loadAudioIndex();
      PREVIEW_QUEUE.push({ text: text, rate: rate });
      flushPreviewQueue();
      return true; /* 已排队，不再走 TTS 回退（TTS 在 iOS 上经常静默失败） */
    }
    const src = audioFileFor(text);
    if (!src) return false;
    /* 先探测文件是否存在（HEAD），避免 404 静默失败；已缓存结果不重复探测 */
    const cacheKey = src;
    if (_probeCache[cacheKey] === false) return false;
    if (_probeCache[cacheKey] === undefined) {
      _probeCache[cacheKey] = null; /* 探测中 */
      fetch(src, { method: 'HEAD', cache: 'force-cache' })
        .then(r => { _probeCache[cacheKey] = r.ok; })
        .catch(() => { _probeCache[cacheKey] = false; });
      /* 本次先按存在处理（乐观播放）；如果实际 404，error 事件会标记并回退 */
    }
    try {
      stopAudio();
      if (TTS_OK) speechSynthesis.cancel();
      const a = new Audio(src);
      a.playbackRate = rate || 1;
      a.addEventListener('error', () => {
        _probeCache[cacheKey] = false; /* 标记不存在，下次直接走 TTS */
      });
      CURRENT_AUDIO = a;
      /* 预热：play() 内部会先加载音频数据，紧接着再 fetch 一次同一 URL
         可把文件提前写进 HTTP/SW 缓存，下次点击直接命中、不再等网络。
         两个请求共享同一连接，几乎零额外开销。 */
      try { fetch(src, { cache: 'force-cache' }).catch(() => {}); } catch (e) {}
      const p = a.play();
      if (p && p.catch) p.catch((err) => {
        /* play() 被拒 = 浏览器拦截（音频未解锁/被系统打断）。
           play() 被拒是异步事件，已脱离用户手势上下文，直接重播大概率
           还是被拒——所以这里不盲目重试，而是明确告诉用户再点一次。
           预防上：speak() 入口已先调 unlockAudioNow()，正常不会走到这。 */
        console.warn('Audio playback blocked:', err);
        ttsWarn('音频被浏览器拦截，请再点一次 🔊，或检查 Safari 设置。');
      });
      return true;
    } catch (e) { return false; }
  }
  function speak(text, rate) {
    /* 每次点 🔊 都先补一次解锁：iOS Safari 的音频放行是「一次性」的——
       锁屏/切后台/系统打断都可能重新上锁；页面从缓存恢复时 once 监听器
       也可能失效。所以不设 once、不设已解锁标志，点一次解锁一次，
       代价只是一个静音 audio 对象，零感知。 */
    unlockAudioNow();
    // 优先预生成 MP3；未命中回退浏览器 TTS
    if (playPreAudio(text, rate)) return;
    if (!TTS_OK) {
      ttsWarn('当前浏览器不支持语音朗读，请换用 Chrome / Edge / Safari 打开。');
      return;
    }
    // 单字母英文词（如 I、a）容易被 TTS 当成孤立字母，出现读音偏短/偏字母音
    // 或不发声（单字符 utterance 会被部分引擎吞掉）。加句点让引擎当作完整
    // 单词/句尾来发音，更稳定自然。
    let t = text;
    if (typeof t === 'string' && /^[\x20]*[A-Za-z][\x20]*$/.test(t)) {
      t = t.trim() + '.';
    }
    const doSpeak = (retry) => {
      try {
        const u = new SpeechSynthesisUtterance(t);
        u.lang = 'en-US';
        if (VOICE) u.voice = VOICE;
        u.rate = rate || 1;
        let started = false;
        u.onstart = () => { started = true; };
        u.onerror = (e) => {
          const code = (e && e.error) || '';
          if (code === 'interrupted' || code === 'canceled') return; // 主动取消，忽略
          const map = {
            'not-allowed': '浏览器禁止了语音播放，请检查站点声音权限，或点右上角「···」在浏览器里打开。',
            'audio-busy': '音频设备被占用，稍后再点一次 🔊。',
            'language-unavailable': '系统缺少英文语音包，请在系统「设置 → 时间和语言 → 语音」里安装英语语音。',
            'voice-unavailable': '英文语音不可用，请检查系统语音包。',
            'synthesis-failed': '系统语音引擎启动失败：重启设备，或改用 Chrome / Edge 打开再试。'
          };
          ttsWarn(map[code] || '朗读失败（' + code + '）：检查设备音量、静音键和系统英文语音包。');
        };
        speechSynthesis.speak(u);
        /* 自愈重试：TTS 引擎可能卡在「排队不出声」，或首次播放被拦截
           （iOS 上不报错、纯静默）。超时未出声 → 先补救：
           - 还在排队（pending）：cancel + resume 清队列重讲（Chrome 卡顿场景）
           - 彻底没启动（静默失败）：补解锁后重讲一次（iOS 拦截场景）
           上限 1 次自动重试，防死循环；仍失败则 onerror/ttsWarn 兜底。 */
        if (!retry) setTimeout(() => {
          if (started) return;
          const busy = speechSynthesis.speaking || speechSynthesis.pending;
          if (busy) {
            speechSynthesis.cancel();
            try { speechSynthesis.resume(); } catch (e) {}
          } else {
            unlockAudioNow();
          }
          doSpeak(true);
        }, 1200);
      } catch (e) { ttsWarn('语音启动异常，请刷新页面或换浏览器再试。'); }
    };
    try {
      // 有语音正在播/排队时，先 cancel 再延时播，避免 Chrome 下新语音被吞掉
      if (speechSynthesis.speaking || speechSynthesis.pending) {
        speechSynthesis.cancel();
        try { speechSynthesis.resume(); } catch (e) {}
        setTimeout(() => doSpeak(false), 80);
      } else {
        doSpeak(false);
      }
    } catch (e) { ttsWarn('语音引擎不可用，请换浏览器打开。'); }
  }
  /* iOS Safari 音频解锁：所有音频 API（speechSynthesis / HTMLAudio /
     AudioContext）必须在用户手势的同一事件循环里调用，否则静默拦截。
     解锁是「一次性」的——锁屏、切后台、系统打断都可能重新上锁，
     所以不设 once / 不设已解锁标志：每次点 🔊 都重新解锁一遍
     （speak 入口 + 页面级 pointerdown 都会调），
     静音片段极短，代价可忽略，彻底杜绝静默失败。 */
  function unlockAudioNow() {
    // 1. 解锁 speechSynthesis
    if (TTS_OK) {
      try { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); } catch (e) {}
    }
    // 2. 解锁 HTMLAudioElement（预生成 MP3 用这个）
    try {
      const a = new Audio();
      a.volume = 0;
      // 播放一个极短的静音片段（WAV data URI，兼容所有浏览器）
      a.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAAA';
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
    // 3. 解锁 Web AudioContext（音效用这个）
    try { const ctx = audioCtx(); if (ctx && ctx.state === 'suspended') ctx.resume(); } catch (e) {}
  }
  /* 页面级兜底：任何首次触摸/点击都尝试解锁（capture 阶段，先于业务逻辑） */
  document.addEventListener('pointerdown', unlockAudioNow, { capture: true });

  /* ---------------- 打卡（连续学习天数） ---------------- */
  const dayKey = off => {
    const d = new Date(Date.now() - (off || 0) * 86400000);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  };
  // dayKey 是「不补零」的 YYYY-M-D，直接按字符串比大小会错（如 "2026-12-5" 字面 < "2026-12-28"，
  // 但 12-5 早已过期）。到期判断一律走 dayNum 转「当地零点 UTC 序号」按数值比，跨年跨月跨天都对。
  function dayNum(s) {
    if (!s) return 0;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s).trim());
    if (!m) return 0;
    return Math.floor(new Date(+m[1], +m[2] - 1, +m[3]).getTime() / 86400000);
  }
  function streakDays() {
    const s = store.get('streak', { last: '', days: 0 });
    if (s.last !== dayKey(0)) {
      s.days = (s.last === dayKey(1)) ? s.days + 1 : 1;
      s.last = dayKey(0);
      store.set('streak', s);
    }
    return s.days;
  }

  /* ---------------- 勋章体系 ---------------- */
  const BADGES = [
    { id: 'first_quiz', icon: '🎯', name: '初来乍到', desc: '完成第一次测验' },
    { id: 'streak_3', icon: '🔥', name: '三日坚持', desc: '连续打卡 3 天' },
    { id: 'streak_7', icon: '💪', name: '七日习惯', desc: '连续打卡 7 天' },
    { id: 'streak_21', icon: '🏆', name: '二十一天', desc: '连续打卡 21 天' },
    { id: 'streak_100', icon: '👑', name: '百日勋章', desc: '连续打卡 100 天' },
    { id: 'words_50', icon: '📚', name: '学富五车', desc: '学习满 50 个单词' },
    { id: 'words_200', icon: '🎓', name: '词汇达人', desc: '学习满 200 个单词' },
    { id: 'perfect', icon: '💯', name: '满分选手', desc: '测验拿满分' },
    { id: 'night_owl', icon: '🌙', name: '夜猫子', desc: '晚上 10 点后学习' },
    { id: 'early_bird', icon: '🌅', name: '早起鸟', desc: '早上 7 点前学习' },
  ];
  function earnedBadges() { return store.get('badges', []); }
  function checkBadges() {
    const earned = new Set(earnedBadges());
    const newly = [];
    const has = id => earned.has(id);
    const grant = id => { if (!has(id)) { earned.add(id); newly.push(id); } };
    // 测验次数
    const quizCount = store.get('daily_total_quiz', 0);
    if (quizCount >= 1) grant('first_quiz');
    // 连续打卡
    const days = streakDays();
    if (days >= 3) grant('streak_3');
    if (days >= 7) grant('streak_7');
    if (days >= 21) grant('streak_21');
    if (days >= 100) grant('streak_100');
    // 学习词数（已测单元 × 平均词数，简化：用 stars 总数估算）
    let starsSum = 0;
    BOOKS.forEach(b => { if (b.ready) b.units.forEach((u, i) => { starsSum += store.get('stars_' + b.id + '_' + i, 0); }); });
    const wordsLearned = Math.round(starsSum / 3 * 15); // 粗略估算
    if (wordsLearned >= 50) grant('words_50');
    if (wordsLearned >= 200) grant('words_200');
    // 满分
    if (store.get('perfect_count', 0) >= 1) grant('perfect');
    // 时段
    const h = new Date().getHours();
    if (h >= 22) grant('night_owl');
    if (h < 7) grant('early_bird');
    if (newly.length) {
      store.set('badges', Array.from(earned));
      return newly;
    }
    return [];
  }
  function badgePopup(ids) {
    if (!ids || !ids.length) return;
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
    const cards = ids.map(id => {
      const b = BADGES.find(x => x.id === id);
      return b ? `<div style="text-align:center;background:#fff;border-radius:20px;padding:18px 22px;margin:8px;box-shadow:0 8px 30px rgba(0,0,0,.3);"><div style="font-size:52px;">${b.icon}</div><div style="font-weight:800;font-size:17px;margin-top:6px;">${b.name}</div><div style="font-size:13px;color:#888;margin-top:4px;">${b.desc}</div></div>` : '';
    }).join('');
    box.innerHTML = `<div style="display:flex;flex-wrap:wrap;justify-content:center;max-width:90vw;">${cards}</div>`;
    document.body.appendChild(box);
    sfxStar();
    box.addEventListener('click', () => box.remove());
    setTimeout(() => { if (box.parentNode) box.remove(); }, 3500);
  }

  /* ---------------- 简单路由 ---------------- */
  let view = { name: 'home' };
  let autoToken = 0;   // 连播/跟读的"代次"，切换页面或点按钮时 +1 使旧循环停止
  let following = false;
  function stopAuto() { autoToken++; following = false; stopAudio(); if (TTS_OK) speechSynthesis.cancel(); }
  function go(name, extra) {
    stopAuto();
    view = Object.assign({ name }, extra || {});
    render();
    window.scrollTo(0, 0);
    // 勋章检查（每次路由切换时）
    const newly = checkBadges();
    if (newly.length) setTimeout(() => badgePopup(newly), 400);
  }
  function render() {
    if (view.name === 'home') renderHome();
    else if (view.name === 'units') renderUnits();
    else if (view.name === 'unit') renderUnit();
    else if (view.name === 'quiz') renderQuiz();
    else if (view.name === 'exam') renderExam();
    else if (view.name === 'wrong') renderWrong();
    else if (view.name === 'homework') renderHomework();
    else if (view.name === 'report') renderReport();
    else if (view.name === 'dictation') renderDictation();
    else if (view.name === 'spell') renderSpellGame();
    else if (view.name === 'trace') renderTrace();
    else if (view.name === 'cloze') renderCloze();
    else if (view.name === 'review') renderReview();
  }

  /* ---------------- 数据 ---------------- */
  const book = id => BOOKS.find(b => b.id === id);
  function stageOf(id) {
    const n = parseInt(id, 10);
    if (n >= 10) return '高中';
    if (n >= 7) return '初中';
    return '小学';
  }
  function allReadyWords() {
    const r = [];
    BOOKS.forEach(b => { if (b.ready) b.units.forEach(u => (u.words || []).forEach(w => r.push(w))); });
    return r;
  }
  const dedupeByEn = arr => { const seen = new Set(); return arr.filter(w => !seen.has(w.en) && seen.add(w.en)); };

  /* ---------------- 作业与学习记录 ---------------- */
  const hwKey = () => 'hw_' + dayKey(0);
  const dailyKey = () => 'daily_' + dayKey(0);
  function logActivity(type) {
    const d = store.get(dailyKey(), { quiz: 0, dictation: 0, spell: 0, trace: 0, cloze: 0, review: 0 });
    d[type] = (d[type] || 0) + 1;
    store.set(dailyKey(), d);
    if (type === 'quiz') store.set('daily_total_quiz', store.get('daily_total_quiz', 0) + 1);
  }
  const homeworkList = () => (typeof HOMEWORK !== 'undefined' ? HOMEWORK : []);
  function getHomework() {
    const done = store.get(hwKey(), {});
    return homeworkList().map(t => Object.assign({}, t, { done: !!done[t.id] }));
  }
  function toggleHomework(id) {
    const done = store.get(hwKey(), {});
    done[id] = !done[id];
    store.set(hwKey(), done);
  }
  function markHomeworkDone(id) {
    const done = store.get(hwKey(), {});
    done[id] = true;
    store.set(hwKey(), done);
  }
  function autoMarkHomework(book, unit, action) {
    const idx = typeof unit === 'number' ? unit : -1;
    homeworkList().forEach(t => {
      if (t.book === book && (idx < 0 || t.unit === idx) && t.action === action) markHomeworkDone(t.id);
    });
  }
  function homeworkProgress() {
    const list = getHomework();
    if (!list.length) return { done: 0, total: 0 };
    const done = list.filter(t => t.done).length;
    return { done, total: list.length };
  }

  /* ---------------- 学习报告数据 ---------------- */
  function reportStats() {
    let totalUnits = 0, tested = 0, mastered = 0, starsSum = 0;
    BOOKS.forEach(b => {
      if (!b.ready) return;
      b.units.forEach((u, i) => {
        if (!u.words || !u.words.length) return;
        totalUnits++;
        const s = store.get('stars_' + b.id + '_' + i, 0);
        if (s) { tested++; starsSum += s; if (s === 3) mastered++; }
      });
    });
    return { totalUnits, tested, mastered, starsSum, wrong: store.get('wrong', []).length, streak: streakDays() };
  }
  function weekActivity() {
    const arr = [];
    for (let i = 6; i >= 0; i--) {
      const d = store.get('daily_' + dayKey(i), { quiz: 0, dictation: 0, spell: 0, trace: 0, cloze: 0, review: 0 });
      arr.push({ date: dayKey(i), total: (d.quiz || 0) + (d.dictation || 0) + (d.spell || 0) + (d.trace || 0) + (d.cloze || 0) + (d.review || 0) });
    }
    return arr;
  }
  function normalizeAns(s) {
    return String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'\-\s]/g, '').trim().replace(/\s+/g, ' ');
  }

  /* ---------------- 复习反馈闭环（会/不确定/忘记 三档自评 + 间隔复习） ---------------- */
  // Leitner 式间隔：box 越大越熟、间隔越长；「会」升一格、「不确定」降一格(底1)、「忘了」归零立刻再排。
  // dayKey(off) 是「往前 off 天」，所以「N 天后」要传负数。
  const REVIEW_INTERVALS = [0, 1, 3, 7, 16, 30];
  function reviewKey(type, en) { return type + ':' + normalizeAns(en); }
  function rateReview(type, en, zh, rating) {
    const key = reviewKey(type, en);
    const m = store.get('review', {});
    const it = m[key] || { box: 0, reviewed: 0 };
    it.reviewed = (it.reviewed || 0) + 1;
    it.en = en; it.zh = zh; it.type = type;
    if (rating === 'forget') { it.box = 0; it.dueDate = dayKey(0); }
    // 不确定：降一格（floor 1），别把已建立的间隔进度一把清零——避免高 box 词在
    // 「不确定↔会」之间反复横跳、间隔在 1 天/16 天之间剧烈抖动。
    else if (rating === 'unsure') { it.box = Math.max((it.box || 0) - 1, 1); it.dueDate = dayKey(-REVIEW_INTERVALS[it.box]); }
    else { it.box = Math.min((it.box || 0) + 1, 5); it.dueDate = dayKey(-REVIEW_INTERVALS[it.box]); }
    m[key] = it;
    store.set('review', m);
  }
  function reviewDue() {
    const m = store.get('review', {});
    const today = dayNum(dayKey(0));
    return Object.keys(m).filter(k => m[k].dueDate && dayNum(m[k].dueDate) <= today)
      .map(k => Object.assign({ key: k }, m[k]));
  }
  function reviewDueCount() { return reviewDue().length; }
  function rateSectionHtml(items, type) {
    if (!items || !items.length) return '';
    const cur = store.get('review', {});
    return '<div class="ratesec"><div class="ratetit">🧠 标一下掌握度（决定下次复习时间）</div>' +
      items.map(it => {
        const key = reviewKey(type, it.en);
        const st = cur[key];
        const sel = st ? (st.box === 0 ? 'forget' : st.box === 1 ? 'unsure' : 'know') : '';
        const en = esc(it.en); const zh = esc(it.zh || '');
        const emoji = it.emoji ? ' ' + esc(it.emoji) : '';
        return '<div class="rateitem">' +
          '<span class="ren">' + en + emoji + '</span><span class="rzh">' + zh + '</span>' +
          '<div class="ratebtns" data-type="' + type + '" data-en="' + en + '" data-zh="' + zh + '">' +
            '<button data-r="know"' + (sel === 'know' ? ' class="on"' : '') + '>会 ✅</button>' +
            '<button data-r="unsure"' + (sel === 'unsure' ? ' class="on"' : '') + '>不确定 🤔</button>' +
            '<button data-r="forget"' + (sel === 'forget' ? ' class="on"' : '') + '>忘了 🔁</button>' +
          '</div></div>';
      }).join('') + '</div>';
  }
  function bindRateSection() {
    $all('.ratebtns').forEach(div => {
      div.addEventListener('click', e => {
        const b = e.target.closest('button[data-r]'); if (!b) return;
        rateReview(div.dataset.type, div.dataset.en, div.dataset.zh, b.dataset.r);
        $all('button', div).forEach(x => x.classList.remove('on'));
        b.classList.add('on');
      });
    });
  }

  /* ---------------- 首页 ---------------- */
  /* 版次标签：从 book.edition 推导，首页册按钮上一眼看出哪本是新教材哪本是旧版。
     换新版时只需把 data.js 的 edition 改成「译林版 · 新教材（2026秋）」格式即自动更新。 */
  function editionTag(b) {
    const m = /新教材（(\d{4})(秋|春)）/.exec(b.edition || '');
    return m ? m[1] + m[2] + '新版' : '旧版待换';
  }

  function renderHome() {
    const days = streakDays();
    const wrong = store.get('wrong', []);
    const hw = homeworkProgress();
    const stage = view.stage || '小学';
    const firstReady = BOOKS.find(b => b.ready);
    app.innerHTML = `
      <div class="topbar"><div></div><div class="title">📘 英语预习小助手</div><div class="streak${[3, 7, 21, 50, 100, 365].includes(days) ? ' milestone' : ''}">🔥${days}天</div></div>
      ${TTS_OK ? '' : '<div class="warn">⚠️ 当前浏览器不支持发音，请用 Edge / Chrome / Safari 打开</div>'}
      ${hw.total ? `
        <div class="card hwcard" id="hwCard">
          <div class="hwinfo">
            <div class="hwtit">📋 今日作业</div>
            <div class="hwsub">${hw.done === hw.total ? '全部完成！太棒了' : '还有 ' + (hw.total - hw.done) + ' 项未完成'}</div>
          </div>
          <div class="hwprog">${hw.done}/${hw.total}</div>
        </div>` : ''}
      <div class="stagetabs">${['小学', '初中', '高中'].map(s => `<button class="stab${s === stage ? ' active' : ''}" data-stage="${s}">${s}</button>`).join('')}</div>
      <div class="grid">${BOOKS.filter(b => stageOf(b.id) === stage).map(b => `
        <button class="book${b.ready ? '' : ' lock'}" data-book="${b.id}">
          <div>${esc(b.name)}</div>
          <div class="bsub">${b.ready ? '✅ 已录入 · ' + editionTag(b) : '待录入'}</div>
        </button>`).join('')}
      </div>
      <div class="section-title">工具</div>
      <div class="tools">
        <button class="tool primary" id="toolHw"><span class="ticon">📋</span>作业本</button>
        <button class="tool alt" id="toolReport"><span class="ticon">📊</span>学习报告</button>
        <button class="tool" id="toolDict"${firstReady ? '' : ' disabled'}><span class="ticon">✍️</span>听写</button>
        <button class="tool" id="toolSpell"${firstReady ? '' : ' disabled'}><span class="ticon">🎮</span>拼词</button>
        <button class="tool" id="toolTrace"${firstReady ? '' : ' disabled'}><span class="ticon">✏️</span>书写</button>
        <button class="tool" id="toolCloze"${firstReady ? '' : ' disabled'}><span class="ticon">🧩</span>填空</button>
        <button class="tool" id="toolReview"><span class="ticon">🔄</span>复习${reviewDueCount() ? '<span class="badge">' + reviewDueCount() + '</span>' : ''}</button>
      </div>
      ${wrong.length ? `<button class="btn wrongbtn" id="wrongBtn">📒 错题本（${wrong.length} 个词）</button>` : ''}
      <div class="tip">点单词卡、课文句子即可发音<br>在微信里打开若没有声音，请点右上角「···」→ 在浏览器打开</div>`;
    $all('.book').forEach(el => el.addEventListener('click', () => go('units', { book: el.dataset.book })));
    $all('.stab').forEach(el => el.addEventListener('click', () => go('home', { stage: el.dataset.stage })));
    const wb = $('#wrongBtn'); if (wb) wb.addEventListener('click', () => go('wrong'));
    const hwc = $('#hwCard'); if (hwc) hwc.addEventListener('click', () => go('homework'));
    $('#toolHw').addEventListener('click', () => go('homework'));
    $('#toolReport').addEventListener('click', () => go('report'));
    if (firstReady) {
      $('#toolDict').addEventListener('click', () => go('units', { book: firstReady.id, mode: 'dictation' }));
      $('#toolSpell').addEventListener('click', () => go('units', { book: firstReady.id, mode: 'spell' }));
      $('#toolTrace').addEventListener('click', () => go('units', { book: firstReady.id, mode: 'trace' }));
      $('#toolCloze').addEventListener('click', () => go('units', { book: firstReady.id, mode: 'cloze' }));
    }
    $('#toolReview').addEventListener('click', () => go('review'));
  }

  /* ---------------- 单元列表 ---------------- */
  function renderUnits() {
    const b = book(view.book); if (!b) return go('home');
    if (!b.units || !b.units.length) {
      app.innerHTML = `
        <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">${esc(b.name)}</div><div></div></div>
        <div class="card empty">这一册的内容还没录入。<br><br>等有课本了，再让澳牛补上 🙂</div>`;
      $('#bk').addEventListener('click', () => go('home'));
      return;
    }
    const mode = view.mode || '';
    const modeNames = { dictation: '听写', spell: '拼词游戏', trace: '书写练习', cloze: '填空练习' };
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">${esc(b.name)}</div><div></div></div>
      ${mode ? `<div class="card" style="padding:12px 16px;font-size:14px;color:#666;text-align:center;margin-bottom:12px;">请选择一课开始${esc(modeNames[mode] || mode)}</div>` : ''}
      ${!mode && b.units.some(u => u.words && u.words.length) ? `
        <div class="actbar">
          <button class="btn" id="bookQuiz">🎯 全册总测</button>
        </div>` : ''}
      <div class="list">${b.units.map((u, i) => {
        const st = store.get('stars_' + b.id + '_' + i, 0);
        return `<button class="unit" data-i="${i}">
          <span>${esc(u.title)}</span>
          <span class="stars">${st ? '⭐'.repeat(st) + '☆'.repeat(3 - st) : '未测试'}</span>
        </button>`;
      }).join('')}
      </div>`;
    $('#bk').addEventListener('click', () => go('home'));
    const bq = $('#bookQuiz');
    if (bq) bq.addEventListener('click', () => go('quiz', { book: b.id, unit: 'all' }));
    $all('.unit').forEach(el => el.addEventListener('click', () => {
      const i = +el.dataset.i;
      if (mode === 'dictation') go('dictation', { book: b.id, unit: i });
      else if (mode === 'spell') go('spell', { book: b.id, unit: i });
      else if (mode === 'trace') go('trace', { book: b.id, unit: i });
      else if (mode === 'cloze') go('cloze', { book: b.id, unit: i });
      else go('unit', { book: b.id, unit: i, tab: 'words', wi: 0 });
    }));
  }

  /* ---------------- 单元页（单词卡 / 课文跟读 两个标签） ---------------- */
  function renderUnit() {
    const b = book(view.book);
    const u = b && b.units && b.units[view.unit];
    if (!u) return go('units', { book: view.book });
    const tab = view.tab || 'words';
    const st = store.get('stars_' + b.id + '_' + view.unit, 0);
    const hasWords = !!(u.words && u.words.length);
    const hasSents = !!(u.sentences && u.sentences.length);
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">${esc(u.title)}</div>
        <div class="stars sm">${'⭐'.repeat(st)}${'☆'.repeat(3 - st)}</div></div>
      ${(hasWords || hasSents) ? `
        <div class="tabs">
          <button class="tab${tab === 'words' ? ' on' : ''}" data-t="words" ${hasWords ? '' : 'disabled'}>🃏 单词卡</button>
          <button class="tab${tab === 'sent' ? ' on' : ''}" data-t="sent" ${hasSents ? '' : 'disabled'}>📖 课文跟读</button>
        </div>
        <div id="tabbody"></div>
        ${hasWords ? `
          <button class="btn big" id="quizBtn">🎯 测一测</button>
          <div class="row" style="margin-top:4px;">
            <button class="btn ghost small" id="dictBtn">✍️ 听写</button>
            <button class="btn ghost small" id="spellBtn">🎮 拼词</button>
            <button class="btn ghost small" id="traceBtn">✏️ 书写</button>
          </div>` : ''}
        ${hasSents ? `<button class="btn ghost big" id="clozeBtn" style="margin-top:4px;">🧩 填空</button>` : ''}
        ${(hasWords || hasSents) ? `<button class="btn alt big" id="examBtn" style="margin-top:4px;">📄 综合测试</button>` : ''}
      ` : `
        <div class="card empty">这一课的内容还没录入。<br><br>让爸爸妈妈打开 <b>data.js</b>，<br>照着《三年级上册》的格式添加就行 🙂</div>
      `}`;
    $('#bk').addEventListener('click', () => go('units', { book: b.id }));
    $all('.tab').forEach(el => el.addEventListener('click', () => {
      if (el.disabled) return;
      view.tab = el.dataset.t; stopAuto(); render();
    }));
    const qb = $('#quizBtn'); if (qb) qb.addEventListener('click', () => go('quiz', { book: b.id, unit: view.unit }));
    const dict = $('#dictBtn'); if (dict) dict.addEventListener('click', () => go('dictation', { book: b.id, unit: view.unit }));
    const spell = $('#spellBtn'); if (spell) spell.addEventListener('click', () => go('spell', { book: b.id, unit: view.unit }));
    const trace = $('#traceBtn'); if (trace) trace.addEventListener('click', () => go('trace', { book: b.id, unit: view.unit }));
    const cloze = $('#clozeBtn'); if (cloze) cloze.addEventListener('click', () => go('cloze', { book: b.id, unit: view.unit }));
    const exam = $('#examBtn'); if (exam) exam.addEventListener('click', () => go('exam', { book: b.id, unit: view.unit }));
    if (hasWords || hasSents) {
      if (tab === 'words' && hasWords) renderWords(); else if (hasSents) renderSents();
    }
  }

  /* ---------------- 单词卡 ---------------- */
  function renderWords() {
    const u = book(view.book).units[view.unit];
    const ws = u.words;
    const i = Math.min(Math.max(view.wi || 0, 0), ws.length - 1);
    view.wi = i;
    const w = ws[i];
    $('#tabbody').innerHTML = `
      <div class="card wordcard" id="wcard">
        <div class="emoji">${esc(w.emoji || '🔤')}</div>
        <div class="wen">${esc(w.en)}</div>
        ${w.ph ? `<div class="wph">${esc(w.ph)}</div>` : ''}
        <div class="wzh">${esc(w.zh)}</div>
        ${w.ex ? `<div class="wex"><button class="mini" id="exBtn">🔊 ${esc(w.ex)}</button></div>` : ''}
        <div class="counter">${i + 1} / ${ws.length} · 点卡片听发音</div>
      </div>
      <div class="row">
        <button class="round" id="prev" ${i === 0 ? 'disabled' : ''}>⬅️</button>
        <button class="btn" id="say">🔊 听</button>
        <button class="btn${slowMode ? ' alt' : ' ghost'}" id="slow">${slowMode ? '🐢 稍慢中' : '🐢 稍慢'}</button>
        <button class="round" id="next" ${i === ws.length - 1 ? 'disabled' : ''}>➡️</button>
      </div>
      <button class="btn ghost big" id="auto">▶️ 从这张卡连播</button>`;
    speak(w.en, playRate());
    $('#wcard').addEventListener('click', () => { stopAuto(); speak(w.en, playRate()); });
    const ex = $('#exBtn'); if (ex) ex.addEventListener('click', e => { e.stopPropagation(); stopAuto(); speak(w.ex, playRate()); });
    $('#say').addEventListener('click', () => { stopAuto(); speak(w.en, playRate()); });
    $('#slow').addEventListener('click', () => {
      slowMode = !slowMode;
      store.set('slow', slowMode);
      stopAuto();
      renderWords(); // 重新渲染按钮状态，并立即用新语速朗读一遍
    });
    $('#prev').addEventListener('click', () => { stopAuto(); view.wi = i - 1; renderWords(); });
    $('#next').addEventListener('click', () => { stopAuto(); view.wi = i + 1; renderWords(); });
    $('#auto').addEventListener('click', autoPlay);
  }
  function autoPlay() {
    const ws = book(view.book).units[view.unit].words;
    const tok = ++autoToken;
    let i = view.wi || 0;
    (function step() {
      if (tok !== autoToken) return;
      if (i >= ws.length) { view.wi = 0; renderWords(); return; }
      view.wi = i;
      renderWords();
      setTimeout(() => { if (tok !== autoToken) return; i++; step(); }, 2400);
    })();
  }

  /* ---------------- 课文跟读 ---------------- */
  let showZh = false;
  let slowMode = store.get('slow', false); // 慢速模式：全局记忆，下次打开仍然生效
  const playRate = () => slowMode ? 0.9 : 1;
  function renderSents() {
    const u = book(view.book).units[view.unit];
    const ss = u.sentences || [];
    const ps = u.phrases || [];
    $('#tabbody').innerHTML = `
      <div class="row between">
        <button class="btn small ${showZh ? 'alt' : 'ghost'}" id="zhBtn">🇨🇳 中文：${showZh ? '显示中' : '已隐藏'}</button>
        <button class="btn small ${slowMode ? 'alt' : 'ghost'}" id="slowBtn">${slowMode ? '🐢 稍慢' : '🐇 正常'}</button>
      </div>
      <div class="slist">${ss.map((s, i) => `
        <div class="card sent" data-i="${i}">
          <div class="sen">${esc(s.en)}${showZh ? `<span class="szh">${esc(s.zh)}</span>` : ''}</div>
          <button class="mini" data-play="${i}">🔊</button>
        </div>`).join('')}
      </div>
      <button class="btn big" id="follow">🎙 跟读模式</button>
      <div class="tip">点句子单独听 · 跟读模式：播放一句 → 停 5 秒等你读 → 自动下一句</div>
      ${ps.length ? `
      <div class="section-title">📌 重点短语</div>
      <div class="slist">${ps.map((p, i) => `
        <div class="card sent" data-p="${i}">
          <div class="sen">${esc(p.en)}${showZh ? `<span class="szh">${esc(p.zh)}</span>` : ''}</div>
          <button class="mini" data-pp="${i}">🔊</button>
        </div>`).join('')}
      </div>` : ''}`;
    const rate = playRate();
    $('#zhBtn').addEventListener('click', () => { showZh = !showZh; renderSents(); });
    $('#slowBtn').addEventListener('click', () => { slowMode = !slowMode; store.set('slow', slowMode); renderSents(); });
    $all('[data-play]', $('#tabbody')).forEach(el => el.addEventListener('click', e => {
      e.stopPropagation(); speak(ss[+el.dataset.play].en, rate);
    }));
    $all('.sent[data-i]', $('#tabbody')).forEach(el => el.addEventListener('click', () =>
      speak(ss[+el.dataset.i].en, rate)));
    $all('[data-pp]', $('#tabbody')).forEach(el => el.addEventListener('click', e => {
      e.stopPropagation(); speak(ps[+el.dataset.pp].en, rate);
    }));
    $all('.sent[data-p]', $('#tabbody')).forEach(el => el.addEventListener('click', () =>
      speak(ps[+el.dataset.p].en, rate)));
    $('#follow').addEventListener('click', () => {
      if (following) { stopAuto(); renderSents(); return; }
      following = true;
      followMode();
    });
  }
  function followMode() {
    const ss = book(view.book).units[view.unit].sentences || [];
    if (!ss.length) { following = false; return; }
    const rate = playRate();
    const tok = autoToken;
    const rows = $all('.sent', $('#tabbody'));
    const btn = $('#follow');
    let i = 0;
    const phase = t => { if (btn) btn.textContent = t; };
    rows.forEach(r => r.classList.remove('cur'));
    (function step() {
      if (tok !== autoToken) return;
      if (i >= ss.length) {
        rows.forEach(r => r.classList.remove('cur'));
        following = false;
        phase('🎉 跟读完成！再点一下重新开始');
        return;
      }
      if (rows[i]) rows[i].classList.add('cur');
      phase(`🔊 正在读第 ${i + 1}/${ss.length} 句`);
      speak(ss[i].en, rate);
      const readMs = Math.max(2000, ss[i].en.split(/\s+/).length * 400);
      setTimeout(() => {
        if (tok !== autoToken) return;
        phase(`⏳ 轮到你读第 ${i + 1}/${ss.length} 句啦（5 秒）`);
        setTimeout(() => {
          if (tok !== autoToken) return;
          if (rows[i]) rows[i].classList.remove('cur');
          i++; step();
        }, 5000);
      }, readMs);
    })();
  }

  /* ---------------- 测一测 ---------------- */
  const ABSTRACT_EMOJI = /[❓➕👉⏰🍽🙋🌈🤔🚫✅❌🎨🔤📝🔢👌😮🤲🙇💬🛠️🩺🎁🙌]/; // 太抽象的表情不用于"看图选词"
  function buildQuestions(pool, distract) {
    return shuffle(pool).slice(0, Math.min(10, pool.length)).map(w => {
      const others = shuffle(distract.filter(x => x.en !== w.en && x.zh !== w.zh)).slice(0, 3);
      const opts = shuffle([w].concat(others));
      const types = ['listen', 'read'];
      if (w.emoji && !ABSTRACT_EMOJI.test(w.emoji)) types.push('emoji');
      return { w, opts, type: types[Math.floor(Math.random() * types.length)] };
    }).filter(q => q.opts.length >= 2);
  }
  function renderQuiz() {
    if (view.book === 'wrong') {
      const pool = store.get('wrong', []).map(w => ({ en: w.en, zh: w.zh, emoji: w.emoji }));
      view.qs = buildQuestions(pool, pool.length >= 4 ? pool : dedupeByEn(allReadyWords()));
    } else {
      let pool, dp;
      if (view.unit === 'all') {
        const b = book(view.book);
        pool = [];
        b.units.forEach(u => { if (u.words) pool = pool.concat(u.words); });
        pool = dedupeByEn(pool);
        dp = pool.length >= 4 ? pool : dedupeByEn(allReadyWords().concat(pool));
      } else {
        const u = book(view.book).units[view.unit];
        pool = (u && u.words) || [];
        dp = pool.length >= 4 ? pool : dedupeByEn(allReadyWords().concat(pool));
      }
      view.qs = buildQuestions(pool, dp);
    }
    view.qi = 0; view.ok = 0; view.wr = [];
    renderQuizQ();
  }
  function renderQuizQ() {
    const q = view.qs[view.qi];
    if (!q) return renderResult();
    const total = view.qs.length;
    let body = '';
    if (q.type === 'listen') {
      body = `<div class="bigsound" id="qplay">🔊</div>
        <div class="tip" style="margin-top:10px">听发音，选出你听到的单词</div>
        <div class="opts">${q.opts.map((o, j) => `<button class="opt" data-j="${j}">${esc(o.en)}</button>`).join('')}</div>`;
    } else if (q.type === 'read') {
      body = `<div class="qword">${esc(q.w.en)}</div>
        <div class="tip" style="margin-top:10px">这个词是什么意思？</div>
        <div class="opts">${q.opts.map((o, j) => `<button class="opt" data-j="${j}">${esc(o.zh)}</button>`).join('')}</div>`;
    } else {
      body = `<div class="qemoji">${esc(q.w.emoji)}</div>
        <div class="tip" style="margin-top:10px">它对应的英文单词是？</div>
        <div class="opts">${q.opts.map((o, j) => `<button class="opt" data-j="${j}">${esc(o.en)}</button>`).join('')}</div>`;
    }
    const isWrong = view.book === 'wrong';
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button>
        <div class="title">🎯 ${isWrong ? '错题重练' : '测一测'} ${view.qi + 1}/${total}</div>
        <div class="streak">✅${view.ok}</div></div>
      <div class="card qcard">${body}</div>`;
    $('#bk').addEventListener('click', () => {
      if (isWrong) go('wrong');
      else if (view.unit === 'all') go('units', { book: view.book });
      else go('unit', { book: view.book, unit: view.unit, tab: 'words', wi: 0 });
    });
    if (q.type === 'listen') {
      $('#qplay').addEventListener('click', () => speak(q.w.en, playRate()));
      const tok = autoToken;
      setTimeout(() => { if (tok === autoToken) speak(q.w.en, playRate()); }, 350);
    }
    $all('.opt').forEach(el => el.addEventListener('click', () => answer(+el.dataset.j)));
  }
  function answer(j) {
    const q = view.qs[view.qi];
    const right = q.opts[j].en === q.w.en;
    const els = $all('.opt');
    els.forEach((el, k) => {
      el.disabled = true;
      if (q.opts[k].en === q.w.en) el.classList.add('right');
    });
    if (right) { view.ok++; sfxRight(); }
    else {
      els[j].classList.add('wrong');
      sfxWrong();
      speak(q.w.en, playRate()); // 把正确答案读一遍
      view.wr.push(q.w);
      addWrong(q.w);
    }
    if (view.book === 'wrong' && right) removeWrong(q.w.en);
    const tok = autoToken;
    setTimeout(() => { if (tok === autoToken) { view.qi++; renderQuizQ(); } }, right ? 750 : 1800);
  }
  /* ---------------- 综合测试（整卷：6 题型 + 在线判分 + 打印/下载 PDF） ---------------- */
  function buildExam(b, ui) {
    const u = b.units[ui];
    const noStar = w => w && w.en && !/^\s*\*/.test(w.en) && w.zh;
    const words = (u.words || []).slice().filter(noStar);
    const sentences = (u.sentences || []).slice();
    const global = dedupeByEn(allReadyWords());
    const pool = dedupeByEn(words.concat(global)).filter(noStar);   // 干扰项池：本单元 + 全册（排除带 * 脏词）
    const pick = (arr, n) => shuffle(arr).slice(0, Math.min(n, arr.length));

    // 选择题生成器：正确答案 + 3 干扰，记录答案下标；src 可选（C 题只从带音标的词里挑）
    function mc(make, src) {
      return pick(src || words, 8).map(w => {
        const o = make(w);
        const items = shuffle([Object.assign({ t: o.ans }, { correct: true })]
          .concat(o.distract.map(t => ({ t, correct: false }))));
        return { q: o.q, opts: items, ansIdx: items.findIndex(x => x.correct) };
      }).filter(q => q.opts.length >= 2);
    }
    // ① 看英文选中文
    const A = mc(w => ({ q: w.en, ans: w.zh,
      distract: pick(pool.filter(x => x.zh !== w.zh), 3).map(x => x.zh) }));
    // ② 看中文选英文
    const B = mc(w => ({ q: w.zh, ans: w.en,
      distract: pick(pool.filter(x => x.en !== w.en), 3).map(x => x.en) }));
    // ③ 选正确音标（只从带音标的词出题，避免正确项为空）
    const phWords = words.filter(w => w.ph && w.ph.trim());
    const C = mc(w => ({ q: w.en, ans: w.ph,
      distract: pick(pool.filter(x => x.ph && x.ph !== w.ph && x.en !== w.en), 3).map(x => x.ph) }), phWords);
    // ④ 看中文写单词（短语按空格/连字符分词给分）
    const D = pick(words, 8).map(w => ({
      q: w.zh, ans: w.en.toLowerCase(),
      tokens: w.en.toLowerCase().split(/[\s-]+/).filter(Boolean),
      ph: w.ph || ''
    }));
    // ⑤ 课文填空（句子随机挖 1 个词，留一个输入框；用词在句中的真实偏移切前后文）
    const cands = sentences.filter(s => s.en.trim().split(/\s+/).length >= 3);
    const E = pick(cands, 5).map(s => {
      const m = [];
      let re = /\S+/g, hit;
      while ((hit = re.exec(s.en))) m.push({ start: hit.index, end: hit.index + hit[0].length });
      if (!m.length) return null;
      const tok = m[pick(m.map((_, i) => i), 1)[0]];
      return {
        before: s.en.slice(0, tok.start),
        after: s.en.slice(tok.end),
        ans: s.en.slice(tok.start, tok.end).toLowerCase(),
        zh: s.zh, full: s.en
      };
    }).filter(Boolean);
    // ⑥ 英译中（句子）
    const F = pick(sentences, 5).map(s => ({ en: s.en, zh: s.zh }));
    return { A, B, C, D, E, F, title: u.title };
  }

  function renderExam() {
    const b = book(view.book);
    const u = b && b.units && b.units[view.unit];
    if (!u || ((!u.words || !u.words.length) && (!u.sentences || !u.sentences.length)))
      return go('units', { book: view.book });
    view.exam = buildExam(b, view.unit);
    examRender();
  }

  function examSecHtml(ex, id) {
    let n = 0;
    return ex.map((q, i) => {
      n++;
      if (id === 'A' || id === 'B' || id === 'C') {
        const lab = id === 'C' ? '选出正确的音标' : (id === 'A' ? '选出正确的中文意思' : '选出正确的英文单词');
        return '<div class="exq"><span class="exno">' + n + '</span><div class="exqbody">' +
          '<div class="exqtext">' + esc(lab) + '：<b>' + esc(q.q) + '</b></div>' +
          '<div class="exopts">' + q.opts.map((o, j) =>
            '<button class="exopt" data-i="' + i + '" data-j="' + j + '">' + 'ABCD'[j] + '. ' + esc(o.t) + '</button>'
          ).join('') + '</div>' +
          '<div class="exans" data-i="' + i + '"></div></div></div>';
      }
      if (id === 'D') {
        return '<div class="exq"><span class="exno">' + n + '</span><div class="exqbody">' +
          '<div class="exqtext">' + esc(q.q) + (q.ph ? ' <span class="exph">' + esc(q.ph) + '</span>' : '') + '</div>' +
          '<input class="exinput" data-i="' + i + '" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="写出英文单词 / 短语">' +
          '<div class="exans" data-i="' + i + '"></div></div></div>';
      }
      if (id === 'E') {
        return '<div class="exq"><span class="exno">' + n + '</span><div class="exqbody">' +
          '<div class="exqtext">' + esc(q.before) + ' <input class="exinput mid" data-i="' + i + '" type="text" autocomplete="off" autocapitalize="off" placeholder="？">' +
          esc(q.after) + '</div>' +
          '<div class="exzh">（' + esc(q.zh) + '）</div>' +
          '<div class="exans" data-i="' + i + '"></div></div></div>';
      }
      if (id === 'F') {
        return '<div class="exq"><span class="exno">' + n + '</span><div class="exqbody">' +
          '<div class="exqtext">' + esc(q.en) + '</div>' +
          '<input class="exinput zh" data-i="' + i + '" type="text" autocomplete="off" placeholder="翻译成中文">' +
          '<div class="exans" data-i="' + i + '"></div></div></div>';
      }
      return '';
    }).join('');
  }

  function examRender() {
    const b = book(view.book);
    const ex = view.exam;
    const secs = [
      ['A', '一、看英文，选中文', ex.A],
      ['B', '二、看中文，选英文', ex.B],
      ['C', '三、选出正确的音标', ex.C],
      ['D', '四、看中文写单词', ex.D],
      ['E', '五、课文填空', ex.E],
      ['F', '六、英译中', ex.F]
    ].filter(s => s[2] && s[2].length);
    const dateStr = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
    app.innerHTML =
      '<div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">综合测试</div>' +
      '<button class="back" id="regen" title="换一套题">🔁</button></div>' +
      '<div class="paper" id="paper">' +
        '<div class="paper-head">' +
          '<div class="paper-bk">' + esc(b.name) + '</div>' +
          '<div class="paper-tt">' + esc(ex.title) + '</div>' +
          '<div class="paper-sub">综合测试卷 · 共 ' + secs.length + ' 大题 · ' + esc(dateStr) + '</div>' +
          '<div class="paper-line">班级：__________　姓名：__________　得分：__________</div>' +
        '</div>' +
        secs.map(([id, tit, arr]) =>
          '<section class="exsec" data-id="' + id + '">' +
            '<div class="exsect">' + esc(tit) + '（每题 2 分，共 ' + arr.length * 2 + ' 分）</div>' +
            examSecHtml(arr, id) + '</section>').join('') +
        '<div class="paper-foot">— 英语预习小助手 · 澳牛制作 —</div>' +
      '</div>' +
      '<div class="row" id="exacts">' +
        '<button class="btn" id="examGrade">✅ 判分</button>' +
        '<button class="btn ghost" id="examPdf">⬇️ 下载 PDF</button>' +
        '<button class="btn ghost" id="examPrint">🖨️ 打印</button>' +
      '</div>' +
      '<div id="exscore"></div>' +
      '<div class="tip">做完点「判分」自动批改；「下载 PDF / 打印」可保存或另存为 PDF 文件。</div>';

    $('#bk').addEventListener('click', () => go('unit', { book: b.id, unit: view.unit, tab: 'words', wi: 0 }));
    $('#regen').addEventListener('click', () => { view.exam = buildExam(b, view.unit); examRender(); });
    $('#examGrade').addEventListener('click', examGrade);
    $('#examPdf').addEventListener('click', examDownload);
    $('#examPrint').addEventListener('click', () => { window.print(); });
    // 选择题：点选标记（可重选）
    $all('.exopt').forEach(el => el.addEventListener('click', () => {
      const i = el.dataset.i, secEl = el.closest('.exsec');
      $all('.exopt[data-i="' + i + '"]', secEl).forEach(o => o.classList.remove('sel'));
      el.classList.add('sel');
    }));
    window.__EP_EXAM = ex;   // 调试钩子：暴露当前卷（含正确答案），供自动化验证判分
  }

  function examGrade() {
    const ex = view.exam;
    let correct = 0, total = 0;
    const sec = id => $('.exsec[data-id="' + id + '"]');
    const mark = (ansEl, isRight) => {
      total++;
      ansEl.classList.add(isRight ? 'ok' : 'bad');
      ansEl.textContent = isRight ? '✓' : '✗';
      if (isRight) correct++;
    };
    // 选择题 A/B/C
    ['A', 'B', 'C'].forEach(id => {
      (ex[id] || []).forEach((q, i) => {
        const btns = $all('.exopt[data-i="' + i + '"]', sec(id));
        const selBtn = btns.find(o => o.classList.contains('sel'));
        const ok = !!(selBtn && +selBtn.dataset.j === q.ansIdx);
        mark(sec(id).querySelector('.exans[data-i="' + i + '"]'), ok);
      });
    });
    // 书写 D
    (ex.D || []).forEach((q, i) => {
      const inp = sec('D').querySelector('.exinput[data-i="' + i + '"]');
      const val = ((inp && inp.value) || '').trim().replace(/\s+/g, ' ').toLowerCase();
      const ok = val === q.ans || q.tokens.every(t => val.indexOf(t) > -1);
      mark(sec('D').querySelector('.exans[data-i="' + i + '"]'), ok);
    });
    // 填空 E
    (ex.E || []).forEach((q, i) => {
      const inp = sec('E').querySelector('.exinput[data-i="' + i + '"]');
      const val = ((inp && inp.value) || '').trim().toLowerCase().replace(/[’'`]/g, '');
      const ans = q.ans.replace(/[’'`]/g, '');
      const ok = val === ans;
      mark(sec('E').querySelector('.exans[data-i="' + i + '"]'), ok);
    });
    // 翻译 F（无法机器判分：填了即给分，提示家长核对）
    (ex.F || []).forEach((q, i) => {
      const inp = sec('F').querySelector('.exinput[data-i="' + i + '"]');
      const ok = ((inp && inp.value) || '').trim().length >= 2;
      mark(sec('F').querySelector('.exans[data-i="' + i + '"]'), ok);
    });
    const pct = total ? Math.round(correct / total * 100) : 0;
    const stars = pct >= 90 ? 3 : pct >= 60 ? 2 : 1;
    const key = 'stars_' + view.book + '_' + view.unit;
    if (stars > store.get(key, 0)) store.set(key, stars);
    logActivity('quiz');
    if (stars >= 2) sfxStar();
    $('#exscore').innerHTML =
      '<div class="card result" id="exres">' +
        '<div class="remoji">' + (pct >= 90 ? '🏆' : pct >= 60 ? '💪' : '🌱') + '</div>' +
        '<div class="rscore">' + pct + ' 分</div>' +
        '<div class="rstars">' + '⭐'.repeat(stars) + '☆'.repeat(3 - stars) + '</div>' +
        '<div class="tip">答对 ' + correct + ' / ' + total + ' 题（英译中需家长核对）</div>' +
        '<div class="row" style="margin-top:14px">' +
          '<button class="btn" id="exAgain">🔁 换一套</button>' +
          '<button class="btn ghost" id="exPdf2">⬇️ 下载 PDF</button>' +
        '</div>' +
      '</div>';
    $('#exAgain').addEventListener('click', () => { const bb = book(view.book); view.exam = buildExam(bb, view.unit); examRender(); });
    $('#exPdf2').addEventListener('click', examDownload);
    $('#exres').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* 整卷截图 → 按 A4 高度纵向切片 → 逐页写入 jsPDF（统一 A4 纸）。
     排版策略：截图前临时给试卷注入「A4 宽 + 题组多列 + 紧凑字号」（截图后恢复）。
     运行时依次试 2/3/4 列，选「页数最少、同页数取最矮」的一档，
     让短卷尽量 1 页、长卷 2 页、内容撑满不留大空白。列数不是越多越好
     （奇数题组会产生孤儿行、列更窄单题组反而更高），故按实测高度择优。 */
  async function examDownload() {
    const paper = $('#paper');
    if (!paper) return;
    const btn = $('#examPdf') || $('#exPdf2');
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ 生成中…';
    // A4 @96dpi：纸宽 ≈794px、scale=2 截图。pxPerPage=每张 A4 可容布局像素高。
    const PAPER_PX = 794, SCALE = 2, pageW = 210, pageH = 297, m = 10;
    const imgW = pageW - 2 * m;
    const PX_PER_PAGE = (pageH - 2 * m) / imgW * PAPER_PX;   // 布局像素/页 ≈1157（paperH 是布局像素）
    // 生成某列数的紧凑排版 CSS（head/foot 独占整行，题组 c 列并排）
    const pdfCss = c => {
      const basis = c === 1 ? '100%' : 'calc(100%/' + c + ' - 14px)';
      return (
        '#app{max-width:none!important;width:828px!important;padding:0!important}' +
        '#paper{width:' + PAPER_PX + 'px!important;margin:0 auto!important;box-shadow:none!important;border-radius:0!important;' +
        'display:flex!important;flex-wrap:wrap!important;gap:14px!important;box-sizing:border-box!important;padding:18px!important}' +
        '#paper>.paper-head{flex:0 0 100%;width:100%!important;padding-bottom:8px!important;margin-bottom:6px!important}' +
        '#paper>.exsec{flex:0 0 ' + basis + ';min-width:0;margin:0!important}' +
        '#paper>.paper-foot{flex:0 0 100%;width:100%!important}' +
        '#paper .paper-tt{font-size:20px!important;margin:2px 0!important}' +
        '#paper .exsect{font-size:13px!important;margin:4px 0 6px!important}' +
        '#paper .exq{margin-bottom:5px!important;gap:6px!important}' +
        '#paper .exno{width:18px!important;height:18px!important;font-size:11px!important}' +
        '#paper .exqtext{font-size:12.5px!important;line-height:1.45!important}' +
        '#paper .exph{font-size:11px!important}' +
        '#paper .exopts{gap:5px!important;margin-top:5px!important}' +
        '#paper .exopt{font-size:11px!important;padding:6px 7px!important;min-height:0!important}' +
        '#paper .exinput{font-size:13px!important;padding:5px 8px!important;margin-top:5px!important}' +
        '#paper .exzh{font-size:11px!important;margin-top:2px!important}'
      );
    };
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const styleEl = document.createElement('style');
    styleEl.id = '__epPdfStyle';
    const setCss = css => { styleEl.textContent = css; };
    const paperH = () => Math.round(paper.getBoundingClientRect().height);
    try {
      if (!window.jspdf || !window.html2canvas) throw new Error('PDF 库未加载');
      const { jsPDF } = window.jspdf;
      (document.head || document.documentElement).appendChild(styleEl);   // 挂载样式容器（finally 移除）
      // 逐档试列数，选「页数最少、同页数取最矮」
      let best = { c: 2, h: 0, p: Infinity };
      for (const c of [2, 3, 4]) {
        setCss(pdfCss(c)); await raf2();
        const h = paperH(), p = Math.ceil(h / PX_PER_PAGE);
        if (p < best.p || (p === best.p && h < best.h)) best = { c, h, p };
      }
      setCss(pdfCss(best.c)); await raf2();   // 用胜出的列数重新布局
      const canvas = await window.html2canvas(paper, { scale: SCALE, backgroundColor: '#ffffff', logging: false });
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pxPerPage = (pageH - 2 * m) / imgW * canvas.width;   // 用实际 canvas 宽换算
      let y = 0, page = 0;
      while (y < canvas.height) {
        const h = Math.min(pxPerPage, canvas.height - y);
        const slice = document.createElement('canvas');
        slice.width = canvas.width; slice.height = h;
        slice.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
        const dispH = h / canvas.width * imgW;
        if (page > 0) pdf.addPage();
        pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', m, m, imgW, dispH);
        y += pxPerPage; page++;
      }
      const bb = book(view.book);
      pdf.save((bb.name + '-' + view.exam.title + '-综合测试.pdf').replace(/[\\/:*?"<>|]/g, '_'));
    } catch (e) {
      if (window.confirm('PDF 生成失败（' + e.message + '）\n改用「打印 → 另存为 PDF」？')) window.print();
    } finally {
      if (styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);   // 恢复页面原排版
      btn.disabled = false; btn.textContent = old;
    }
  }

  function renderResult() {
    const total = view.qs.length, ok = view.ok;
    const pct = total ? Math.round(ok / total * 100) : 0;
    const stars = pct >= 90 ? 3 : pct >= 60 ? 2 : 1;
    if (view.book !== 'wrong' && view.unit !== 'all') {
      const key = 'stars_' + view.book + '_' + view.unit;
      if (stars > store.get(key, 0)) store.set(key, stars);
    }
    logActivity('quiz');
    if (view.book !== 'wrong' && view.unit !== 'all') autoMarkHomework(view.book, view.unit, 'quiz');
    if (stars >= 2) sfxStar(); // 及格以上给星星音效
    if (ok === total && total > 0) store.set('perfect_count', store.get('perfect_count', 0) + 1);
    const wrs = view.wr || [];
    app.innerHTML = `
      <div class="card result">
        <div class="remoji">${pct >= 90 ? '🏆' : pct >= 60 ? '💪' : '🌱'}</div>
        <div class="rscore">${pct} 分</div>
        <div class="rstars">${'⭐'.repeat(stars)}${'☆'.repeat(3 - stars)}</div>
        <div class="tip">答对 ${ok} / ${total} 题${wrs.length ? '，错的词已加入错题本' : ''}</div>
        ${wrs.length ? `<div class="wlist">${wrs.map(w =>
          `<button class="mini" data-en="${esc(w.en)}">🔊 ${esc(w.en)} · ${esc(w.zh)}</button>`).join('')}</div>` : ''}
        ${rateSectionHtml(view.qs.map(q => q.w), 'word')}
        <div class="row">
          <button class="btn" id="again">🔁 再来一次</button>
          <button class="btn ghost" id="back">返回</button>
        </div>
      </div>`;
    $('#again').addEventListener('click', renderQuiz);
    $('#back').addEventListener('click', () => {
      if (view.book === 'wrong') go('wrong');
      else if (view.unit === 'all') go('units', { book: view.book });
      else go('unit', { book: view.book, unit: view.unit, tab: 'words', wi: 0 });
    });
    $all('[data-en]').forEach(el => el.addEventListener('click', () => speak(el.dataset.en, playRate())));
    bindRateSection();
  }

  /* ---------------- 错题本 ---------------- */
  function addWrong(w) {
    const list = store.get('wrong', []);
    const it = list.find(x => x.en === w.en);
    if (it) it.n = (it.n || 1) + 1;
    else list.push({ en: w.en, zh: w.zh, emoji: w.emoji || '', n: 1 });
    store.set('wrong', list);
  }
  function removeWrong(en) {
    const list = store.get('wrong', []);
    const it = list.find(x => x.en === en);
    if (it) it.n = (it.n || 1) - 1;
    store.set('wrong', list.filter(x => (x.n || 0) > 0));
  }
  function renderWrong() {
    const list = store.get('wrong', []);
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">📒 错题本</div><div></div></div>
      ${list.length ? `
        <div class="slist">${list.map(w => `
          <div class="card sent">
            <div class="sen">${esc(w.en)}${w.emoji && !ABSTRACT_EMOJI.test(w.emoji) ? ' ' + esc(w.emoji) : ''}
              <span class="szh">${esc(w.zh)}（错 ${w.n || 1} 次）</span></div>
            <button class="mini" data-en="${esc(w.en)}">🔊</button>
          </div>`).join('')}
        </div>
        <button class="btn big" id="wquiz">🎯 错题重练（答对一次就移出）</button>` : `
        <div class="card empty">错题本空空的，太棒了！🎉</div>`}`;
    $('#bk').addEventListener('click', () => go('home'));
    $all('[data-en]').forEach(el => el.addEventListener('click', () => speak(el.dataset.en, playRate())));
    const wq = $('#wquiz'); if (wq) wq.addEventListener('click', () => go('quiz', { book: 'wrong' }));
  }

  /* ---------------- 作业本 ---------------- */
  function doHomeworkTask(id) {
    const t = homeworkList().find(x => x.id === id); if (!t) return;
    markHomeworkDone(id);
    if (t.action === 'quiz') go('quiz', { book: t.book, unit: t.unit });
    else if (t.action === 'dictation') go('dictation', { book: t.book, unit: t.unit });
    else if (t.action === 'spell') go('spell', { book: t.book, unit: t.unit });
    else if (t.action === 'trace') go('trace', { book: t.book, unit: t.unit });
    else go('unit', { book: t.book, unit: t.unit, tab: t.action === 'sent' ? 'sent' : 'words', wi: 0 });
  }
  function renderHomework() {
    const list = getHomework();
    const empty = !list.length;
    const bk = id => BOOKS.find(x => x.id === id) || {};
    const unitTitle = (id, i) => { const b = bk(id); return b.units && b.units[i] ? b.units[i].title : ''; };
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">📋 作业本</div><div></div></div>
      ${empty ? `
        <div class="card empty">还没有配置每日作业。<br><br>让爸爸妈妈打开 <b>data.js</b>，<br>编辑 <b>HOMEWORK</b> 数组就能添加 🙂</div>
      ` : `
        <div class="card" style="padding:14px 16px;">
          <div style="font-size:15px;font-weight:700;color:#555;margin-bottom:8px;">${dayKey(0)} · 今日任务</div>
          <div class="hwlist2">${list.map((t, idx) => `
            <div class="hitem${t.done ? ' done' : ''}" data-id="${esc(t.id)}">
              <div class="hnum">${t.done ? '✓' : idx + 1}</div>
              <div class="htxt">
                <div>${esc(t.title)}</div>
                <div style="font-size:12px;color:#999;font-weight:400;">${esc(bk(t.book).name || '')} · ${esc(unitTitle(t.book, t.unit))}</div>
              </div>
              <button class="hbtn" data-act="${esc(t.id)}">${t.done ? '已完成' : '去完成'}</button>
            </div>
          `).join('')}</div>
        </div>
        <div class="tip">作业内容在 <b>data.js</b> 里配置，每天自动重置。<br>测验 / 听写完成后会自动打勾。<br>点整行可手动切换完成状态。</div>
      `}`;
    $('#bk').addEventListener('click', () => go('home'));
    if (!empty) {
      $all('.hitem').forEach(el => el.addEventListener('click', e => {
        if (e.target.closest('.hbtn')) return;
        toggleHomework(el.dataset.id); renderHomework();
      }));
      $all('.hbtn').forEach(btn => btn.addEventListener('click', () => doHomeworkTask(btn.dataset.act)));
    }
  }

  /* ---------------- 学习报告（家长页） ---------------- */
  function renderReport() {
    const s = reportStats();
    const week = weekActivity();
    const max = Math.max(1, ...week.map(d => d.total));
    const wrong = store.get('wrong', []);
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">📊 学习报告</div><div></div></div>
      <div class="statgrid">
        <div class="stat"><div class="snum">${s.streak}</div><div class="slab">连续打卡</div></div>
        <div class="stat"><div class="snum">${s.tested}/${s.totalUnits}</div><div class="slab">已测单元</div></div>
        <div class="stat"><div class="snum">${s.mastered}</div><div class="slab">完全掌握</div></div>
        <div class="stat"><div class="snum">${s.wrong}</div><div class="slab">错题本</div></div>
      </div>
      <div class="card" style="padding:14px 16px;">
        <div style="font-size:14px;font-weight:700;color:#555;margin-bottom:10px;">🏅 我的勋章（${earnedBadges().length}/${BADGES.length}）</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">${BADGES.map(b => {
          const got = earnedBadges().includes(b.id);
          return `<div title="${esc(b.desc)}" style="width:64px;text-align:center;opacity:${got ? 1 : 0.3};filter:${got ? 'none' : 'grayscale(1)'};">
            <div style="font-size:30px;">${b.icon}</div>
            <div style="font-size:11px;font-weight:700;color:#555;margin-top:2px;">${esc(b.name)}</div>
          </div>`;
        }).join('')}</div>
      </div>
      <div class="card" style="padding:16px;">
        <div style="font-size:14px;font-weight:700;color:#555;margin-bottom:10px;">最近 7 天学习活跃度</div>
        <div class="weekbar">${week.map(d => `
          <div class="weekday">
            <div class="wcol" style="height:${Math.round(d.total / max * 44)}px;${d.total ? 'background:#ff9f1c;' : ''}"></div>
            <div class="wday">${esc(d.date.split('-').slice(1).join('/'))}</div>
          </div>
        `).join('')}</div>
      </div>
      ${wrong.length ? `
        <div class="card" style="padding:14px 16px;">
          <div style="font-size:14px;font-weight:700;color:#555;margin-bottom:8px;">最近错题 (${wrong.length})</div>
          <div class="wlist">${wrong.slice(0, 8).map(w => `
            <button class="mini" data-en="${esc(w.en)}">${esc(w.en)} · ${esc(w.zh)}</button>
          `).join('')}</div>
        </div>
      ` : ''}
      <div class="card" style="padding:14px 16px;">
        <div style="font-size:14px;font-weight:700;color:#555;margin-bottom:10px;">💾 数据备份</div>
        <div class="row" style="margin:0;">
          <button class="btn small" id="expBtn">📤 导出</button>
          <button class="btn small alt" id="impBtn">📥 导入</button>
        </div>
        <div class="tip" style="margin-top:8px;">导出全部学习记录为 JSON 文件；导入可恢复到本设备或新设备。<br>支持多选文件合并（多设备备份取并集，同名键以较新文件为准）。</div>
      </div>
      <div class="tip">数据存在本设备浏览器中，清除缓存会丢失。建议定期导出备份。</div>`;
    $('#bk').addEventListener('click', () => go('home'));
    $all('[data-en]').forEach(el => el.addEventListener('click', () => speak(el.dataset.en, playRate())));
    $('#expBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(exportData(), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'english-prep-backup-' + dayKey(0) + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('#impBtn').addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.multiple = true;  // 支持多选（多设备备份合并）
      input.addEventListener('change', () => {
        const files = Array.from(input.files);
        if (!files.length) return;
        let loaded = 0, merged = {}, errors = [];
        files.forEach(file => {
          const reader = new FileReader();
          reader.onload = () => {
            try {
              const obj = JSON.parse(reader.result);
              if (obj && obj.app === 'english-prep' && obj.data) {
                // 合并：后加载的覆盖先加载的（文件按修改时间排序，最新的最后）
                Object.assign(merged, obj.data);
              } else {
                errors.push(file.name + '（格式不对）');
              }
            } catch (e) {
              errors.push(file.name + '（解析失败）');
            }
            loaded++;
            if (loaded === files.length) {
              if (Object.keys(merged).length) {
                const n = importData({ app: 'english-prep', version: 1, data: merged });
                alert('导入成功！合并了 ' + files.length + ' 个文件，恢复 ' + n + ' 项数据' +
                  (errors.length ? '\n跳过：' + errors.join('、') : '') + '，即将刷新页面。');
                location.reload();
              } else {
                alert('导入失败：没有有效的备份文件' + (errors.length ? '\n' + errors.join('、') : ''));
              }
            }
          };
          reader.readAsText(file);
        });
      });
      input.click();
    });
  }

  /* ---------------- 听写模式 ---------------- */
  function renderDictation() {
    const b = book(view.book); const u = b.units[view.unit];
    const hasSents = !!(u.sentences && u.sentences.length);
    if (view.dtype !== 'sent') view.dtype = 'word';
    const useSents = view.dtype === 'sent' && hasSents;
    const src = useSents ? u.sentences : (u.words || []);
    if (!src.length) return go('units', { book: view.book });
    if (view.di == null) { view.di = 0; view.dok = 0; view.dwr = []; view.danswered = false; view.dmsg = ''; }
    if (view.di >= src.length) return renderDictResult();
    const cur = src[view.di];
    const answered = view.danswered;
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button>
        <div class="title">✍️ 听写 ${view.di + 1}/${src.length}</div><div class="streak">✅${view.dok}</div></div>
      <div class="card qcard darea">
        <div class="dzh">${esc(cur.zh)}</div>
        ${answered ? `<div class="den">${esc(cur.en)}</div>` : ''}
        <div style="margin:14px 0 6px;">
          <button class="round" id="say" style="font-size:22px;width:56px;height:56px;">🔊</button>
        </div>
        ${hasSents ? `<div class="row" style="margin-bottom:10px;"><button class="mini" id="typeToggle">切换：${useSents ? '单词' : '句子'}</button></div>` : ''}
        <input type="text" class="dinput" id="ans" value="" placeholder="${useSents ? '写出整句英文' : '拼出英文单词'}" autocomplete="off" autocorrect="off" spellcheck="false" ${answered ? 'disabled' : ''}>
        <div class="dresult ${view.dright ? 'ok' : 'bad'}" id="dres">${esc(view.dmsg || '')}</div>
        ${answered ? `
          <div class="row">
            <button class="btn" id="next">➡️ 下一题</button>
            <button class="btn ghost" id="again">🔁 再来一次</button>
          </div>
        ` : `
          <div class="row">
            <button class="btn" id="submit">✅ 提交</button>
            <button class="btn ghost small" id="hint">👀 显示答案</button>
          </div>
        `}
      </div>
      <div class="tip">${useSents ? '听到句子或看到中文后，写出完整英文。' : '点 🔊 听发音，根据中文拼出英文单词。'}</div>`;
    $('#bk').addEventListener('click', () => go('units', { book: view.book }));
    const speakNow = () => speak(cur.en, playRate());
    $('#say').addEventListener('click', speakNow);
    const typeToggle = $('#typeToggle');
    if (typeToggle) typeToggle.addEventListener('click', () => { view.dtype = useSents ? 'word' : 'sent'; view.di = 0; view.dok = 0; view.dwr = []; view.danswered = false; view.dmsg = ''; renderDictation(); });
    if (!answered) {
      const ans = $('#ans');
      try { ans.focus(); } catch (e) {}
      const tok = autoToken;
      setTimeout(() => { if (tok === autoToken) speakNow(); }, 350);
      $('#submit').addEventListener('click', () => checkDict(ans.value));
      $('#hint').addEventListener('click', () => showDictAnswer());
      ans.addEventListener('keydown', e => { if (e.key === 'Enter') checkDict(ans.value); });
    } else {
      $('#next').addEventListener('click', () => { view.di++; view.danswered = false; view.dmsg = ''; renderDictation(); });
      $('#again').addEventListener('click', () => { view.di = 0; view.dok = 0; view.dwr = []; view.danswered = false; view.dmsg = ''; renderDictation(); });
    }
  }
  function checkDict(val) {
    const u = book(view.book).units[view.unit];
    const useSents = view.dtype === 'sent';
    const src = useSents ? u.sentences : u.words;
    const cur = src[view.di];
    if (!String(val || '').trim()) { view.danswered = true; view.dright = false; view.dmsg = '先写答案哦'; renderDictation(); return; }
    const ok = normalizeAns(val) === normalizeAns(cur.en);
    view.danswered = true;
    if (ok) {
      view.dok++; view.dright = true; view.dmsg = '拼对啦！';
      sfxRight();
      try { speak('Great job!', 1); } catch (e) {}
    } else {
      view.dright = false; view.dmsg = '正确：' + cur.en;
      sfxWrong();
      view.dwr.push(cur);
      addWrong(cur);
      speak(cur.en, playRate());
    }
    renderDictation();
  }
  function showDictAnswer() {
    const u = book(view.book).units[view.unit];
    const useSents = view.dtype === 'sent';
    const cur = (useSents ? u.sentences : u.words)[view.di];
    view.danswered = true; view.dright = false; view.dmsg = '正确：' + cur.en;
    renderDictation();
  }
  function renderDictResult() {
    const total = view.di; const ok = view.dok;
    const pct = total ? Math.round(ok / total * 100) : 0;
    logActivity('dictation');
    autoMarkHomework(view.book, view.unit, 'dictation');
    const wrs = view.dwr || [];
    const u = book(view.book).units[view.unit];
    const dsrc = (view.dtype === 'sent' ? u.sentences : u.words) || [];
    const ditems = dsrc.map(x => ({ en: x.en, zh: x.zh, emoji: x.emoji }));
    app.innerHTML = `
      <div class="card result">
        <div class="remoji">${pct >= 90 ? '🏆' : pct >= 60 ? '💪' : '🌱'}</div>
        <div class="rscore">${pct} 分</div>
        <div class="tip">听写正确 ${ok} / ${total}</div>
        ${wrs.length ? `<div class="wlist">${wrs.map(w => `<button class="mini" data-en="${esc(w.en)}">${esc(w.en)} · ${esc(w.zh)}</button>`).join('')}</div>` : ''}
        ${rateSectionHtml(ditems, view.dtype === 'sent' ? 'sent' : 'word')}
        <div class="row">
          <button class="btn" id="again">🔁 再来一次</button>
          <button class="btn ghost" id="back">返回</button>
        </div>
      </div>`;
    $('#again').addEventListener('click', () => { view.di = 0; view.dok = 0; view.dwr = []; view.danswered = false; view.dmsg = ''; renderDictation(); });
    $('#back').addEventListener('click', () => go('unit', { book: view.book, unit: view.unit }));
    $all('[data-en]').forEach(el => el.addEventListener('click', () => speak(el.dataset.en, playRate())));
    bindRateSection();
  }

  /* ---------------- 拼词游戏 ---------------- */
  function renderSpellGame() {
    const u = book(view.book).units[view.unit];
    const ws = u.words || []; if (!ws.length) return go('unit', { book: view.book, unit: view.unit });
    if (view.si == null) { view.si = 0; view.sok = 0; view.swr = []; view.sslots = []; view.smsg = ''; }
    if (view.si >= ws.length) return renderSpellResult();
    const w = ws[view.si];
    const letters = w.en.replace(/[^a-zA-Z]/g, '').split('').map((c, i) => ({ c: c.toLowerCase(), id: i }));
    const tiles = shuffle(letters);
    const slots = view.sslots || [];
    const showCheck = slots.length === letters.length;
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button>
        <div class="title">🎮 拼词游戏 ${view.si + 1}/${ws.length}</div><div class="streak">✅${view.sok}</div></div>
      <div class="card qcard">
        <div class="qemoji">${esc(w.emoji || '🔤')}</div>
        <div class="dzh">${esc(w.zh)}</div>
        <div class="slots">${slots.map((s, i) => `<button class="slot filled" data-idx="${i}">${esc(s.c)}</button>`).join('')}</div>
        <div class="tiles">${tiles.map(t => { const used = slots.some(s => s.id === t.id); return `<button class="tile" data-id="${t.id}" ${used ? 'disabled' : ''}>${esc(t.c)}</button>`; }).join('')}</div>
        <div class="row" style="margin-top:10px;">
          <button class="btn${showCheck ? '' : ' ghost'}" id="check" ${showCheck ? '' : 'disabled'}>✅ 提交</button>
          <button class="btn ghost small" id="say">🔊 再听</button>
          <button class="btn ghost small" id="reset">↺ 重排</button>
        </div>
        <div class="dresult" id="sres">${esc(view.smsg || '')}</div>
      </div>
      <div class="tip">按正确顺序点击字母，拼出单词。</div>`;
    // 进入新词自动朗读（与单词卡/填空一致）；只在词序变化时读一次，点字母不重复读
    if (view.sspokeI !== view.si) {
      view.sspokeI = view.si;
      speak(w.en, playRate());
    }
    $('#bk').addEventListener('click', () => go('units', { book: view.book }));
    $('#say').addEventListener('click', () => speak(w.en, playRate()));
    $('#reset').addEventListener('click', () => { view.sslots = []; view.smsg = ''; renderSpellGame(); });
    $all('.tile').forEach(btn => btn.addEventListener('click', () => {
      if (btn.disabled) return;
      view.sslots = (view.sslots || []).concat({ c: btn.textContent, id: +btn.dataset.id });
      view.smsg = ''; renderSpellGame();
    }));
    $all('.slot').forEach(btn => btn.addEventListener('click', () => {
      const idx = +btn.dataset.idx;
      view.sslots.splice(idx, 1);
      view.smsg = ''; renderSpellGame();
    }));
    const check = $('#check'); if (check) check.addEventListener('click', () => checkSpell(w, letters));
  }
  function checkSpell(w, letters) {
    const slots = view.sslots || [];
    const ans = slots.map(s => s.c).join('');
    const target = w.en.replace(/[^a-zA-Z]/g, '').toLowerCase();
    if (ans === target) {
      view.sok++; view.smsg = '拼对啦！';
      sfxRight();
      try { speak('Great job!', 1); } catch (e) {}
      const tok = autoToken;
      setTimeout(() => { if (tok === autoToken) { view.si++; view.sslots = []; view.smsg = ''; renderSpellGame(); } }, 900);
    } else {
      view.smsg = '再试试～'; sfxWrong(); speak(w.en, playRate());
    }
    renderSpellGame();
  }
  function renderSpellResult() {
    const total = view.si; const ok = view.sok;
    const pct = total ? Math.round(ok / total * 100) : 0;
    logActivity('spell');
    autoMarkHomework(view.book, view.unit, 'spell');
    app.innerHTML = `
      <div class="card result">
        <div class="remoji">${pct >= 90 ? '🏆' : pct >= 60 ? '💪' : '🌱'}</div>
        <div class="rscore">${pct} 分</div>
        <div class="tip">拼对 ${ok} / ${total}</div>
        <div class="row">
          <button class="btn" id="again">🔁 再来一次</button>
          <button class="btn ghost" id="back">返回</button>
        </div>
      </div>`;
    $('#again').addEventListener('click', () => { view.si = 0; view.sok = 0; view.swr = []; view.sslots = []; view.smsg = ''; renderSpellGame(); });
    $('#back').addEventListener('click', () => go('unit', { book: view.book, unit: view.unit }));
  }

  /* ---------------- 书写练习 ---------------- */
  const ALPHABET = 'Aa Bb Cc Dd Ee Ff Gg Hh Ii Jj Kk Ll Mm Nn Oo Pp Qq Rr Ss Tt Uu Vv Ww Xx Yy Zz'.split(' ');
  function drawTraceGuide(ctx, c) {
    ctx.strokeStyle = '#f1f3f5'; ctx.lineWidth = 1;
    for (const y of [75, 150, 225]) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(c.width, y); ctx.stroke(); }
  }
  function renderTrace() {
    let targets;
    if (view.unit != null && book(view.book) && book(view.book).units[view.unit]) {
      const ws = book(view.book).units[view.unit].words || [];
      targets = ws.map(w => w.en).filter(Boolean);
    }
    if (!targets || !targets.length) targets = ALPHABET;
    if (view.ti == null) view.ti = 0;
    const target = targets[view.ti];
    view.traceLogged = false;
    app.innerHTML = `
      <div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">✏️ 书写练习</div><div></div></div>
      <div class="card twrap">
        <div class="target-row">
          <button class="round" id="prev" ${view.ti === 0 ? 'disabled' : ''}>⬅️</button>
          <div class="target">${esc(target)}</div>
          <button class="round" id="next" ${view.ti === targets.length - 1 ? 'disabled' : ''}>➡️</button>
        </div>
        <div class="tpos">
          <canvas class="tcanvas" id="tcanvas" width="600" height="300"></canvas>
          <div class="tguide">${esc(target.length <= 3 ? target : target[0])}</div>
        </div>
        <div class="row">
          <button class="btn ghost small" id="clear">🗑 清除</button>
          <button class="btn small" id="say">🔊 听</button>
        </div>
      </div>
      <div class="tip">在灰色字迹上描摹，用手指或笔随写。</div>`;
    // 切换目标时自动朗读（字母/单词都读）；同一目标重复渲染不重复读
    if (view.tspoke !== view.ti) {
      view.tspoke = view.ti;
      speak(target, playRate());
    }
    $('#bk').addEventListener('click', () => go('units', { book: view.book }));
    $('#prev').addEventListener('click', () => { view.ti--; renderTrace(); });
    $('#next').addEventListener('click', () => { view.ti++; renderTrace(); });
    $('#clear').addEventListener('click', clearTrace);
    $('#say').addEventListener('click', () => speak(target, playRate()));
    initTrace();
  }
  function initTrace() {
    const c = $('#tcanvas'); if (!c) return;
    const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); drawTraceGuide(ctx, c);
    let drawing = false;
    const pos = e => { const r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) }; };
    const down = e => {
      drawing = true;
      if (!view.traceLogged) { logActivity('trace'); view.traceLogged = true; }
      const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y);
      ctx.strokeStyle = '#ff9f1c'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    };
    const move = e => { if (!drawing) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
    const up = () => drawing = false;
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointerleave', up);
  }
  function clearTrace() { const c = $('#tcanvas'); if (c) { const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); drawTraceGuide(ctx, c); } }

  /* ---------------- 填空练习（Cloze，对应 Lucia 的"还原原句"任务） ---------------- */
  function buildClozeQuestions(u) {
    const ss = (u.sentences || []).filter(function (s) { return s.en && s.en.split(/\s+/).length >= 4; });
    const STOP = /^(the|a|an|and|or|to|is|are|am|was|were|of|in|on|at|for|with|it|he|she|we|you|they|my|your|our|their|this|that|these|those|i|be|do|does|did|can|will|not|no|me|him|her|us|them|as|so|but|if|from|by)$/i;
    const basePool = ((u.words || []).map(function (w) { return w.en; }).filter(Boolean).concat(dedupeByEn(allReadyWords()).map(function (w) { return w.en; })))
      .filter(function (x) { return !/\s/.test(x) && /^[A-Za-z]/i.test(x); });
    return shuffle(ss).slice(0, Math.min(8, ss.length)).map(function (s) {
      const tokens = s.en.split(/\s+/);
      const cands = tokens.map(function (t, i) { return { t: t, i: i }; }).filter(function (o) {
        const w = o.t.replace(/[^A-Za-z]/g, '');
        return w.length >= 3 && !STOP.test(w);
      });
      const holes = shuffle(cands).slice(0, Math.min(2, cands.length)).map(function (h, k) {
        const w = h.t.replace(/[^A-Za-z]/g, '').toLowerCase();
        const distract = shuffle(basePool.filter(function (x) { return x.toLowerCase() !== w; })).slice(0, 3).map(function (x) { return x.toLowerCase(); });
        return { i: h.i, k: k, word: w, opts: shuffle([w].concat(distract)) };
      }).sort(function (a, b) { return a.i - b.i; });
      if (!holes.length) return null;
      return { en: s.en, zh: s.zh, holes: holes };
    }).filter(Boolean).filter(function (q) { return q.holes.length; });
  }
  function renderCloze() {
    const b = book(view.book); const u = b.units[view.unit];
    if (view.cqi == null) {
      view.cqs = buildClozeQuestions(u);
      view.cqi = 0; view.cok = 0; view.cwr = []; view.cchecked = false; view.cpicks = null;
      if (!view.cqs.length) return go('unit', { book: view.book, unit: view.unit, tab: 'sent' });
    }
    if (view.cqi >= view.cqs.length) return renderClozeResult();
    const q = view.cqs[view.cqi];
    const picks = view.cpicks || (view.cpicks = q.holes.map(function () { return null; }));
    const checked = view.cchecked;
    const tokens = q.en.split(/\s+/);
    let hi = 0;
    const sentence = tokens.map(function (tk, i) {
      const h = q.holes.find(function (x) { return x.i === i; });
      if (!h) return '<span>' + esc(tk) + '</span>';
      const k = h.k; const p = picks[k]; hi++;
      let cls = 'hole', content;
      if (checked) {
        if ((p || '').toLowerCase() === h.word) { cls += ' ok'; content = esc(h.word); }
        else { cls += ' bad'; content = esc(h.word); }
      } else { cls += p ? '' : ' empty'; content = p ? esc(p) : '＿＿＿'; }
      return '<span class="' + cls + '" data-h="' + k + '">' + content + '</span>';
    }).join(' ');
    const allFilled = picks.every(function (p) { return p; });
    let body = '';
    body += '<div class="cloze">' + sentence + '</div>';
    body += '<div class="tip">点挖空处，从下方候选里选词填回原句。</div>';
    q.holes.forEach(function (h) {
      body += '<div style="margin-top:12px;">';
      body += '<div class="selmode" style="justify-content:center;margin-bottom:6px;color:#999;">— 空 ' + (h.k + 1) + ' —</div>';
      body += '<div class="opts">';
      h.opts.forEach(function (o) {
        let c = 'opt';
        if (checked) { if (o.toLowerCase() === h.word) c += ' right'; else if (picks[h.k] && picks[h.k].toLowerCase() === o.toLowerCase()) c += ' wrong'; }
        else if (picks[h.k] === o) c += ' right';
        body += '<button class="' + c + '" data-h="' + h.k + '" data-o="' + esc(o) + '"' + (checked ? ' disabled' : '') + '>' + esc(o) + '</button>';
      });
      body += '</div></div>';
    });
    const foot = checked
      ? '<button class="btn" id="next">➡️ 下一题</button><button class="btn ghost small" id="again">🔁 再来一次</button>'
      : (allFilled ? '<button class="btn" id="check">✅ 提交</button>' : '<button class="btn ghost" disabled>先选满所有空</button>');
    app.innerHTML =
      '<div class="topbar"><button class="back" id="bk">⬅️</button>' +
        '<div class="title">🧩 填空 ' + (view.cqi + 1) + '/' + view.cqs.length + '</div><div class="streak">✅' + view.cok + '</div></div>' +
      '<div class="card qcard">' + body +
        '<div class="row" style="margin-top:16px;">' + foot +
          '<button class="btn ghost small" id="say">🔊 听句子</button>' +
        '</div>' +
      '</div>';
    // 进入新题自动朗读句子（与单词卡一致）；只在题号变化时读一次，点候选词不重复读
    if (view.cspokeQ !== view.cqi) {
      view.cspokeQ = view.cqi;
      speak(q.en, playRate());
    }
    $('#bk').addEventListener('click', function () { go('unit', { book: view.book, unit: view.unit, tab: 'sent' }); });
    $('#say').addEventListener('click', function () { speak(q.en, playRate()); });
    $all('.opt').forEach(function (el) {
      el.addEventListener('click', function () {
        const k = +el.dataset.h;
        picks[k] = (picks[k] === el.dataset.o) ? null : el.dataset.o;
        renderCloze();
      });
    });
    $all('.hole').forEach(function (el) {
      el.addEventListener('click', function () { picks[+el.dataset.h] = null; renderCloze(); });
    });
    const chk = $('#check'); if (chk) chk.addEventListener('click', function () {
      view.cchecked = true;
      // 判定对错音效：所有空都选对 → 正确音，否则错误音
      const allOk = q.holes.every(function (h) { return picks[h.k] === h.word; });
      if (allOk) { view.cok++; sfxRight(); } else { sfxWrong(); }
      renderCloze();
    });
    const nx = $('#next'); if (nx) nx.addEventListener('click', function () { view.cqi++; view.cchecked = false; view.cpicks = null; renderCloze(); });
    const ag = $('#again'); if (ag) ag.addEventListener('click', function () { view.cchecked = false; view.cpicks = q.holes.map(function () { return null; }); renderCloze(); });
  }
  function renderClozeResult() {
    const total = view.cqs.length, ok = view.cok;
    const pct = total ? Math.round(ok / total * 100) : 0;
    logActivity('cloze');
    autoMarkHomework(view.book, view.unit, 'cloze');
    const citems = view.cqs.map(q => ({ en: q.en, zh: q.zh }));
    app.innerHTML =
      '<div class="card result">' +
        '<div class="remoji">' + (pct >= 90 ? '🏆' : pct >= 60 ? '💪' : '🌱') + '</div>' +
        '<div class="rscore">' + pct + ' 分</div>' +
        '<div class="tip">填空正确 ' + ok + ' / ' + total + ' 句</div>' +
        rateSectionHtml(citems, 'sent') +
        '<div class="row"><button class="btn" id="again">🔁 再来一次</button><button class="btn ghost" id="back">返回</button></div>' +
      '</div>';
    $('#again').addEventListener('click', function () { view.cqi = null; renderCloze(); });
    $('#back').addEventListener('click', function () { go('unit', { book: view.book, unit: view.unit, tab: 'sent' }); });
    bindRateSection();
  }

  /* ---------------- 复习中心 ---------------- */
  function renderReview() {
    // 进入复习时固定一份队列：评分会改变 reviewDue()，若边评边重算并用索引推进会跳过条目
    if (!view.rq) { view.rq = reviewDue(); view.rtotal = view.rq.length; }
    const due = view.rq;
    if (!due.length) {
      app.innerHTML =
        '<div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">🔄 复习</div><div></div></div>' +
        '<div class="card empty">🎉 今天没有要复习的内容，去练点新内容吧！</div>';
      $('#bk').addEventListener('click', () => go('home'));
      return;
    }
    const it = due[0];
    const isSent = it.type === 'sent';
    app.innerHTML =
      '<div class="topbar"><button class="back" id="bk">⬅️</button>' +
        '<div class="title">🔄 复习 ' + (view.rtotal - due.length + 1) + '/' + view.rtotal + '</div>' +
        '<div class="streak">📌' + due.length + '</div></div>' +
      '<div class="card qcard">' +
        (isSent
          ? '<div class="cloze">' + esc(it.en) + '</div><div class="dzh">' + esc(it.zh || '') + '</div>'
          : '<div class="qword">' + esc(it.en) + '</div><div class="dzh">' + esc(it.zh || '') + '</div>') +
        '<div class="row" style="margin-top:16px;"><button class="btn" id="say">🔊 听一下</button></div>' +
        '<div class="ratetit" style="margin-top:16px;">你记住了吗？</div>' +
        '<div class="ratebtns big" id="rb" data-type="' + it.type + '" data-en="' + esc(it.en) + '" data-zh="' + esc(it.zh || '') + '">' +
          '<button data-r="know">会 ✅</button>' +
          '<button data-r="unsure">不确定 🤔</button>' +
          '<button data-r="forget">忘了 🔁</button>' +
        '</div>' +
      '</div>';
    // 进入每个复习条目自动朗读一遍（词/句都读，辅助回忆发音）；
    // 队列每次 slice(1) 推进，每个条目只渲染一次，故直接读，不会重复
    speak(it.en, playRate());
    $('#bk').addEventListener('click', () => go('home'));
    $('#say').addEventListener('click', () => speak(it.en, playRate()));
    const rb = $('#rb');
    $all('button', rb).forEach(b => b.addEventListener('click', () => {
      rateReview(it.type, it.en, it.zh || '', b.dataset.r);
      view.rq = due.slice(1);
      if (!view.rq.length) return renderReviewDone(view.rtotal);
      renderReview();
    }));
  }
  function renderReviewDone(n) {
    logActivity('review');
    app.innerHTML =
      '<div class="topbar"><button class="back" id="bk">⬅️</button><div class="title">🔄 复习</div><div></div></div>' +
      '<div class="card result"><div class="remoji">🎉</div>' +
        '<div class="rscore">完成</div>' +
        '<div class="tip">本次复习 ' + n + ' 个内容，已按掌握度排好下次时间。</div>' +
        '<div class="row"><button class="btn" id="home">🏠 回首页</button></div></div>';
    $('#bk').addEventListener('click', () => go('home'));
    $('#home').addEventListener('click', () => go('home'));
  }

  /* ---------------- 启动 ---------------- */
  /* 部署到 HTTPS 后自动启用离线缓存（本地局域网 http 下跳过，不影响现状） */
  if ('serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    try { navigator.serviceWorker.register('./sw.js'); } catch (e) {}
  }
  streakDays();
  render();

  /* ---------------- 音频预热 ----------------
     用户反馈「加载音频有点慢」：GitHub Pages 单次请求 ~0.6s，首次点 🔊
     要等索引下载 + MP3 下载两趟。这里在页面加载后空闲时提前做：
     ① 预拉索引（写入 localStorage，之后每次 0 延迟）；
     ② 预取当前册单词的 MP3（SW/HTTP 缓存，之后点击秒开）。
     全部走 requestIdleCallback，不抢首屏渲染。 */
  function warmAudio() {
    if (!AUDIO_INDEX && !AUDIO_INDEX_LOADING) loadAudioIndex();
    /* 预取单词音频：BOOKS 是数组（book(id) 用 find），单词在 units[].words 里。
       取当前册（无则默认第一册）所有单元的单词，最多 60 个。 */
    var b = null;
    try {
      if (view && view.book) b = BOOKS.find(x => x.id === view.book);
      if (!b) b = BOOKS[0];
    } catch (e) {}
    if (!b || !b.units) return;
    var list = [];
    b.units.forEach(u => (u.words || []).forEach(w => { if (list.length < 60) list.push(w); }));
    var i = 0;
    (function next() {
      if (i >= list.length) return;
      var w = list[i++];
      if (!w || !w.en) return next();
      var src = audioFileFor(w.en);
      if (src && _probeCache[src] !== false) {
        /* 预取单个文件（fetch 会写入 HTTP/SW 缓存），间隔 120ms 避免并发拥塞 */
        fetch(src, { cache: 'force-cache' }).catch(() => {});
        setTimeout(next, 120);
      } else {
        next();
      }
    })();
  }
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(warmAudio, { timeout: 3000 });
  } else {
    setTimeout(warmAudio, 1500); /* Safari 无 rIC，延迟 1.5s 兜底 */
  }
})();
