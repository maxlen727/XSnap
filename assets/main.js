/* ==========================================================================
   XSnap
   Static page, no build step. Data from FxEmbed, pixels from html2canvas-pro.

   Two renderer quirks drive how the export is built:
   · html2canvas ignores `gap` on flex containers → spacing is done with margins
   · html2canvas ignores `object-fit`              → images are cropped by hand
   ========================================================================== */
'use strict';

(function () {
  const API = 'https://api.fxtwitter.com';
  const PROXY = 'https://api.allorigins.win/raw?url=';
  const PREFS_KEY = 'xsnap:prefs';

  /* 「试一个」cycles through these; each one shows off something different. */
  const EXAMPLES = [
    { url: 'https://x.com/rbcvq91/status/2129143258924417309', translate: true }, // Japanese → translation
    { url: 'https://x.com/elonmusk/status/1949938925163962634' }                  // photo
  ];

  /*
   * Patterns are SVG data-URI tiles, not CSS gradients. html2canvas never paints
   * a tiled radial/linear gradient, but it does paint an image background — so
   * every texture here survives the export.
   */
  function tileUrl(w, h, inner) {
    const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + h + "'>" + inner + '</svg>';
    return 'url("data:image/svg+xml;utf8,' + svg.replace(/#/g, '%23') + '")';
  }

  const BG_PRESETS = [
    { id: 'paper',  bg: '#f4f1ea', wm: 'rgba(17,17,17,0.42)' },
    { id: 'white',  bg: '#ffffff', wm: 'rgba(17,17,17,0.34)' },
    { id: 'ink',    bg: '#131313', wm: 'rgba(255,255,255,0.46)' },
    { id: 'indigo', bg: '#1d3bff', wm: 'rgba(255,255,255,0.7)' },
    { id: 'blush',  bg: '#ffd9e0', wm: 'rgba(17,17,17,0.42)' },
    { id: 'sand',   bg: '#e6ddca', wm: 'rgba(17,17,17,0.42)' },
    { id: 'dots',   bg: '#f4f1ea', wm: 'rgba(17,17,17,0.42)',
      tile: { w: 14, h: 14, svg: "<circle cx='7' cy='7' r='1' fill='#1d3bff' fill-opacity='0.34'/>" } },
    { id: 'grid',   bg: '#ffffff', wm: 'rgba(17,17,17,0.34)',
      tile: { w: 24, h: 24,
        svg: "<rect width='24' height='1' fill='#111111' fill-opacity='0.09'/>" +
             "<rect width='1' height='24' fill='#111111' fill-opacity='0.09'/>" } },
    { id: 'stripe', bg: '#f4f1ea', wm: 'rgba(17,17,17,0.42)',
      tile: { w: 9, h: 9, svg: "<path d='M0 9 L9 0' stroke='#111111' stroke-opacity='0.10' stroke-width='1'/>" } }
  ];

  const CARD_PRESETS = [
    { id: 'white', mode: 'light', preview: '#ffffff' },
    { id: 'cream', mode: 'cream', preview: '#faf8f3' },
    { id: 'ink',   mode: 'ink',   preview: '#131313' }
  ];

  const state = {
    lang: 'en',
    bg: { colors: ['#f4f1ea', '#1d3bff'], preset: 0 },
    card: { mode: 'light', color: '#ffffff' },
    layout: 'grid',
    quality: 3,
    stats: true,
    watermark: true,
    translate: 'off',
    format: 'png',
    root: null
  };

  const dom = {};
  let proxyNotified = false;
  let watermarkEl = null;

  /* ── helpers ──────────────────────────────────────────────────────────── */

  const $ = (s, r) => (r || document).querySelector(s);
  const t = (k) => (i18n[state.lang] && i18n[state.lang][k]) || i18n.en[k] || k;
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  function fmtCount(n) {
    if (n == null || isNaN(n)) return null;
    n = Number(n);
    if (n < 1000) return String(n);
    if (n < 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    if (n < 1e6) return Math.round(n / 1000) + 'K';
    if (n < 1e9) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
  }

  function fmtDate(raw) {
    if (!raw) return '';
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    try {
      return new Intl.DateTimeFormat(state.lang === 'zh' ? 'zh-CN' : 'en-US', {
        year: 'numeric', month: 'short', day: 'numeric'
      }).format(d);
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function hexToRgb(hex) {
    let h = String(hex).replace('#', '').trim();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    return isNaN(n) ? { r: 255, g: 255, b: 255 } : { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function luma(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /* A card palette that stays readable on an arbitrary background colour. */
  function cardPalette(hex) {
    if (luma(hex) > 0.42) {
      return {
        fg: '#0f1419', muted: '#5b6570',
        line: 'rgba(17,17,17,0.10)', edge: 'rgba(17,17,17,0.18)',
        quote: 'rgba(17,17,17,0.035)'
      };
    }
    return {
      fg: '#f2efe9', muted: 'rgba(242,239,233,0.60)',
      line: 'rgba(255,255,255,0.12)', edge: 'rgba(255,255,255,0.22)',
      quote: 'rgba(255,255,255,0.05)'
    };
  }

  /* ── toasts ───────────────────────────────────────────────────────────── */

  function toast(message, kind) {
    const el = document.createElement('div');
    el.className = 'toast toast--' + (kind || 'info');
    el.textContent = message;
    dom.toasts.appendChild(el);
    setTimeout(() => {
      el.classList.add('is-out');
      setTimeout(() => el.remove(), 220);
    }, 3600);
    while (dom.toasts.children.length > 3) dom.toasts.firstChild.remove();
  }

  /* ── i18n ─────────────────────────────────────────────────────────────── */

  function initLang() {
    const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
    state.lang = i18n[nav] ? nav : 'en';
    document.documentElement.lang = state.lang;

    const dict = i18n[state.lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const v = dict[el.dataset.i18n];
      if (v != null) el.textContent = v;
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const v = dict[el.dataset.i18nPlaceholder];
      if (v != null) el.placeholder = v;
    });
    document.title = dict.pageTitle || document.title;
  }

  /* ── url → api ────────────────────────────────────────────────────────── */

  function parseTweetUrl(raw) {
    if (!raw) return null;
    let s = String(raw).trim();
    if (!s) return null;
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch (e) { return null; }

    const host = u.hostname.replace(/^(www\.|mobile\.|m\.)/i, '').toLowerCase();
    const known = ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'fixvx.com', 'twittpr.com'];
    if (known.indexOf(host) === -1 && !host.endsWith('.x.com') && !host.endsWith('.twitter.com')) return null;

    const m = u.pathname.match(/\/(?:([A-Za-z0-9_]{1,20})\/)?status(?:es)?\/(\d+)/);
    if (!m) return null;
    return { user: m[1] || 'i', id: m[2] };
  }

  async function fetchTweet(user, id, lang) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const suffix = lang ? '/' + lang : '';
    try {
      const res = await fetch(`${API}/${user}/status/${id}${suffix}`, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (json.code !== 200 || !json.tweet) throw new Error(json.message || 'No tweet in response');
      return json.tweet;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ── images ───────────────────────────────────────────────────────────── */

  function loadImage(img, src) {
    img.crossOrigin = 'anonymous';
    img.onerror = () => {
      if (img.dataset.fallback) return;
      img.dataset.fallback = '1';
      if (!proxyNotified) {
        proxyNotified = true;
        toast(t('toastProxy'), 'info');
      }
      img.removeAttribute('crossorigin');
      img.src = PROXY + encodeURIComponent(src);
    };
    img.src = src;
  }

  /*
   * html2canvas has no object-fit, so "cover" is expressed as an absolutely
   * positioned image with a hand-computed size and offset.
   */
  function coverCell(src, cw, ch, x, y, intrinsic) {
    const cell = document.createElement('div');
    cell.className = 'media-cell';
    cell.style.cssText =
      'position:absolute;overflow:hidden;' +
      `left:${x}px;top:${y}px;width:${cw}px;height:${ch}px;background:rgba(128,128,128,0.12)`;

    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';

    const iw = intrinsic && intrinsic.width ? intrinsic.width : 0;
    const ih = intrinsic && intrinsic.height ? intrinsic.height : 0;

    if (iw && ih) {
      const scale = Math.max(cw / iw, ch / ih);
      const w = Math.round(iw * scale);
      const h = Math.round(ih * scale);
      img.style.cssText =
        'position:absolute;max-width:none;max-height:none;display:block;' +
        `width:${w}px;height:${h}px;left:${Math.round((cw - w) / 2)}px;top:${Math.round((ch - h) / 2)}px`;
    } else {
      img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;';
    }

    loadImage(img, src);
    cell.appendChild(img);

    const kind = intrinsic && intrinsic.kind;
    if (kind === 'video') cell.appendChild(playMark(Math.min(cw, ch)));
    else if (kind === 'gif') cell.appendChild(gifMark());
    return cell;
  }

  /* A round play button, sized to the cell, so a video still reads as video. */
  function playMark(side) {
    const d = Math.round(Math.max(30, Math.min(64, side * 0.22)));
    const el = document.createElement('div');
    el.className = 'media-play';
    el.style.cssText =
      `width:${d}px;height:${d}px;left:50%;top:50%;margin-left:${-d / 2}px;margin-top:${-d / 2}px`;
    el.innerHTML =
      '<svg viewBox="0 0 24 24" width="' + Math.round(d * 0.42) + '" height="' + Math.round(d * 0.42) + '">' +
      '<path d="M7 4.5v15l13-7.5z" fill="#ffffff"/></svg>';
    return el;
  }

  function gifMark() {
    const el = document.createElement('div');
    el.className = 'media-gif';
    el.textContent = 'GIF';
    return el;
  }

  /* ── media ────────────────────────────────────────────────────────────── */

  /*
   * Photos, videos and GIFs in posting order. `media.all` keeps that order;
   * older responses only have the split lists. Videos and GIFs are shown as
   * their thumbnail plus a marker. Mosaics duplicate the photos — skipped.
   */
  function mediaItems(media) {
    if (!media) return [];
    const toItem = (m) => {
      if (!m || m.type === 'mosaic_photo') return null;
      const still = (u) => u && !/\.(mp4|m3u8|webm)(\?|$)/i.test(u);
      if (m.type === 'video' || m.type === 'gif') {
        const src = m.thumbnail_url || (still(m.url) ? m.url : null);
        return src ? { src, width: m.width, height: m.height, kind: m.type } : null;
      }
      return still(m.url) ? { src: m.url, width: m.width, height: m.height, kind: 'photo' } : null;
    };

    let list = Array.isArray(media.all) && media.all.length
      ? media.all
      : [].concat(media.photos || [], media.videos || []);
    return list.map(toItem).filter(Boolean);
  }

  /*
   * Layout = a list of absolutely placed rectangles inside a box of known
   * height. Absolute placement is exact to the pixel and html2canvas paints it
   * faithfully, unlike flex-wrap, which can't express "one big + two stacked".
   *
   * Shapes adapt to the pictures (r = height / width):
   *   1  natural shape, clamped so panoramas and long screenshots stay sane
   *   2  two landscapes → stacked rows; otherwise side by side
   *   3  landscape lead → wide on top, two below; otherwise tall left, two right
   *   4  2 × 2
   * Stack mode lays every picture out full-width at (nearly) its own shape.
   */
  const G = 3;
  const ratioOf = (it) => (it.width && it.height ? it.height / it.width : 0.5625);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const split = (total) => { const a = Math.floor((total - G) / 2); return [a, total - G - a]; };
  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function gridRects(items, W) {
    const n = Math.min(items.length, 4);
    const r = items.slice(0, n).map(ratioOf);

    if (n === 1) {
      return [{ x: 0, y: 0, w: W, h: Math.round(W * clamp(r[0], 0.4, 1.25)) }];
    }

    if (n === 2) {
      if (r[0] < 0.8 && r[1] < 0.8) {
        // Two landscapes side by side would be cropped to slivers — stack them.
        const h0 = Math.round(W * clamp(r[0], 0.42, 0.62));
        const h1 = Math.round(W * clamp(r[1], 0.42, 0.62));
        return [{ x: 0, y: 0, w: W, h: h0 }, { x: 0, y: h0 + G, w: W, h: h1 }];
      }
      const [a, b] = split(W);
      const h = Math.round(a * clamp(median(r), 0.85, 1.3));
      return [{ x: 0, y: 0, w: a, h }, { x: a + G, y: 0, w: b, h }];
    }

    if (n === 3) {
      if (r[0] < 0.8) {
        const top = Math.round(W * clamp(r[0], 0.42, 0.6));
        const [a, b] = split(W);
        const h = Math.round(a * clamp((r[1] + r[2]) / 2, 0.7, 1.0));
        return [
          { x: 0, y: 0, w: W, h: top },
          { x: 0, y: top + G, w: a, h },
          { x: a + G, y: top + G, w: b, h }
        ];
      }
      const lw = Math.round((W - G) * 0.6);
      const rw = W - G - lw;
      const total = Math.round(lw * clamp(r[0], 1.0, 1.3));
      const [h1, h2] = split(total);
      return [
        { x: 0, y: 0, w: lw, h: total },
        { x: lw + G, y: 0, w: rw, h: h1 },
        { x: lw + G, y: h1 + G, w: rw, h: h2 }
      ];
    }

    const [a, b] = split(W);
    const h = Math.round(a * clamp(median(r), 0.62, 1.0));
    return [
      { x: 0, y: 0, w: a, h }, { x: a + G, y: 0, w: b, h },
      { x: 0, y: h + G, w: a, h }, { x: a + G, y: h + G, w: b, h }
    ];
  }

  function stackRects(items, W) {
    let y = 0;
    return items.map((it) => {
      const h = Math.round(W * clamp(ratioOf(it), 0.3, 2.0));
      const rect = { x: 0, y, w: W, h };
      y += h + 7;
      return rect;
    });
  }

  /* Quoted media is a smaller echo: same shapes, total height capped. */
  function fitHeight(rects, maxH) {
    const H = Math.max.apply(null, rects.map((q) => q.y + q.h));
    if (H <= maxH) return rects;
    const k = maxH / H;
    return rects.map((q) => {
      const y = Math.round(q.y * k);
      const bottom = Math.round((q.y + q.h) * k);
      return { x: q.x, y, w: q.w, h: bottom - y };
    });
  }

  function renderMedia(media, wrap, opts) {
    wrap.innerHTML = '';
    wrap.style.height = '';
    const items = mediaItems(media);
    if (!items.length) return;

    const options = opts || {};

    // A hidden or not-yet-laid-out card measures 0 — retry instead of guessing.
    const W = Math.round(wrap.clientWidth);
    if (!W) {
      const tries = (wrap.__measureTries || 0) + 1;
      wrap.__measureTries = tries;
      if (tries <= 6) requestAnimationFrame(() => renderMedia(media, wrap, opts));
      return;
    }
    wrap.__measureTries = 0;

    let rects;
    let list = items;
    if (options.quote) {
      list = items.slice(0, 4);
      rects = fitHeight(gridRects(list, W), 260);
    } else if (state.layout === 'waterfall') {
      rects = stackRects(list, W);
    } else {
      list = items.slice(0, 4);
      rects = gridRects(list, W);
    }

    rects.forEach((q, i) => wrap.appendChild(coverCell(list[i].src, q.w, q.h, q.x, q.y, list[i])));
    wrap.style.height = Math.max.apply(null, rects.map((q) => q.y + q.h)) + 'px';
  }

  /* ── rich text ────────────────────────────────────────────────────────── */

  function decodeEntities(str) {
    return str
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /*
   * Rebuild the text from `raw_text` + facets so mentions, hashtags and links
   * can be coloured. Indices are UTF-16 offsets, which is what JS strings use.
   * Media links (pic.x.com) are dropped — the pictures are on the card already.
   * Anything unexpected falls back to the plain `text` field.
   */
  function renderRich(el, raw, plain) {
    el.textContent = '';
    if (!raw || typeof raw.text !== 'string' || !Array.isArray(raw.facets)) {
      el.textContent = plain || '';
      return;
    }

    const src = raw.text;
    const range = Array.isArray(raw.display_text_range) ? raw.display_text_range : [0, src.length];
    const start = Math.max(0, range[0] || 0);
    const end = Math.min(src.length, range[1] == null ? src.length : range[1]);

    const facets = raw.facets
      .filter((f) => f && Array.isArray(f.indices) && f.indices[0] >= start && f.indices[1] <= src.length)
      .sort((a, b) => a.indices[0] - b.indices[0]);

    const frag = document.createDocumentFragment();
    const text = (str) => { if (str) frag.appendChild(document.createTextNode(decodeEntities(str))); };
    const span = (str, cls) => {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = decodeEntities(str);
      frag.appendChild(s);
    };

    let cur = start;
    for (const f of facets) {
      const [a, b] = f.indices;
      if (a < cur) continue; // overlapping facet — skip it
      if (a >= end) break; // trailing media / quote links sit past the display range
      text(src.slice(cur, Math.min(a, end)));
      const orig = src.slice(a, b);
      switch (f.type) {
        case 'media':
          break;
        case 'url':
          span(f.display || f.replacement || orig, 'rt-link');
          break;
        case 'mention':
        case 'hashtag':
        case 'cashtag':
          span(orig, 'rt-link');
          break;
        case 'bold':
          span(orig, 'rt-bold');
          break;
        case 'italic':
          span(orig, 'rt-italic');
          break;
        default:
          text(orig);
      }
      cur = Math.max(cur, b);
    }
    if (cur < end) text(src.slice(cur, end));

    // Trim whitespace left behind by a dropped trailing media link.
    const last = frag.lastChild;
    if (last && last.nodeType === 3) last.nodeValue = last.nodeValue.replace(/\s+$/, '');

    el.appendChild(frag);
    if (!el.textContent.trim() && plain) el.textContent = plain;
  }

  /* ── poll & community note ────────────────────────────────────────────── */

  function pollTimeLeft(poll) {
    const ends = new Date(poll.ends_at);
    const ms = ends.getTime() - Date.now();
    if (isNaN(ms) || ms <= 0) return t('pollFinal');
    const units = [['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
    for (const [unit, size] of units) {
      if (ms >= size || unit === 'minute') {
        const n = Math.max(1, Math.floor(ms / size));
        let label;
        try {
          label = new Intl.NumberFormat(state.lang === 'zh' ? 'zh-CN' : 'en', {
            style: 'unit', unit, unitDisplay: 'long'
          }).format(n);
        } catch (e) {
          label = n + ' ' + unit + (n > 1 ? 's' : '');
        }
        return t('pollLeft').replace('{t}', label);
      }
    }
    return '';
  }

  function renderPoll(box, poll) {
    box.innerHTML = '';
    if (!poll || !Array.isArray(poll.choices) || !poll.choices.length) { box.hidden = true; return; }

    const top = Math.max.apply(null, poll.choices.map((c) => c.percentage || 0));
    poll.choices.forEach((c) => {
      const pct = Math.max(0, Math.min(100, Number(c.percentage) || 0));
      const row = document.createElement('div');
      row.className = 'poll__row' + (pct === top && top > 0 ? ' is-top' : '');

      const bar = document.createElement('div');
      bar.className = 'poll__bar';
      bar.style.width = pct + '%';

      const label = document.createElement('span');
      label.className = 'poll__label';
      label.textContent = c.label;

      const val = document.createElement('span');
      val.className = 'poll__pct';
      val.textContent = (Math.round(pct * 10) / 10) + '%';

      row.appendChild(bar);
      row.appendChild(label);
      row.appendChild(val);
      box.appendChild(row);
    });

    const foot = document.createElement('div');
    foot.className = 'poll__foot';
    const votes = t('pollVotes').replace('{n}', fmtCount(poll.total_votes) || '0');
    foot.textContent = votes + ' · ' + pollTimeLeft(poll);
    box.appendChild(foot);
    box.hidden = false;
  }

  function renderNote(box, note) {
    if (!note || !note.text) { box.hidden = true; return; }
    box.querySelector('.card__note-head').textContent = t('noteTitle');
    renderRich(box.querySelector('.card__note-text'),
      Array.isArray(note.facets) ? { text: note.text, facets: note.facets } : null, note.text);
    box.hidden = false;
  }

  /* ── translation ──────────────────────────────────────────────────────── */

  /*
   * FxEmbed translates when the target language is appended to the status
   * path: /{user}/status/{id}/{lang}. It answers with `tweet.translation`, or
   * none at all when the post is already in that language. Results are cached
   * per post and language so flipping the option back and forth is free.
   */
  const trCache = new Map();

  function fetchTranslation(user, id, lang) {
    const key = id + ':' + lang;
    if (!trCache.has(key)) {
      const p = fetchTweet(user || 'i', id, lang)
        .then((tw) => (tw.translation && tw.translation.text ? tw.translation : null))
        .catch((err) => { trCache.delete(key); throw err; });
      trCache.set(key, p);
    }
    return trCache.get(key);
  }

  function langName(code, fallback) {
    if (!code) return fallback || '';
    try {
      const dn = new Intl.DisplayNames([state.lang === 'zh' ? 'zh-CN' : 'en'], { type: 'language' });
      return dn.of(code) || fallback || code;
    } catch (e) {
      return fallback || code;
    }
  }

  function fillTranslation(box, tr) {
    if (!tr) { box.hidden = true; return; }
    const from = langName(tr.source_lang, tr.source_lang_en);
    box.querySelector('.card__tr-label').textContent = t('trFrom').replace('{lang}', from);
    box.querySelector('.card__tr-text').textContent = tr.text;
    box.hidden = false;
  }

  /* Export waits on these, so a plate is never captured mid-translation. */
  const trPending = new Set();

  function translateCard(card) {
    const p = translateCardNow(card);
    trPending.add(p);
    p.finally(() => trPending.delete(p));
    return p;
  }

  /* Returns 'ok' | 'same' | 'fail' | 'off' for the toast summary. */
  async function translateCardNow(card) {
    const lang = state.translate;
    const main = card.querySelector('.card__tr:not(.card__tr--quote)');
    const quote = card.querySelector('.card__tr--quote');
    const core = card.__core;

    if (lang === 'off' || !core) {
      main.hidden = true;
      quote.hidden = true;
      return 'off';
    }

    const jobs = [];
    const author = core.author || {};
    jobs.push(core.text
      ? fetchTranslation(author.screen_name, core.id, lang).then((tr) => ({ box: main, tr }))
      : Promise.resolve({ box: main, tr: null }));

    if (core.quote && core.quote.id && core.quote.text) {
      const qa = core.quote.author || {};
      jobs.push(fetchTranslation(qa.screen_name, core.quote.id, lang).then((tr) => ({ box: quote, tr })));
    } else {
      quote.hidden = true;
    }

    const results = await Promise.allSettled(jobs);
    if (state.translate !== lang) return 'off'; // the option moved on while we waited

    let failed = false;
    let any = false;
    results.forEach((r) => {
      if (r.status === 'fulfilled') {
        fillTranslation(r.value.box, r.value.tr);
        if (r.value.tr) any = true;
      } else {
        failed = true;
      }
    });
    if (failed) return 'fail';
    return any ? 'ok' : 'same';
  }

  async function translateAll(quiet) {
    const cards = Array.from(dom.capture.querySelectorAll('.card'));
    if (!cards.length) return;
    const outcomes = await Promise.all(cards.map(translateCard));
    if (quiet) return;
    if (outcomes.indexOf('fail') !== -1) toast(t('trFail'), 'error');
    else if (outcomes.every((o) => o === 'same')) toast(t('trSame'), 'info');
  }

  /* ── card ─────────────────────────────────────────────────────────────── */

  const CARD_VARS = ['--c-bg', '--c-fg', '--c-muted', '--c-line', '--c-edge', '--c-quote', '--c-tr', '--c-link', '--c-poll'];

  function applyCardStyle(cardEl) {
    cardEl.className = 'card';
    CARD_VARS.forEach((p) => cardEl.style.removeProperty(p));

    const mode = state.card.mode;
    if (mode === 'custom') {
      const pal = cardPalette(state.card.color);
      cardEl.style.setProperty('--c-bg', state.card.color);
      cardEl.style.setProperty('--c-fg', pal.fg);
      cardEl.style.setProperty('--c-muted', pal.muted);
      cardEl.style.setProperty('--c-line', pal.line);
      cardEl.style.setProperty('--c-edge', pal.edge);
      cardEl.style.setProperty('--c-quote', pal.quote);
      if (luma(state.card.color) <= 0.42) {
        // The cobalt accent disappears on dark cards — lean on the light ink instead.
        cardEl.style.setProperty('--c-tr', pal.muted);
        cardEl.style.setProperty('--c-link', pal.fg);
        cardEl.style.setProperty('--c-poll', 'rgba(255,255,255,0.16)');
      }
    } else if (mode === 'cream' || mode === 'ink') {
      cardEl.classList.add('card--' + mode);
    }
  }

  function buildCard(tweet) {
    let core = tweet;
    let reposter = null;
    if (tweet.retweeted_status) {
      core = tweet.retweeted_status;
      reposter = tweet.author;
    } else if (tweet.reposted_by) {
      reposter = tweet.reposted_by;
    }

    const frag = document.importNode($('#tpl-card').content, true);
    const card = frag.querySelector('.card');
    const author = core.author || {};

    const ctx = card.querySelector('.card__context');
    if (reposter && reposter.name) {
      ctx.hidden = false;
      ctx.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round"><path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>' +
        '<path d="m7 23-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
      ctx.appendChild(document.createTextNode(t('retweetedBy') + ' ' + reposter.name));
    }

    card.querySelector('.card__name').textContent = author.name || '—';

    const verified = (author.verification && author.verification.verified) || author.verified;
    if (verified) card.querySelector('.card__badge').hidden = false;

    const date = fmtDate(core.created_at);
    card.querySelector('.card__handle').textContent =
      '@' + (author.screen_name || 'unknown') + (date ? ' · ' + date : '');

    if (author.avatar_url) loadImage(card.querySelector('.card__avatar'), author.avatar_url);

    const textEl = card.querySelector('.card__text');
    renderRich(textEl, core.raw_text, core.text);
    textEl.hidden = !textEl.textContent;

    if (core.replying_to) {
      const reply = card.querySelector('.card__reply');
      reply.textContent = t('replyingTo') + ' ';
      const who = document.createElement('span');
      who.className = 'rt-link';
      who.textContent = '@' + core.replying_to;
      reply.appendChild(who);
      reply.hidden = false;
    }

    renderPoll(card.querySelector('.card__poll'), core.poll);
    renderNote(card.querySelector('.card__note'), core.community_note);

    if (core.quote) {
      const q = core.quote;
      const qa = q.author || {};
      card.querySelector('.card__quote').hidden = false;
      card.querySelector('.card__quote-name').textContent = qa.name || '—';
      card.querySelector('.card__quote-handle').textContent = '@' + (qa.screen_name || '');
      renderRich(card.querySelector('.card__quote-text'), q.raw_text, q.text);
      if (qa.avatar_url) loadImage(card.querySelector('.card__quote-avatar'), qa.avatar_url);
    }

    card.querySelector('.stat-replies').textContent = fmtCount(core.replies) || '0';
    card.querySelector('.stat-retweets').textContent = fmtCount(core.retweets) || '0';
    card.querySelector('.stat-likes').textContent = fmtCount(core.likes) || '0';
    const views = card.querySelector('.card__stats .stat:last-child');
    const v = fmtCount(core.views);
    if (v == null) views.remove();
    else card.querySelector('.stat-views').textContent = v;

    applyCardStyle(card);
    return { card, core };
  }

  function parentGap(user, id) {
    const gap = document.createElement('div');
    gap.className = 'thread-gap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'parent-btn';
    btn.dataset.user = user;
    btn.dataset.id = id;
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
    btn.appendChild(document.createTextNode(t('showParentTweet')));

    gap.appendChild(btn);
    return gap;
  }

  function renderCardMedia(card) {
    if (card.__media !== undefined) renderMedia(card.__media, card.querySelector('.card__media'));
    if (card.__quoteMedia) {
      renderMedia(card.__quoteMedia, card.querySelector('.card__quote-media'), { quote: true });
    }
  }

  function refreshAllMedia() {
    dom.capture.querySelectorAll('.card').forEach(renderCardMedia);
  }

  function mountTweet(tweet, before) {
    const { card, core } = buildCard(tweet);
    const nodes = [];

    if (core.replying_to && core.replying_to_status) {
      nodes.push(parentGap(core.replying_to, core.replying_to_status));
    }
    nodes.push(card);

    nodes.forEach((n) => dom.capture.insertBefore(n, before || null));

    card.__core = core;
    card.__media = core.media;
    card.__quoteMedia = core.quote ? core.quote.media : null;
    renderCardMedia(card);

    if (state.translate !== 'off') {
      translateCard(card).then((o) => {
        if (o === 'fail') toast(t('trFail'), 'error');
      });
    }

    return { card, core };
  }

  function clearCapture() {
    dom.capture.innerHTML = '';
    watermarkEl = null;
    state.root = null;
  }

  /* ── background ───────────────────────────────────────────────────────── */

  function applyBackground() {
    const p = BG_PRESETS[state.bg.preset];
    const [a, b] = state.bg.colors;
    const cs = dom.capture.style;

    if (p && p.tile) {
      cs.backgroundImage = tileUrl(p.tile.w, p.tile.h, p.tile.svg);
      cs.backgroundSize = p.tile.w + 'px ' + p.tile.h + 'px';
      cs.backgroundColor = p.bg;
    } else {
      // Hard two-colour split, not a soft blend — a printed colour block.
      cs.backgroundImage = `linear-gradient(115deg, ${a} 0, ${a} 62%, ${b} 62%, ${b} 100%)`;
      cs.backgroundSize = 'auto';
      cs.backgroundColor = '';
    }
    cs.backgroundRepeat = 'repeat';

    const wmBase = p && p.wm ? p.wm : (luma(a) > 0.42 ? 'rgba(17,17,17,0.42)' : 'rgba(255,255,255,0.5)');
    cs.setProperty('--wm', wmBase);
  }

  function swatchFor(preset, i) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = t('bg_' + preset.id);
    b.dataset.index = i;

    if (preset.tile) {
      b.style.backgroundImage = tileUrl(preset.tile.w, preset.tile.h, preset.tile.svg);
      b.style.backgroundSize = preset.tile.w + 'px ' + preset.tile.h + 'px';
      b.style.backgroundColor = preset.bg;
    } else {
      b.style.background = preset.bg;
    }

    b.addEventListener('click', () => selectBg(i));
    return b;
  }

  function selectBg(i) {
    state.bg.preset = i;
    const p = BG_PRESETS[i];
    state.bg.colors = [p.bg, p.bg];
    dom.bgColor1.value = p.bg;
    dom.bgColor2.value = p.bg;
    dom.customBg.hidden = true;
    applyBackground();
    markSwatch(dom.bgSwatches, (s) => s.dataset.index === String(i));
  }

  function markSwatch(container, predicate) {
    container.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('is-active', predicate(s)));
  }

  function buildSwatches() {
    dom.bgSwatches.innerHTML = '';
    BG_PRESETS.forEach((p, i) => dom.bgSwatches.appendChild(swatchFor(p, i)));

    const custom = document.createElement('button');
    custom.type = 'button';
    custom.className = 'swatch swatch--custom';
    custom.title = t('custom');
    custom.dataset.index = 'custom';
    custom.textContent = '+';
    custom.addEventListener('click', () => {
      state.bg.preset = -1;
      dom.customBg.hidden = false;
      markSwatch(dom.bgSwatches, (s) => s.dataset.index === 'custom');
      applyBackground();
    });
    dom.bgSwatches.appendChild(custom);

    dom.cardSwatches.innerHTML = '';
    CARD_PRESETS.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.title = t('card_' + p.id);
      b.dataset.mode = p.mode;
      b.style.background = p.preview;
      b.addEventListener('click', () => selectCard(p.mode, p.preview));
      dom.cardSwatches.appendChild(b);
    });

    const cc = document.createElement('button');
    cc.type = 'button';
    cc.className = 'swatch swatch--custom';
    cc.title = t('custom');
    cc.dataset.mode = 'custom';
    cc.textContent = '+';
    cc.addEventListener('click', () => selectCard('custom', dom.cardColor.value));
    dom.cardSwatches.appendChild(cc);
  }

  function selectCard(mode, color) {
    state.card.mode = mode;
    state.card.color = color || state.card.color;
    dom.customCard.hidden = mode !== 'custom';
    if (mode === 'custom') {
      dom.cardColor.value = state.card.color;
      markSwatch(dom.cardSwatches, (s) => s.dataset.mode === 'custom');
    } else {
      markSwatch(dom.cardSwatches, (s) => s.dataset.mode === mode);
    }
    dom.capture.querySelectorAll('.card').forEach(applyCardStyle);
  }

  /* Radio-style spec list: the trailing <b> shows ● or ○. */
  function initSpec(el, onChange) {
    const buttons = Array.from(el.querySelectorAll('button'));

    function sync(value) {
      buttons.forEach((b) => {
        const on = b.dataset.value === String(value);
        b.setAttribute('aria-pressed', String(on));
        const mark = b.querySelector('b');
        if (mark) mark.textContent = on ? '●' : '○';
      });
    }

    buttons.forEach((b) => {
      b.addEventListener('click', () => {
        sync(b.dataset.value);
        if (onChange) onChange(b.dataset.value);
      });
    });

    return sync;
  }

  /* ── export ───────────────────────────────────────────────────────────── */

  function ensureWatermark() {
    if (!watermarkEl) {
      watermarkEl = document.createElement('div');
      watermarkEl.className = 'capture__watermark';
      watermarkEl.textContent = 'XSnap';
      dom.capture.appendChild(watermarkEl);
    }
    watermarkEl.hidden = !state.watermark;
    return watermarkEl;
  }

  async function renderCanvas() {
    if (!dom.capture.querySelector('.card')) {
      toast(t('toastNoData'), 'error');
      return null;
    }
    if (typeof html2canvas !== 'function') {
      toast(t('toastRenderLoad'), 'error');
      return null;
    }

    ensureWatermark();
    dom.capture.classList.add('is-capturing');
    dom.capture.classList.toggle('is-hide-stats', !state.stats);

    try {
      if (trPending.size) await Promise.allSettled(Array.from(trPending));
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      await nextFrame();
      await nextFrame();

      return await html2canvas(dom.capture, {
        scale: state.quality,
        useCORS: true,
        allowTaint: false,
        backgroundColor: null,
        logging: false,
        imageTimeout: 20000
      });
    } catch (err) {
      console.error(err);
      toast(t('toastRenderFail') + (err.message || err), 'error');
      return null;
    } finally {
      dom.capture.classList.remove('is-capturing');
      dom.capture.classList.remove('is-hide-stats');
      if (watermarkEl) watermarkEl.hidden = !state.watermark;
      refreshAllMedia();
    }
  }

  function downloadName() {
    const a = state.root && state.root.author ? state.root.author.screen_name : 'post';
    const id = state.root ? state.root.id : Date.now();
    return `XSnap-${a}-${id}.${state.format === 'jpg' ? 'jpg' : 'png'}`;
  }

  const canvasToBlob = (c) => new Promise((r) => c.toBlob(r, 'image/png'));

  /* JPEG has no alpha: flatten onto the ground colour first, or edges go black. */
  function canvasToJpeg(c) {
    const flat = document.createElement('canvas');
    flat.width = c.width;
    flat.height = c.height;
    const ctx = flat.getContext('2d');
    const p = BG_PRESETS[state.bg.preset];
    ctx.fillStyle = p ? p.bg : state.bg.colors[0];
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(c, 0, 0);
    return new Promise((r) => flat.toBlob(r, 'image/jpeg', 0.92));
  }

  async function download() {
    dom.downloadBtn.disabled = true;
    try {
      const canvas = await renderCanvas();
      if (!canvas) return;
      const blob = state.format === 'jpg' ? await canvasToJpeg(canvas) : await canvasToBlob(canvas);
      if (!blob) { toast(t('toastEncodeFail'), 'error'); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(t('toastDownload'), 'success');
    } finally {
      dom.downloadBtn.disabled = false;
    }
  }

  async function copyImage() {
    if (!navigator.clipboard || !window.ClipboardItem) {
      toast(t('toastCopyFail'), 'error');
      return;
    }
    dom.copyBtn.disabled = true;
    try {
      const canvas = await renderCanvas();
      if (!canvas) return;
      const blob = await canvasToBlob(canvas);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast(t('toastCopied'), 'success');
    } catch (err) {
      console.error(err);
      toast(t('toastCopyFail'), 'error');
    } finally {
      dom.copyBtn.disabled = false;
    }
  }

  /* ── flow ─────────────────────────────────────────────────────────────── */

  function showPlate(tweet, core) {
    dom.empty.hidden = true;
    dom.plate.hidden = false;

    const handle = core.author && core.author.screen_name ? '@' + core.author.screen_name : '';
    const date = fmtDate(core.created_at);
    dom.caption.textContent = [handle, date].filter(Boolean).join(' · ');
  }

  async function generate(input) {
    const parsed = parseTweetUrl(input);
    if (!parsed) {
      toast(t('toastInvalidLink'), 'error');
      return;
    }

    dom.composer.classList.add('is-busy');
    dom.fetchBtn.disabled = true;
    toast(t('toastFetch'), 'info');

    try {
      const tweet = await fetchTweet(parsed.user, parsed.id);

      clearCapture();
      dom.plate.hidden = false;
      dom.empty.hidden = true;

      const { core } = mountTweet(tweet);
      state.root = tweet;
      ensureWatermark();
      showPlate(tweet, core);

      toast(t('toastSuccess'), 'success');
    } catch (err) {
      console.error(err);
      toast(t('toastFailure') + (err.message || err), 'error');
      if (!dom.capture.querySelector('.card')) {
        dom.plate.hidden = true;
        dom.empty.hidden = false;
      }
    } finally {
      dom.composer.classList.remove('is-busy');
      dom.fetchBtn.disabled = false;
    }
  }

  async function loadParent(btn) {
    if (!btn.dataset.user || !btn.dataset.id) return;

    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = t('loadingParent');

    try {
      const tweet = await fetchTweet(btn.dataset.user, btn.dataset.id);
      const gap = btn.closest('.thread-gap');
      mountTweet(tweet, gap || btn.closest('.card'));
      if (gap) gap.remove();
      refreshAllMedia();
    } catch (err) {
      console.error(err);
      toast(t('toastParentFail'), 'error');
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  /* ── wiring ───────────────────────────────────────────────────────────── */

  /* ── prefs ────────────────────────────────────────────────────────────── */

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        bgPreset: state.bg.preset,
        bgColors: state.bg.colors,
        cardMode: state.card.mode,
        cardColor: state.card.color,
        layout: state.layout,
        quality: state.quality,
        stats: state.stats,
        watermark: state.watermark,
        translate: state.translate,
        format: state.format
      }));
    } catch (e) { /* private mode or storage full — not worth bothering anyone */ }
  }

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? JSON.parse(raw) || {} : {};
    } catch (e) {
      return {};
    }
  }

  const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const hasOption = (seg, v) => v != null && !!seg.querySelector('[data-value="' + v + '"]');

  function applyPrefs(p) {
    if (Number.isInteger(p.bgPreset) && BG_PRESETS[p.bgPreset]) {
      selectBg(p.bgPreset);
    } else if (p.bgPreset === -1 && Array.isArray(p.bgColors) && p.bgColors.every(isHex)) {
      state.bg.preset = -1;
      state.bg.colors = p.bgColors.slice(0, 2);
      dom.bgColor1.value = state.bg.colors[0];
      dom.bgColor2.value = state.bg.colors[1];
      dom.customBg.hidden = false;
      markSwatch(dom.bgSwatches, (s) => s.dataset.index === 'custom');
      applyBackground();
    }

    if (p.cardMode === 'custom' && isHex(p.cardColor)) selectCard('custom', p.cardColor);
    else if (CARD_PRESETS.some((c) => c.mode === p.cardMode)) {
      selectCard(p.cardMode, CARD_PRESETS.find((c) => c.mode === p.cardMode).preview);
    }

    if (hasOption(dom.layoutSeg, p.layout)) { state.layout = p.layout; dom.layoutSync(p.layout); }
    if (hasOption(dom.qualitySeg, p.quality)) { state.quality = Number(p.quality); dom.qualitySync(p.quality); }
    if (hasOption(dom.translateSeg, p.translate)) { state.translate = p.translate; dom.translateSync(p.translate); }
    if (hasOption(dom.formatSeg, p.format)) { state.format = p.format; dom.formatSync(p.format); }

    if (typeof p.stats === 'boolean') { state.stats = p.stats; dom.optStats.checked = p.stats; }
    if (typeof p.watermark === 'boolean') { state.watermark = p.watermark; dom.optWatermark.checked = p.watermark; }
    updateDownloadLabel();
  }

  function updateDownloadLabel() {
    dom.downloadBtn.textContent = t('downloadAs').replace('{fmt}', state.format === 'jpg' ? 'JPG' : 'PNG');
  }

  /* ── theme ────────────────────────────────────────────────────────────── */

  /*
   * auto follows the system and keeps following it; light / dark are pinned.
   * The <head> script already applied the saved choice before first paint.
   */
  const THEME_KEY = 'xsnap:theme';
  const THEMES = ['auto', 'light', 'dark'];
  const THEME_ICONS = {
    auto: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 1a5 5 0 0 1 0 10z" fill="currentColor"/></svg>',
    light: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
    dark: '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="5.7" fill="currentColor"/></svg>'
  };
  const darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  let themePref = 'auto';

  function applyTheme() {
    const dark = themePref === 'dark' || (themePref === 'auto' && !!(darkQuery && darkQuery.matches));
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const key = 'theme' + themePref[0].toUpperCase() + themePref.slice(1);
    dom.themeBtn.innerHTML = THEME_ICONS[themePref];
    dom.themeBtn.appendChild(document.createTextNode(t(key)));
    dom.themeBtn.title = t('themeTitle');
    dom.themeBtn.setAttribute('aria-label', t('themeTitle') + ' — ' + t(key));
  }

  function initTheme() {
    try { themePref = localStorage.getItem(THEME_KEY) || 'auto'; } catch (e) { /* ignore */ }
    if (THEMES.indexOf(themePref) === -1) themePref = 'auto';
    applyTheme();

    dom.themeBtn.addEventListener('click', () => {
      themePref = THEMES[(THEMES.indexOf(themePref) + 1) % THEMES.length];
      try { localStorage.setItem(THEME_KEY, themePref); } catch (e) { /* ignore */ }
      applyTheme();
    });
    if (darkQuery) {
      const onChange = () => { if (themePref === 'auto') applyTheme(); };
      if (darkQuery.addEventListener) darkQuery.addEventListener('change', onChange);
      else if (darkQuery.addListener) darkQuery.addListener(onChange);
    }
  }

  /* ── paste ────────────────────────────────────────────────────────────── */

  async function pasteFromClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      toast(t('toastPasteDenied'), 'error');
      dom.urlInput.focus();
      return;
    }
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch (e) {
      toast(t('toastPasteDenied'), 'error');
      dom.urlInput.focus();
      return;
    }
    const found = (text.match(/\S+/g) || []).find((w) => parseTweetUrl(w));
    if (!found) {
      toast(t('toastPasteEmpty'), 'info');
      return;
    }
    dom.urlInput.value = found;
    generate(found);
  }

  /* Pasting a post link into the empty field goes straight to the image. */
  function onInputPaste(e) {
    const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (dom.urlInput.value.trim() || !parseTweetUrl(text.trim())) return;
    e.preventDefault();
    dom.urlInput.value = text.trim();
    generate(text.trim());
  }

  function bind() {
    dom.urlInput.addEventListener('paste', onInputPaste);

    dom.composer.addEventListener('submit', (e) => {
      e.preventDefault();
      generate(dom.urlInput.value);
    });

    let exampleIdx = 0;
    dom.exampleBtn.addEventListener('click', () => {
      const ex = EXAMPLES[exampleIdx % EXAMPLES.length];
      exampleIdx++;
      // The translation example only makes sense with translation on.
      if (ex.translate && state.translate === 'off') {
        const lang = state.lang === 'zh' ? 'zh' : 'en';
        state.translate = lang;
        dom.translateSync(lang);
        savePrefs();
      }
      dom.urlInput.value = ex.url;
      generate(ex.url);
    });

    dom.pasteBtn.addEventListener('click', pasteFromClipboard);

    dom.shuffleBg.addEventListener('click', () => {
      let i = Math.floor(Math.random() * BG_PRESETS.length);
      if (i === state.bg.preset) i = (i + 1) % BG_PRESETS.length;
      selectBg(i);
    });

    dom.bgColor1.addEventListener('input', () => {
      state.bg.preset = -1;
      state.bg.colors[0] = dom.bgColor1.value;
      dom.customBg.hidden = false;
      markSwatch(dom.bgSwatches, (s) => s.dataset.index === 'custom');
      applyBackground();
    });
    dom.bgColor2.addEventListener('input', () => {
      state.bg.preset = -1;
      state.bg.colors[1] = dom.bgColor2.value;
      dom.customBg.hidden = false;
      markSwatch(dom.bgSwatches, (s) => s.dataset.index === 'custom');
      applyBackground();
    });

    dom.cardColor.addEventListener('input', () => {
      state.card.mode = 'custom';
      state.card.color = dom.cardColor.value;
      dom.customCard.hidden = false;
      markSwatch(dom.cardSwatches, (s) => s.dataset.mode === 'custom');
      dom.capture.querySelectorAll('.card').forEach(applyCardStyle);
    });

    dom.layoutSync = initSpec(dom.layoutSeg, (v) => {
      state.layout = v;
      refreshAllMedia();
    });
    dom.qualitySync = initSpec(dom.qualitySeg, (v) => {
      state.quality = Number(v);
    });
    dom.translateSync = initSpec(dom.translateSeg, (v) => {
      state.translate = v;
      translateAll(false);
    });
    dom.formatSync = initSpec(dom.formatSeg, (v) => {
      state.format = v;
      updateDownloadLabel();
    });
    dom.layoutSync(state.layout);
    dom.qualitySync(state.quality);

    // Every control lives in the rail; save after whatever it changed.
    ['click', 'input', 'change'].forEach((ev) =>
      dom.rail.addEventListener(ev, () => setTimeout(savePrefs, 0)));

    dom.optStats.addEventListener('change', () => {
      state.stats = dom.optStats.checked;
      dom.capture.classList.toggle('is-hide-stats', !state.stats);
    });

    dom.optWatermark.addEventListener('change', () => {
      state.watermark = dom.optWatermark.checked;
      if (watermarkEl) watermarkEl.hidden = !state.watermark;
    });

    dom.downloadBtn.addEventListener('click', download);
    dom.copyBtn.addEventListener('click', copyImage);

    dom.capture.addEventListener('click', (e) => {
      const btn = e.target.closest('.parent-btn');
      if (btn) loadParent(btn);
    });

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dom.capture.querySelector('.card')) download();
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(refreshAllMedia, 180);
    });
  }

  function collect() {
    dom.composer = $('#composer');
    dom.urlInput = $('#tweet-url');
    dom.fetchBtn = $('#fetch-btn');
    dom.exampleBtn = $('#example-btn');
    dom.pasteBtn = $('#paste-btn');
    dom.themeBtn = $('#theme-btn');
    dom.rail = $('#rail');
    dom.formatSeg = $('#format-seg');
    dom.empty = $('#empty');
    dom.plate = $('#plate');
    dom.caption = $('#caption');
    dom.capture = $('#capture-area');
    dom.toasts = $('#toast-container');

    dom.bgSwatches = $('#bg-swatches');
    dom.cardSwatches = $('#card-swatches');
    dom.customBg = $('#custom-bg');
    dom.customCard = $('#custom-card');
    dom.bgColor1 = $('#bg-color-1');
    dom.bgColor2 = $('#bg-color-2');
    dom.cardColor = $('#card-color-custom');
    dom.shuffleBg = $('#shuffle-bg');

    dom.layoutSeg = $('#layout-seg');
    dom.qualitySeg = $('#quality-seg');
    dom.translateSeg = $('#translate-seg');

    dom.optStats = $('#opt-stats');
    dom.optWatermark = $('#opt-watermark');
    dom.downloadBtn = $('#download-btn');
    dom.copyBtn = $('#copy-btn');
  }

  function boot() {
    collect();
    initLang();
    initTheme();
    buildSwatches();
    selectBg(0);
    selectCard('light', '#ffffff');

    bind();
    applyPrefs(loadPrefs());
    ensureWatermark();

    window.XSnap = {
      generate,
      download,
      copyImage,
      refresh: refreshAllMedia,
      mount: mountTweet,
      state
    };

    const params = new URLSearchParams(location.search);
    const tr = params.get('tr');
    if (tr && dom.translateSeg.querySelector('[data-value="' + tr + '"]')) {
      state.translate = tr; // a link's choice wins over the saved one
      dom.translateSync(tr);
    }

    const deep = params.get('url');
    if (deep) {
      dom.urlInput.value = deep;
      generate(deep);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
