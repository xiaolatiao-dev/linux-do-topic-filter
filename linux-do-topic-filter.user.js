// ==UserScript==
// @name         LINUX DO 话题过滤器
// @namespace    local.linux-do.topic-filter
// @version      1.4.6
// @description  话题过滤：标题/标签/发帖人包含与排除正则、权限等级、回复数、首帖与累计点赞数范围；内容过滤：首帖和跟帖的正文正则、字符数与点赞数范围，以及跟帖回复者正则。支持完全隐藏或马赛克点击展示、动态加载与配置保存，不主动增加 HTTP 请求。
// @author       xiaolatiao-dev
// @homepageURL  https://github.com/xiaolatiao-dev/linux-do-topic-filter
// @supportURL   https://github.com/xiaolatiao-dev/linux-do-topic-filter/issues
// @updateURL    https://raw.githubusercontent.com/xiaolatiao-dev/linux-do-topic-filter/main/linux-do-topic-filter.user.js
// @downloadURL  https://raw.githubusercontent.com/xiaolatiao-dev/linux-do-topic-filter/main/linux-do-topic-filter.user.js
// @match        https://linux.do/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  const KEY = 'linux-do-topic-filter-v1';
  const defaults = { enabled: true, titleIn: '', titleOut: '', tagIn: '', tagOut: '', authorIn: '', authorOut: '', replyIn: '', replyOut: '', contentIn: '', contentOut: '', level: '0', min: '', max: '', opLikesMin: '', opLikesMax: '', totalLikesMin: '', totalLikesMax: '', charsMin: '', charsMax: '', postLikesMin: '', postLikesMax: '', displayMode: 'hide' };
  const fields = { titleIn: '标题包含', titleOut: '标题排除', tagIn: '标签包含', tagOut: '标签排除', authorIn: '发帖人包含', authorOut: '发帖人排除', replyIn: '回复者包含', replyOut: '回复者排除', contentIn: '内容包含', contentOut: '内容排除' };
  const ranges = [['min', 'max', '回复数'], ['opLikesMin', 'opLikesMax', '首帖点赞数'], ['totalLikesMin', 'totalLikesMax', '累计点赞数'], ['charsMin', 'charsMax', '字符数'], ['postLikesMin', 'postLikesMax', '内容点赞数']];
  const validCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const inRange = (value, min, max) => (min == null || value >= min) && (max == null || value <= max);

  function postLikeCount(post) {
    if (validCount(post.like_count) !== null) return post.like_count;
    if (!Array.isArray(post.actions_summary)) return null;
    const like = post.actions_summary.find(action => action.id === 2);
    return like ? validCount(like.count ?? 0) : 0;
  }

  function createLikeCache(onChange = () => {}) {
    const topics = new Map(), posts = new Map();
    function put(map, id, value) {
      if (id == null) return;
      const key = String(id);
      map.delete(key); map.set(key, value);
      if (map.size > 10000) map.delete(map.keys().next().value);
    }
    function ingest(data) {
      if (!data || typeof data !== 'object') return;
      let changed = false;
      const lists = [data.topic_list?.topics, data.suggested_topics, data.similar_topics,
        ...(data.category_list?.categories || []).map(category => category.topics)];
      for (const list of lists) if (Array.isArray(list)) for (const topic of list) {
        put(topics, topic.id, { opLikes: validCount(topic.op_like_count), totalLikes: validCount(topic.like_count) });
        changed = true;
      }
      const postList = data.post_stream?.posts || (Array.isArray(data.posts) ? data.posts : null);
      for (const post of postList || (data.id && data.post_number ? [data] : [])) {
        put(posts, post.id, postLikeCount(post)); changed = true;
      }
      if (changed) onChange();
    }
    function preload(text) {
      try {
        const data = JSON.parse(text);
        ingest(data);
        for (const [key, value] of Object.entries(data)) {
          if (!/topic|post|categor/i.test(key)) continue;
          try { ingest(typeof value === 'string' ? JSON.parse(value) : value); } catch { /* unrelated preload */ }
        }
      } catch { /* A partially parsed preload element will be retried once ready. */ }
    }
    return { topics, posts, ingest, preload };
  }

  // Observe copies of existing same-origin JSON responses; never issue per-topic requests.
  function observeResponses(page, ingest) {
    const accepts = value => {
      try { const url = new URL(value, page.location.href); return url.origin === page.location.origin && /\.json$/.test(url.pathname); }
      catch { return false; }
    };
    if (typeof page.fetch === 'function') {
      const originalFetch = page.fetch;
      page.fetch = function (...args) {
        const promise = Reflect.apply(originalFetch, this, args);
        promise.then(response => {
          if (response.ok && accepts(response.url || args[0]?.url || args[0])) {
            try { response.clone().json().then(ingest).catch(() => {}); } catch { /* not JSON */ }
          }
        }, () => {}).catch(() => {});
        return promise;
      };
    }
    const prototype = page.XMLHttpRequest?.prototype;
    if (prototype) {
      const originalSend = prototype.send;
      prototype.send = function (...args) {
        this.addEventListener('load', () => {
          if (this.status < 200 || this.status >= 300 || !accepts(this.responseURL)) return;
          try {
            if (this.responseType === 'json') ingest(this.response);
            else if (!this.responseType || this.responseType === 'text') ingest(JSON.parse(this.responseText));
          } catch { /* Preserve the site's handling of non-JSON responses. */ }
        }, { once: true });
        return Reflect.apply(originalSend, this, args);
      };
    }
  }

  function matchesPost(post, config, rules) {
    if (!config.enabled) return true;
    if (post.number > 1 && !matchesReply(post, config, rules)) return false;
    if (post.content !== null) {
      if (rules.contentIn.length && !rules.contentIn.some(re => re.test(post.content))) return false;
      if (rules.contentOut.some(re => re.test(post.content))) return false;
      if (!inRange(Array.from(post.content).length, rules.charsMin, rules.charsMax)) return false;
    }
    // Missing API data is pending, not zero: keep it visible until data arrives.
    if (post.likes != null && !inRange(post.likes, rules.postLikesMin, rules.postLikesMax)) return false;
    return true;
  }

  function readPost(row, cache) {
    const number = Number(row.getAttribute('data-post-number'));
    if (!Number.isInteger(number) || number < 1) return null;
    const author = row.querySelector('.topic-meta-data .names [data-user-card], .topic-avatar a.main-avatar[data-user-card]');
    const id = row.querySelector('article[data-post-id]')?.getAttribute('data-post-id');
    const cooked = row.querySelector('.cooked');
    let content = null;
    if (cooked) {
      const copy = cooked.cloneNode(true);
      copy.querySelectorAll('script,style,.cooked-selection-barrier').forEach(el => el.remove());
      content = copy.textContent.replace(/\r\n?/g, '\n').trim();
    }
    return { number, username: author?.getAttribute('data-user-card') || null, content, likes: cache.posts.get(id) ?? null };
  }

  function matchesUser(username, include, exclude) {
    return (!include.length || (!!username && include.some(re => re.test(username)))) &&
      !(username && exclude.some(re => re.test(username)));
  }

  function readAuthor(row) {
    // Never assume the first/latest avatar is the original poster.
    const original = [...row.querySelectorAll('.posters a[data-user-card]')].find(link =>
      /原始发帖人|Original Poster/i.test(link.querySelector('img')?.getAttribute('title') || link.getAttribute('title') || ''));
    return original?.getAttribute('data-user-card') || null;
  }

  function readReply(row) {
    const number = Number(row.getAttribute('data-post-number'));
    if (!Number.isInteger(number) || number <= 1) return null;
    const author = row.querySelector('.topic-meta-data .names [data-user-card], .topic-avatar a.main-avatar[data-user-card]');
    return { number, username: author?.getAttribute('data-user-card') || null };
  }

  function matchesReply(reply, config, rules) {
    return !config.enabled || matchesUser(reply.username, rules.replyIn, rules.replyOut);
  }

  function compile(text, label) {
    return text.split(/\r?\n/).map((line, i) => {
      line = line.trim();
      if (!line) return null;
      try {
        const literal = line.match(/^\/(.*)\/([a-z]*)$/);
        const re = literal ? new RegExp(literal[1], literal[2]) : new RegExp(line, 'i');
        // Global/sticky regexes otherwise retain lastIndex between topics.
        return new RegExp(re.source, re.flags.replace(/[gy]/g, ''));
      } catch (e) { throw new Error(`${label}第 ${i + 1} 行：${e.message}`); }
    }).filter(Boolean);
  }

  function prepare(config) {
    const rules = {};
    for (const [key, label] of Object.entries(fields)) rules[key] = compile(config[key], label);
    for (const [min, max, label] of ranges) {
      for (const key of [min, max]) {
        const value = config[key] ?? '';
        if (value !== '' && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) {
          throw new Error(`${label}必须是非负整数，留空表示不限。`);
        }
        rules[key] = value === '' ? null : Number(value);
      }
      if (rules[min] !== null && rules[max] !== null && rules[min] > rules[max]) throw new Error(`${label}下限不能大于上限。`);
    }
    return rules;
  }

  function matches(topic, config, rules) {
    if (!config.enabled) return true;
    const any = (patterns, values) => patterns.some(re => values.some(value => re.test(value)));
    if (rules.titleIn.length && !any(rules.titleIn, [topic.title])) return false;
    if (any(rules.titleOut, [topic.title])) return false;
    if (rules.tagIn.length && !any(rules.tagIn, topic.tags)) return false;
    if (any(rules.tagOut, topic.tags)) return false;
    if (!matchesUser(topic.author, rules.authorIn, rules.authorOut)) return false;
    if (Number(config.level) && (topic.level === null || topic.level < Number(config.level))) return false;
    if (rules.min !== null && (topic.replies === null || topic.replies < rules.min)) return false;
    if (rules.max !== null && (topic.replies === null || topic.replies > rules.max)) return false;
    if (topic.opLikes != null && !inRange(topic.opLikes, rules.opLikesMin, rules.opLikesMax)) return false;
    if (topic.totalLikes != null && !inRange(topic.totalLikes, rules.totalLikesMin, rules.totalLikesMax)) return false;
    return true;
  }

  function readTopic(row) {
    const title = row.querySelector('a.raw-topic-link, a.title');
    if (!title) return null;
    const categories = [...row.querySelectorAll('a.badge-category__wrapper, .badge-category')];
    const categoryText = categories.map(el => `${el.textContent} ${el.getAttribute('href') || ''}`).join(' ');
    const levelMatch = categoryText.match(/\bLv\s*([0-3])\b/i) || row.className.match(/-lv([0-3])\b/i);
    const level = levelMatch ? Number(levelMatch[1]) : categories.some(el => el.matches('.restricted') || el.querySelector('.restricted')) ? null : 0;
    const count = row.querySelector('.posts .badge-posts, .badge-posts');
    const label = count?.getAttribute('aria-label') || '';
    const exact = label.match(/([\d,，\s]+)\s*(?:条回复|repl(?:y|ies))/i);
    const visible = count?.textContent.trim() || '';
    // Never compare rounded counts such as 1.2k as if they were exact.
    const numeric = exact ? exact[1].replace(/[,，\s]/g, '') : /^\d[\d,]*$/.test(visible) ? visible.replace(/,/g, '') : '';
    return {
      title: title.textContent.trim(),
      author: readAuthor(row),
      tags: [...row.querySelectorAll('.discourse-tag')].map(el => el.getAttribute('data-tag-name') || el.textContent.trim()),
      level, replies: numeric === '' ? null : Number(numeric)
    };
  }

  // Allow the same parsing and matching code to be verified outside the browser.
  if (typeof module !== 'undefined' && module.exports && typeof document === 'undefined') {
    module.exports = { defaults, compile, prepare, matches, readTopic, readAuthor, readReply, matchesReply, matchesUser, matchesPost, readPost, postLikeCount, createLikeCache, observeResponses };
    return;
  }
  let dataChanged = () => {};
  const likeCache = createLikeCache(() => dataChanged());
  try { observeResponses(typeof unsafeWindow === 'undefined' ? window : unsafeWindow, likeCache.ingest); } catch { /* Preloaded data remains usable. */ }
  function initialize() {
  if (document.getElementById('ldtf-host')) return;
  const preloaded = document.querySelector('#data-preloaded');
  if (preloaded) likeCache.preload(preloaded.textContent);
  let config;
  let rules;
  let startupError = '';
  try {
    config = { ...defaults, ...GM_getValue(KEY, {}) };
    rules = prepare(config);
  } catch (e) {
    config = { ...defaults, enabled: false };
    rules = prepare(config);
    startupError = `读取配置失败，已暂停过滤：${e.message}`;
  }
  const style = document.createElement('style');
  style.textContent = `
    body:has(#reply-control:is(.open,.draft,.fullscreen)) #ldtf-host::part(indicator){
      opacity:0;visibility:hidden;pointer-events:none;interactivity:inert}
    [data-ldtf-state="hidden"]{display:none!important}
    [data-ldtf-state="mosaic"]{cursor:pointer}
    [data-ldtf-state="mosaic"] > td{position:relative}
    [data-ldtf-state="mosaic"] > td > :not(.ldtf-reveal){filter:blur(7px);pointer-events:none;user-select:none}
    [data-post-number][data-ldtf-state="mosaic"],li[data-ldtf-state="mosaic"]{position:relative}
    li[data-ldtf-state="mosaic"] > :not(.ldtf-reveal){filter:blur(7px);pointer-events:none;user-select:none}
    .topic-post[data-ldtf-state="mosaic"] > :not(.ldtf-reveal){filter:blur(7px);pointer-events:none;user-select:none}
    .ldtf-reveal{--ldtf-base:var(--secondary,Canvas);--ldtf-ink:var(--primary,CanvasText);
      position:absolute;inset:0;z-index:2;width:100%;height:100%;border:0;padding:0;
      display:flex;align-items:center;justify-content:center;
      background:linear-gradient(110deg,color-mix(in srgb,var(--ldtf-base) 8%,transparent),
        color-mix(in srgb,var(--ldtf-base) 22%,transparent) 50%,color-mix(in srgb,var(--ldtf-base) 6%,transparent));
      color:var(--ldtf-ink);cursor:pointer;font:inherit}
    .ldtf-reveal .ldtf-reveal-pill{box-sizing:border-box;display:inline-flex;align-items:center;gap:5px;
      height:29px;padding:0 10px;max-width:100%;white-space:nowrap;border-radius:999px;
      background:color-mix(in srgb,var(--ldtf-base) 58%,transparent);backdrop-filter:blur(4px);
      border:1px solid color-mix(in srgb,var(--ldtf-ink) 13%,transparent);
      box-shadow:0 1px 4px color-mix(in srgb,var(--ldtf-ink) 6%,transparent);
      font-size:12px;line-height:1;font-weight:400}
    .ldtf-reveal .ldtf-reveal-muted{color:var(--primary-medium,GrayText);font-weight:400}
    .ldtf-reveal .ldtf-reveal-action{color:var(--ldtf-ink);font-weight:400}
    .ldtf-reveal svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7}
    .topic-post > .ldtf-reveal .ldtf-reveal-pill{height:26px;padding:0 8px;gap:4px;font-size:11px}
    .topic-post > .ldtf-reveal svg{width:13px;height:13px}
    .ldtf-reveal:focus-visible{outline:none}
    .ldtf-reveal:focus-visible .ldtf-reveal-pill{outline:2px solid var(--tertiary,Highlight);outline-offset:2px}
  `;
  document.head.append(style);
  const host = document.createElement('div');
  host.id = 'ldtf-host';
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const chipMarkup = name => `<div class="rule-field" data-rule="${name}"><div class="field-heading"><label for="rule-${name}">${fields[name]}</label><span class="count" aria-label="规则数量">0</span></div><div class="chip-box"><div class="chips"></div><input id="rule-${name}" type="text" spellcheck="false" autocomplete="off" placeholder="输入规则，Enter 添加"></div></div>`;
  const rangeMarkup = (label, min, max) => `<div class="range-field" data-min="${min}" data-max="${max}" data-label="${label}"><span class="field-label">${label}</span><button class="range-toggle" type="button" aria-label="设置${label}" aria-expanded="false" aria-controls="range-${min}">不限 · 点击设置范围</button><div class="range" id="range-${min}" hidden><input aria-label="${label.replace('范围', '')} ≥ N" name="${min}" type="number" min="0" step="1" placeholder="不限"><span>–</span><input aria-label="${label.replace('范围', '')} ≤ N" name="${max}" type="number" min="0" step="1" placeholder="不限"></div></div>`;
  root.innerHTML = `
    <style>
      :host{font:13px/1.45 system-ui,sans-serif;color:var(--primary,CanvasText);color-scheme:light dark;
        --panel:var(--secondary,Canvas);--ink:var(--primary,CanvasText);--muted:var(--primary-high,GrayText);
        --line:var(--primary-low-mid,GrayText);--soft:var(--primary-very-low,ButtonFace);
        --accent:var(--tertiary,Highlight);--on-accent:var(--secondary,HighlightText)}
      *{box-sizing:border-box}button,input,select{font:inherit;color:inherit}button{cursor:pointer}
      button{height:32px;border:1px solid var(--line);border-radius:8px;padding:0 10px;background:var(--panel)}
      :is(button,input,select):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
      button:disabled,input:disabled,select:disabled{cursor:default}
      #toggle{position:fixed;right:20px;bottom:22px;z-index:10000;
        --capsule-bg:var(--tf-bg,var(--secondary,light-dark(#fff,#1b1e24)));
        display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;
        max-width:calc(100vw - 24px);white-space:nowrap;font-size:12px;font-weight:600;
        color:var(--tf-muted,var(--primary-medium,var(--primary-high,light-dark(#6b7280,#9aa0a8))));
        background:color-mix(in srgb,var(--capsule-bg) 84%,transparent);backdrop-filter:blur(8px);
        border:1px solid var(--tf-border,var(--primary-low-mid,var(--primary-low,light-dark(#dfe3e8,#343a42))));
        box-shadow:0 1px 4px rgba(0,0,0,.08);transition:background-color 150ms ease,color 150ms ease,border-color 150ms ease,
          opacity 130ms ease,visibility 130ms ease}
      #toggle svg{flex:none}
      #toggle span{overflow:hidden;text-overflow:ellipsis}
      #toggle .full,#toggle:is(:hover,:focus-visible) .short{display:none}
      #toggle:is(:hover,:focus-visible) .full{display:block}
      #toggle:is(:hover,:focus-visible){background:color-mix(in srgb,var(--capsule-bg) 94%,transparent);
        color:var(--tf-text,var(--primary,light-dark(#1a1d21,#e8eaed)));
        border-color:var(--tf-border-strong,var(--primary-medium,light-dark(#c3c9d1,#4a515b)))}
      #toggle:focus-visible{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}
      @media(prefers-reduced-motion:reduce){#toggle{transition:none}}
      dialog{color:var(--ink);background:var(--panel);width:min(680px,calc(100vw - 32px));max-height:min(720px,85vh);border:1px solid var(--line);border-radius:14px;padding:0;box-shadow:0 16px 70px #0005;overflow:hidden}
      dialog::backdrop{background:#0006}form{display:flex;flex-direction:column;max-height:calc(min(720px,85vh) - 2px)}
      header{flex:none;padding:16px 16px 8px}.heading-row{display:flex;align-items:center;gap:12px}
      h2{font-size:16px;margin:0;font-weight:700;flex:1}h3{font-size:13px;margin:0 0 10px}
      p{margin:8px 0 0}.subtitle,.hint,.note{font-size:12px;color:var(--muted)}.hint{padding:8px;background:var(--soft);border-radius:8px}
      #close{border:0;background:transparent;font-size:16px;padding:0 8px}
      .switch{display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;white-space:nowrap}
      .switch input{appearance:none;width:32px;height:18px;border:1px solid var(--line);border-radius:20px;background:var(--soft);margin:0;position:relative;cursor:pointer}
      .switch input::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--ink)}
      .switch input:checked{background:var(--accent);border-color:var(--accent)}.switch input:checked::after{left:16px;background:var(--on-accent)}
      .body{overflow-y:auto;min-height:0;padding:12px 16px}fieldset{border:0;margin:0;padding:0;min-width:0}fieldset:disabled{opacity:.5}
      .conditions,.more-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.condition-column{min-width:0}
      .condition-column h3::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--success,#398858);margin-right:6px}
      .condition-column.exclude h3::before{background:var(--danger,#c97828)}
      .rule-field+.rule-field{margin-top:10px}.field-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;gap:8px}
      label,.field-label{font-weight:600;font-size:13px}.count{font-size:11px;color:var(--muted);background:var(--soft);border-radius:12px;padding:0 6px}
      .chip-box{min-height:38px;padding:5px 7px;border:1px solid var(--line);border-radius:9px;display:flex;align-items:center;flex-wrap:wrap;gap:6px;cursor:text}
      .chip-box:focus-within{outline:2px solid var(--accent);outline-offset:1px}.chips{display:contents}
      .chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;background:var(--soft);border-radius:20px;padding:1px 4px 1px 8px}
      .chip-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:220px}
      .chip button{height:22px;min-width:22px;padding:0;border:0;background:transparent;border-radius:50%}
      .chip-box input{width:100px;min-width:40px;flex:1;border:0;outline:none;background:transparent;height:24px;padding:0}
      .numeric-row{display:grid;grid-template-columns:1fr 1.35fr 1fr;gap:10px;margin-top:12px;align-items:end}
      .numeric-row label{display:block}.numeric-row select,.numeric-row input,.numeric-row button,.display-row select{height:34px;width:100%;min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:0 8px;margin-top:4px}
      .range{display:flex;align-items:center;gap:6px}.range input{width:0;flex:1}.range span{margin-top:4px}
      .display-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px}.display-row select{width:auto;margin:0;max-width:55%}
      footer{flex:none;padding:10px 16px;background:var(--soft);border-top:1px solid var(--line)}
      .footer-row{display:flex;align-items:center;justify-content:space-between;gap:10px}.actions{display:flex;gap:8px;flex-shrink:0}.ghost{border-color:transparent;background:transparent}
      #status{font-size:12px;color:var(--muted);margin:0}#error{color:var(--danger,#d63638);white-space:pre-wrap;margin:0 0 8px;max-height:64px;overflow:auto}#error:empty{display:none}
      .primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}[hidden]{display:none!important}
      @media(max-width:560px){.conditions,.more-grid{grid-template-columns:1fr}.numeric-row{grid-template-columns:1fr 1fr}.numeric-row>div:last-child{grid-column:1/-1}.footer-row{flex-wrap:wrap}.actions{margin-left:auto}.heading-row{gap:8px}.switch{font-size:12px}.display-row{align-items:flex-start}.chip-text{max-width:200px}}
      /* Appendix A: visual overrides only; all tokens and rules are dialog-scoped. */
      dialog{
        --tf-bg:var(--secondary,light-dark(#ffffff,#1b1e24));
        --tf-bg-muted:var(--primary-very-low,var(--primary-low,light-dark(#f4f5f7,#23272e)));
        --tf-border:var(--primary-low-mid,var(--primary-low,light-dark(#dfe3e8,#343a42)));
        --tf-border-strong:var(--primary-medium,light-dark(#c3c9d1,#4a515b));
        --tf-text:var(--primary,light-dark(#1a1d21,#e8eaed));
        --tf-muted:var(--primary-medium,var(--primary-high,light-dark(#6b7280,#9aa0a8)));
        --tf-accent:var(--tertiary,light-dark(#0088cc,#4da3ff));
        --tf-accent-soft:color-mix(in srgb,var(--tf-accent) 12%,transparent);
        --tf-exclude-soft:color-mix(in srgb,#e5484d 10%,transparent);
        --tf-include-dot:#22c55e;--tf-exclude-dot:#e5484d;
        --tf-focus-ring:0 0 0 3px color-mix(in srgb,var(--tf-accent) 22%,transparent);
        --tf-delete-hover:rgb(from var(--tf-text)
          clamp(0,calc((r - 128) * 255),255) clamp(0,calc((g - 128) * 255),255) clamp(0,calc((b - 128) * 255),255)
          / calc(.08 + .02 * clamp(0,calc(r - 128),1)));
        --tf-shadow-color:rgb(from var(--tf-bg) 0 0 0 / calc(.10 + .06 * clamp(0,calc(r - 128),1)));
        padding:16px 20px 12px;border-radius:16px;border:1px solid var(--tf-border);
        background:var(--tf-bg);color:var(--tf-text);box-shadow:0 12px 32px var(--tf-shadow-color)}
      dialog form{max-height:calc(min(720px,85vh) - 30px)}
      dialog header{padding:0 0 8px}dialog .body{padding:0 0 12px;scrollbar-gutter:stable}
      dialog :is(.control-group,.form-row){margin:0}
      dialog .hint{background:var(--tf-bg-muted);border-radius:8px;padding:8px 10px;
        font-size:12px;line-height:1.5;color:var(--tf-muted);border:0;box-shadow:none}
      dialog .condition-column h3{font-size:12.5px;font-weight:700;color:var(--tf-muted);letter-spacing:.4px;margin:14px 0 8px}
      dialog .condition-column h3::before{width:7px;height:7px;background:var(--tf-include-dot)}
      dialog .condition-column.exclude h3::before{background:var(--tf-exclude-dot)}
      dialog .field-heading label{font-size:12.5px;font-weight:600}
      dialog .count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;
        padding:0 5px;border-radius:999px;font-size:11px;line-height:18px;font-weight:600;
        background:var(--tf-bg-muted);color:var(--tf-muted)}
      dialog .rule-field:has(.chip) .count{background:var(--tf-accent-soft);color:var(--tf-accent);font-weight:700}
      dialog .chip-box{min-height:38px;padding:4px 7px;border-radius:9px;border:1px solid var(--tf-border);
        background:var(--tf-bg);box-shadow:none;gap:6px;outline:none}
      dialog .chip-box:hover{border-color:var(--tf-border-strong)}
      dialog .chip-box:focus-within{border-color:var(--tf-accent);box-shadow:var(--tf-focus-ring);outline:none}
      dialog .chip-box input{height:26px;font-size:13px;border:0;box-shadow:none;background:transparent;border-radius:0;color:var(--tf-text)}
      dialog .chip-box input::placeholder{color:var(--tf-muted);opacity:1}
      dialog .chip{height:24px;padding:0 6px 0 9px;border-radius:999px;font-size:12.5px;gap:6px;
        background:var(--tf-accent-soft);color:var(--tf-text)}
      dialog :is(.exclude,[data-rule="replyOut"]) .chip{background:var(--tf-exclude-soft)}
      dialog .chip button{display:inline-flex;align-items:center;justify-content:center;min-width:16px;width:16px;height:16px;
        padding:0;border:0;border-radius:50%;color:var(--tf-muted);background:transparent;box-shadow:none;line-height:1}
      dialog .chip button:hover{background:var(--tf-delete-hover);color:var(--tf-text)}
      dialog :is(.numeric-row select,.numeric-row input,.display-row select){height:34px;border-radius:8px;
        font-size:13px;font-weight:400;border:1px solid var(--tf-border);background:var(--tf-bg);color:var(--tf-text);box-shadow:none}
      dialog :is(.numeric-row select,.numeric-row input,.display-row select):hover{border-color:var(--tf-border-strong)}
      dialog :is(button,input,select):focus-visible{outline:none;border-color:var(--tf-accent);box-shadow:var(--tf-focus-ring)}
      dialog .chip-box input:focus-visible{box-shadow:none}
      dialog .display-row label{font-size:13px;font-weight:600}
      dialog .note{font-size:12px;line-height:1.6;color:var(--tf-muted)}
      dialog details.note,dialog details.note summary{font-size:12.5px;color:var(--tf-muted)}
      dialog details.note summary::marker{content:'▸ '}
      dialog details.note[open] summary::marker{content:'▾ '}
      dialog details.note summary{padding-inline-start:4px}
      dialog footer{background:var(--tf-bg-muted);border-top:1px solid var(--tf-border);padding:10px 20px;
        margin:0 -20px -12px;box-shadow:none}
      dialog #status{color:var(--tf-muted)}dialog #status strong{font-weight:700;color:var(--tf-text)}
      dialog footer button{height:32px;padding:0 13px;border-radius:8px;font-size:13px;font-weight:600;box-shadow:none}
      dialog footer .ghost{border:1px solid var(--tf-border);background:var(--tf-bg);color:var(--tf-text)}
      dialog footer .ghost:hover{border-color:var(--tf-border-strong)}
      dialog footer .primary{background:var(--tf-accent);border-color:var(--tf-accent);color:rgb(255,255,255)}
      dialog footer .primary:hover{filter:brightness(.94)}
      dialog footer button:focus-visible{box-shadow:var(--tf-focus-ring)}
      dialog .conditions,dialog .more-grid{gap:14px}dialog .rule-field+.rule-field{margin-top:10px}
      dialog .more-grid .rule-field{margin-top:0}
      dialog :is(.numeric-row,.display-row){margin-top:12px}
      dialog .switch input:checked{border-color:var(--tf-accent);background:var(--tf-accent)}
      @media(max-width:560px){dialog .actions{gap:6px}}
      dialog .numeric-row.content-ranges{grid-template-columns:1fr 1fr}
      dialog .content-ranges>div:last-child{grid-column:auto}
      dialog #data-status{font-size:12px;color:var(--tf-muted);margin-top:8px}
      dialog #data-status:empty{display:none}
      @media(max-width:560px){dialog .numeric-row.content-ranges{grid-template-columns:1fr}}

      /* Section 5.7: draft-only organization, independent of filter state. */
      dialog .body{scrollbar-gutter:auto;overflow-x:hidden}
      dialog .draft-summary{display:flex;align-items:center;gap:12px;margin-top:8px;font-size:12px;color:var(--tf-muted)}
      dialog #draft-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      dialog .draft-summary .switch{font-size:12px}
      dialog .filter-section{border-bottom:1px solid var(--tf-border)}
      dialog .section-toggle{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 4px;border:0;border-radius:6px;background:transparent;text-align:left}
      dialog .section-toggle:hover{background:var(--tf-bg-muted)}
      dialog .section-name{font-size:13.5px;font-weight:700;white-space:nowrap}
      dialog .section-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-size:12px;color:var(--tf-muted)}
      dialog .section-arrow{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;line-height:16px;font-size:18px;transform:rotate(0deg)}
      dialog .section-toggle[aria-expanded="true"] .section-arrow{transform:rotate(90deg)}
      dialog .section-count.active{background:var(--tf-accent-soft);color:var(--tf-accent);font-weight:700}
      dialog .section-body{padding-bottom:12px}
      dialog .field-heading label,dialog .field-label,dialog .numeric-row>label{font-size:12px;font-weight:600;color:var(--tf-muted)}
      dialog .condition-column h3{margin-top:4px}
      dialog .numeric-row{grid-template-columns:repeat(4,minmax(0,1fr))}
      dialog .numeric-row>div:last-child{grid-column:auto}
      dialog .range-toggle{display:block;height:32px;margin-top:4px;width:100%;border:1px dashed var(--tf-border);border-radius:8px;background:var(--tf-bg-muted);color:var(--tf-muted);font-size:12px;font-weight:400}
      dialog .range-toggle:hover{border-color:var(--tf-border-strong)}
      dialog .range input{flex:0 1 76px;width:76px;min-width:0}dialog .range-field{min-width:0}
      dialog .section-note{margin:0 0 8px;line-height:1.5}
      dialog .section-body>.more-grid~.more-grid{margin-top:12px}
      dialog .section-body>.more-grid+.section-note{margin:8px 0 0}
      dialog .empty-only .section-note{display:none}
      dialog .only-set .conditions:has(>.condition-column[hidden]),dialog .only-set .more-grid:has(>[hidden]){grid-template-columns:1fr}
      dialog .only-set .numeric-row{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
      dialog .empty-section{margin:4px 0 8px}
      dialog [data-rule="contentOut"] .chip{background:var(--tf-exclude-soft)}
      dialog details.note{margin-top:8px}
      @media(max-width:560px){dialog .numeric-row{grid-template-columns:1fr}dialog .range input{flex:1;width:76px}dialog .section-summary{max-width:40%}dialog .section-name{font-size:13px}dialog .display-row{flex-wrap:wrap}dialog .display-row select{max-width:100%}dialog .actions{flex-wrap:wrap}dialog .footer-row{gap:8px}}
    </style>
    <button id="toggle" part="indicator" type="button">
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M1 2h14L9.5 8.5V13l-3 1V8.5Z"/></svg>
      <span class="short" aria-hidden="true"></span><span class="full" aria-hidden="true"></span>
    </button>
    <dialog aria-labelledby="heading">
      <form>
        <header><div class="heading-row"><h2 id="heading">话题过滤</h2><label class="switch"><input name="enabled" type="checkbox" role="switch">启用过滤</label><button id="close" type="button" aria-label="关闭">✕</button></div>
          <p class="subtitle">包含命中任意一条即可，排除命中任意一条即过滤</p>
          <p class="hint">普通写法忽略大小写，也支持 /表达式/i；每行一条规则，留空表示不限。</p>
          <div class="draft-summary"><span id="draft-summary" title="未设置">未设置</span><label class="switch"><input id="only-set" type="checkbox" role="switch">仅显示已设置</label></div>
        </header>
        <div class="body"><fieldset id="conditions" aria-label="过滤条件">
          <section class="filter-section" data-section="topics"><button class="section-toggle" type="button" aria-expanded="true" aria-controls="section-topics"><span class="section-name">话题列表筛选</span><span class="count section-count">0</span><span class="section-summary">未设置</span><span class="section-arrow" aria-hidden="true">›</span></button><div class="section-body" id="section-topics"><p class="empty-section note" hidden>本分区暂无已设置的筛选</p>
          <div class="conditions">
            <section class="condition-column"><h3>包含条件</h3>${['titleIn', 'tagIn', 'authorIn'].map(chipMarkup).join('')}</section>
            <section class="condition-column exclude"><h3>排除条件</h3>${['titleOut', 'tagOut', 'authorOut'].map(chipMarkup).join('')}</section>
          </div>
          <div class="numeric-row">
            <label>权限等级（保留）<select name="level"><option value="0">全部</option><option value="3">Lv3</option><option value="2">Lv2 + Lv3</option><option value="1">Lv1 + Lv2 + Lv3</option></select></label>
            ${rangeMarkup('回复数范围', 'min', 'max')}
            ${rangeMarkup('首帖点赞数', 'opLikesMin', 'opLikesMax')}${rangeMarkup('累计点赞数', 'totalLikesMin', 'totalLikesMax')}</div>
          </div></section>
          <section class="filter-section" data-section="content"><button class="section-toggle" type="button" aria-expanded="true" aria-controls="section-content"><span class="section-name">内容页筛选</span><span class="count section-count">0</span><span class="section-summary">未设置</span><span class="section-arrow" aria-hidden="true">›</span></button><div class="section-body" id="section-content"><p class="empty-section note" hidden>本分区暂无已设置的筛选</p><p class="note section-note">同时应用于首帖和跟帖 · 按正文纯文本匹配并计数，图片不计字符；点赞数为该条帖子的赞。</p><div class="more-grid">${['contentIn', 'contentOut'].map(chipMarkup).join('')}</div>
            <div class="numeric-row content-ranges">${rangeMarkup('字符数', 'charsMin', 'charsMax')}${rangeMarkup('内容点赞数', 'postLikesMin', 'postLikesMax')}</div>
            <div class="more-grid">${['replyIn', 'replyOut'].map(chipMarkup).join('')}</div>
            <p class="note section-note">仅作用于第 2 楼起的回复；内容页规则与话题列表规则互相独立。</p>
          </div></section>
          <div class="display-row"><label for="display-mode">已过滤的话题 / 回复</label><select id="display-mode" name="displayMode"><option value="hide">完全隐藏</option><option value="mosaic">马赛克（点击展示）</option></select></div>
          <details class="note"><summary>过滤与展示说明</summary><p>不同过滤器同时满足。发帖人 / 回复者匹配用户名（非昵称，不加 @）；未知作者仅在启用包含条件时过滤。</p><p>内容、字符数和点赞数同时应用于首帖和跟帖。按正文纯文本匹配并计数（去除首尾空白，内部空白计入；图片不计字符）。点赞数为该条帖子的赞，不含其他表情反应。回复者规则仅作用于第 2 楼起的回复；内容页规则与话题列表规则互相独立。</p><p>仅过滤已加载的话题（包括置顶）。等级按分类识别；无法识别的受限分类或回复数，在相关筛选开启时不予保留。马赛克首次点击仅展示，再次点击链接才打开；刷新或保存设置后恢复遮罩。</p></details>
        </fieldset></div>
        <footer><p id="error" role="alert"></p><div class="footer-row"><p id="status" role="status"></p><div class="actions"><button id="reset" class="ghost" type="button">清空全部</button><button id="cancel" class="ghost" type="button">取消</button><button class="primary" type="submit">保存筛选</button></div></div><p id="data-status" role="status"></p></footer>
      </form>
    </dialog>`;
  const form = root.querySelector('form');
  const dialog = root.querySelector('dialog');
  const toggle = root.querySelector('#toggle');
  const error = root.querySelector('#error');
  const status = root.querySelector('#status');
  // UI-only adapter: storage and the filtering engine still receive newline strings.
  const splitRules = text => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const chipInputs = new Map();
  function createChipInput(name) {
    const field = root.querySelector(`[data-rule="${name}"]`);
    const box = field.querySelector('.chip-box');
    const input = field.querySelector('input');
    const chips = field.querySelector('.chips');
    const count = field.querySelector('.count');
    let values = [];
    function render() {
      chips.replaceChildren();
      values.forEach((value, index) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        const text = document.createElement('span');
        text.className = 'chip-text'; text.textContent = value; text.title = value;
        const remove = document.createElement('button');
        remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', `删除${fields[name]}规则：${value}`);
        remove.addEventListener('click', () => { values.splice(index, 1); render(); input.focus(); });
        chip.append(text, remove); chips.append(chip);
      });
      count.textContent = String(values.length);
      input.placeholder = values.length ? '' : '输入规则，Enter 添加';
      field.dispatchEvent(new Event('draftchange', { bubbles: true }));
    }
    function commit(text = input.value) {
      for (const value of splitRules(text)) if (!values.includes(value)) values.push(value);
      input.value = ''; render();
    }
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); commit(); }
      else if (event.key === 'Backspace' && !input.value && values.length) { event.preventDefault(); values.pop(); render(); }
    });
    input.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text/plain');
      if (text && /[\r\n]/.test(text)) {
        event.preventDefault();
        commit(input.value.slice(0, input.selectionStart) + text + input.value.slice(input.selectionEnd));
      }
    });
    box.addEventListener('click', event => { if (!event.target.closest('button')) input.focus(); });
    return {
      set(text) { values = [...new Set(splitRules(text))]; input.value = ''; render(); },
      get() { commit(); return values.join('\n'); },
      count() { return values.length + splitRules(input.value).filter(value => !values.includes(value)).length; }
    };
  }
  for (const name of Object.keys(fields)) chipInputs.set(name, createChipInput(name));
  const conditions = root.querySelector('#conditions');
  const onlySet = root.querySelector('#only-set');
  const sections = [...root.querySelectorAll('.filter-section')];
  const rangeFields = [...root.querySelectorAll('.range-field')];
  const hasRange = field => [field.dataset.min, field.dataset.max].some(key => form.elements[key].value !== '' || form.elements[key].validity.badInput);
  function expandSection(section, expanded) {
    section.querySelector('.section-toggle').setAttribute('aria-expanded', String(expanded));
    section.querySelector('.section-body').hidden = !expanded;
  }
  function expandRange(field, expanded) {
    field.querySelector('.range-toggle').hidden = expanded;
    field.querySelector('.range-toggle').setAttribute('aria-expanded', String(expanded));
    field.querySelector('.range').hidden = !expanded;
  }
  function refreshDraft() {
    conditions.classList.toggle('only-set', onlySet.checked);
    const all = [];
    for (const section of sections) {
      const parts = [];
      for (const field of section.querySelectorAll('[data-rule]')) {
        const count = chipInputs.get(field.dataset.rule).count();
        field.hidden = onlySet.checked && !count;
        if (count) parts.push(fields[field.dataset.rule] + ' ' + count);
      }
      for (const field of section.querySelectorAll('.range-field')) {
        const active = hasRange(field);
        field.hidden = onlySet.checked && !active;
        if (active) {
          const min = form.elements[field.dataset.min].value, max = form.elements[field.dataset.max].value;
          parts.push(field.dataset.label.replace('范围', '') + (min && max ? ' ' + min + '–' + max : min ? ' ≥ ' + min : ' ≤ ' + max));
        }
      }
      if (section.dataset.section === 'topics' && form.elements.level.value !== '0') parts.push('权限等级 ' + form.elements.level.selectedOptions[0].textContent);
      section.querySelector('.section-count').textContent = parts.length;
      section.querySelector('.section-count').classList.toggle('active', parts.length > 0);
      const summary = section.querySelector('.section-summary');
      summary.textContent = parts.join(' · ') || '未设置'; summary.title = summary.textContent;
      section.querySelector('.empty-section').hidden = !onlySet.checked || parts.length > 0;
      section.classList.toggle('empty-only', onlySet.checked && !parts.length);
      for (const column of section.querySelectorAll('.condition-column')) column.hidden = onlySet.checked && ![...column.querySelectorAll('[data-rule]')].some(field => !field.hidden);
      for (const grid of section.querySelectorAll('.conditions,.more-grid,.content-ranges')) grid.hidden = onlySet.checked && ![...grid.children].some(field => !field.hidden);
      all.push(...parts);
    }
    const summary = root.querySelector('#draft-summary');
    summary.textContent = all.length ? '已设置 ' + all.length + ' 项 · ' + all.join(' · ') : '未设置';
    summary.title = summary.textContent;
  }
  sections.forEach(section => section.querySelector('.section-toggle').addEventListener('click', () => expandSection(section, section.querySelector('.section-body').hidden)));
  rangeFields.forEach(field => {
    field.querySelector('.range-toggle').addEventListener('click', () => { expandRange(field, true); form.elements[field.dataset.min].focus(); });
    field.addEventListener('focusout', () => queueMicrotask(() => {
      if (!field.contains(root.activeElement) && !hasRange(field)) expandRange(field, false);
    }));
  });
  form.addEventListener('draftchange', refreshDraft);
  form.addEventListener('input', refreshDraft);
  form.addEventListener('change', refreshDraft);
  onlySet.addEventListener('change', refreshDraft);
  form.elements.enabled.addEventListener('change', () => { conditions.disabled = !form.elements.enabled.checked; });
  function fill(value) {
    for (const key of Object.keys(defaults)) {
      if (chipInputs.has(key)) chipInputs.get(key).set(value[key]);
      else if (key === 'enabled') form.elements[key].checked = value[key];
      else form.elements[key].value = value[key];
    }
    conditions.disabled = !value.enabled;
    rangeFields.forEach(field => expandRange(field, hasRange(field)));
    refreshDraft();
  }
  function open() { onlySet.checked = false; fill(config); sections.forEach(section => expandSection(section, section.dataset.section === 'topics' || Number(section.querySelector('.section-count').textContent) > 0)); error.textContent = startupError; if (!dialog.open) dialog.showModal(); root.querySelector('.body').scrollTop = 0; }
  toggle.addEventListener('click', open);
  root.querySelector('#close').addEventListener('click', () => dialog.close());
  root.querySelector('#cancel').addEventListener('click', () => dialog.close());
  root.querySelector('#reset').addEventListener('click', () => {
    fill({ ...defaults, enabled: form.elements.enabled.checked, displayMode: form.elements.displayMode.value });
    error.textContent = '';
  });
  if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('设置话题过滤器', open);
  const revealed = new Set();
  const summaryRow = '.replies-and-topics-section :is(.topics-section,.replies-section) li:has(> a[href*="/t/"])';
  const rowKey = row => row.matches(summaryRow)
    ? `summary:${location.pathname}:${row.closest('.replies-section') ? 'reply' : 'topic'}:${row.querySelector(':scope > a[href*="/t/"]').pathname}`
    : row.hasAttribute('data-post-number')
    ? `post:${row.querySelector('article[data-post-id]')?.getAttribute('data-post-id') || `${location.pathname}:${row.getAttribute('data-post-number')}`}`
    : `topic:${row.getAttribute('data-topic-id') || row.querySelector('a.raw-topic-link, a.title')?.getAttribute('href')}`;
  document.addEventListener('click', event => {
    const row = event.target instanceof Element ? event.target.closest('[data-ldtf-state="mosaic"]') : null;
    if (!row) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const focusWasInside = row.contains(document.activeElement);
    revealed.add(rowKey(row));
    apply();
    if (focusWasInside) row.querySelector('a.raw-topic-link, a.title')?.focus();
  }, true);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const next = {};
    for (const key of Object.keys(defaults)) next[key] = chipInputs.has(key) ? chipInputs.get(key).get() : key === 'enabled' ? form.elements[key].checked : form.elements[key].value.trim();
    try {
      const compiled = prepare(next);
      GM_setValue(KEY, next);
      config = next; rules = compiled; startupError = ''; error.textContent = ''; revealed.clear();
      apply(); dialog.close();
    } catch (e) { error.textContent = e.message; }
  });
  function apply() {
    let total = 0, hidden = 0;
    let replyTotal = 0, replyHidden = 0;
    let waiting = 0;
    const profile = location.pathname.match(/^\/u\/([^/]+)\/(?:summary\/?)?$/i);
    const summaryUser = profile && decodeURIComponent(profile[1]);
    // Discourse cloaks offscreen posts by replacing their class and removing article.
    // Include stale state nodes: they no longer match .topic-post and must be cleaned.
    for (const row of document.querySelectorAll('[data-ldtf-state]')) {
      if (!(summaryUser && row.matches(summaryRow)) && !row.matches('.topic-list-item') && !(row.matches('.topic-post') && row.querySelector('article[data-post-id] .cooked'))) {
        row.removeAttribute('data-ldtf-state');
        row.querySelectorAll(':scope > .ldtf-reveal').forEach(button => button.remove());
      }
    }
    const activeRange = (min, max) => config.enabled && (rules[min] !== null || rules[max] !== null);
    const rows = '.topic-list-item, .topic-post' + (summaryUser ? ', ' + summaryRow : '');
    for (const row of document.querySelectorAll(rows)) {
      const summaryItem = summaryUser && row.matches(summaryRow);
      const isReply = row.matches('.topic-post');
      if (isReply && !row.querySelector('article[data-post-id] .cooked')) continue;
      const topic = summaryItem ? { title: row.querySelector(':scope > a[href*="/t/"]').textContent.trim() }
        : isReply ? readPost(row, likeCache) : readTopic(row);
      if (topic && !isReply) Object.assign(topic, likeCache.topics.get(row.getAttribute('data-topic-id')) || {});
      if (topic && !summaryItem && (isReply
        ? activeRange('postLikesMin', 'postLikesMax') && topic.likes == null
        : (activeRange('opLikesMin', 'opLikesMax') && topic.opLikes == null) || (activeRange('totalLikesMin', 'totalLikesMax') && topic.totalLikes == null))) waiting++;
      let filtered = !summaryItem && !!topic && !(isReply ? matchesPost(topic, config, rules) : matches(topic, config, rules));
      if (summaryItem && config.enabled) {
        // Summary links expose a title and likes, but no body, tags, level or reply count.
        const reply = !!row.closest('.replies-section');
        const count = row.querySelector('.like-count')?.textContent.trim().replace(/[,，]/g, '') || '';
        const likes = /^\d+$/.test(count) ? Number(count) : null;
        filtered = !matchesUser(topic.title, rules.titleIn, rules.titleOut) ||
          !(reply ? matchesUser(summaryUser, rules.replyIn, rules.replyOut) : matchesUser(summaryUser, rules.authorIn, rules.authorOut)) ||
          (likes !== null && !(reply ? inRange(likes, rules.postLikesMin, rules.postLikesMax)
            : inRange(likes, rules.totalLikesMin, rules.totalLikesMax)));
      }
      const hide = filtered && config.displayMode !== 'mosaic';
      const mosaic = filtered && config.displayMode === 'mosaic' && !revealed.has(rowKey(row));
      if (topic) {
        if (isReply) { replyTotal++; if (filtered) replyHidden++; }
        else { total++; if (filtered) hidden++; }
      }
      // Discourse rewrites className during rendering; keep our state independent.
      const state = hide ? 'hidden' : mosaic ? 'mosaic' : null;
      if (row.getAttribute('data-ldtf-state') !== state) {
        if (state) row.setAttribute('data-ldtf-state', state);
        else row.removeAttribute('data-ldtf-state');
      }
      const button = row.querySelector('.ldtf-reveal');
      if (mosaic && !button) {
        const reveal = document.createElement('button');
        reveal.type = 'button';
        reveal.className = 'ldtf-reveal';
        reveal.innerHTML = '<span class="ldtf-reveal-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg><span class="ldtf-reveal-muted">已过滤 ·</span><span class="ldtf-reveal-action">点击展示</span></span>';
        (isReply || summaryItem ? row : row.querySelector('td.main-link') || row.querySelector('td'))?.append(reveal);
      } else if (!mosaic && button) button.remove();
    }
    const contentPage = !!document.querySelector('.topic-post, .post-stream--cloaked[data-post-number]');
    const passed = contentPage ? replyTotal - replyHidden : total - hidden;
    const countTotal = contentPage ? replyTotal : total;
    const suffix = summaryUser ? ' 条摘要记录符合条件' : contentPage ? ' 条当前已渲染帖子符合条件' : ' 个已加载话题符合条件';
    const summary = `${passed} / ${countTotal}${suffix}`;
    if (status.textContent !== summary) {
      const count = document.createElement('strong');
      count.textContent = `${passed} / ${countTotal}`;
      status.replaceChildren(count, suffix);
    }
    status.title = `${config.enabled ? '过滤中' : '已暂停'} · 话题 ${hidden}/${total} · 帖子 ${replyHidden}/${replyTotal}（已过滤/已加载）`;
    const label = `${summaryUser ? '摘要过滤' : contentPage ? '内容过滤' : '话题过滤'}${config.enabled ? ` · 命中 ${contentPage ? replyHidden : hidden} / ${contentPage ? '已渲染' : '已加载'} ${countTotal}` : ' · 暂停'}`;
    if (toggle.title !== label) {
      toggle.title = label;
      toggle.setAttribute('aria-label', label);
      toggle.querySelector('.short').textContent = config.enabled ? `${contentPage ? replyHidden : hidden}/${countTotal}` : '暂停';
      toggle.querySelector('.full').textContent = label;
    }
    const dataStatus = root.querySelector('#data-status');
    const dataMessage = waiting ? `${waiting} 条记录缺少点赞数据，暂不按缺失项过滤；切换列表或刷新页面可重新获取。` : '';
    if (dataStatus.textContent !== dataMessage) dataStatus.textContent = dataMessage;
  }
  let pending = false;
  function scheduleApply() {
    if (!pending) { pending = true; queueMicrotask(() => { pending = false; apply(); }); }
  }
  dataChanged = scheduleApply;
  const observer = new MutationObserver(records => {
    if (!host.isConnected && document.body && !document.getElementById('ldtf-host')) {
      document.body.append(host);
    }
    // Our state attribute is not observed. Ignore our own overlay insertions/removals.
    if (records.every(record => record.type === 'childList' &&
      [...record.addedNodes, ...record.removedNodes].every(node =>
        node.nodeType === 1 && node.classList.contains('ldtf-reveal')))) return;
    scheduleApply();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'aria-label', 'data-tag-name', 'href', 'data-user-card', 'data-topic-id', 'data-post-number', 'data-post-id', 'title'] });
  apply();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();
