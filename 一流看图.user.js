// ==UserScript==
// @name         一流看图
// @name:zh-CN   一流看图
// @name:en      One Hands Picviewer
// @namespace    vivi.userscripts.onehands
// @version      0.12.1
// @description  鼠标悬停图片一键识别尺寸，以该尺寸为基准筛选本页（可自动翻页）图片并瀑布流查看，屏蔽头像、图标等杂图。全程仅用鼠标：滚轮可调所有滑块与横向滚动条。兼容 Picviewer CE+ 站点规则。支持链接筛选、收藏备注、对比拼接、四向缩略图栏、幻灯片、放大镜、全屏、失败重试、以图搜图及原图/效果下载。
// @description:en One Hands Picviewer — hover any image to read its real size, then filter the page by that size and browse in a waterfall grid. Mouse-only: the wheel drives every slider and scrollbar. Supports link filters, favorites, compare & stitch, four-side thumbnail strip, slideshow, magnifier, fullscreen, retry, reverse image search, and original/effect download.
// @author       vivi
// @match        *://*/*
// @exclude      *://www.google.*/_/chrome/newtab*
// @exclude      *://*.mega.*/*
// @exclude      *://onedrive.live.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      *
// @require      https://update.greasyfork.org/scripts/438080/1945644/pvcep_rules.js
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    if (window.top !== window.self) {
        try {
            if (window.self.innerWidth < 250 || window.self.innerHeight < 250) return;
        } catch (e) {
            return;
        }
    }

    // ============================================================
    // 工具
    // ============================================================
    const ID = 'wfv';
    const IMAGE_REG = /\.(?:jpe?g|png|gif|webp|bmp|avif|jfif|svg)(?:[?#].*)?$/i;
    const absUrl = (u, base) => {
        try {
            return new URL(u, base || document.baseURI).href;
        } catch (e) {
            return u;
        }
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function toRE(obj, flag) {
        if (!obj) return obj;
        if (obj instanceof RegExp) return obj;
        if (flag) return new RegExp(obj, flag);
        if (Array.isArray(obj)) return new RegExp(obj[0], obj[1] || '');
        if (typeof obj === 'string') {
            let s = obj;
            if (s.indexOf('*') !== -1 && s.indexOf('.*') === -1) {
                s = '^' + s.replace(/[()\[\]{}|+.,^$?\\]/g, '\\$&').replace(/\*+/g, (m) => (m === '*' ? '.*' : '[^/]*')) + '$';
            }
            try {
                return new RegExp(s);
            } catch (e) {
                return /.^/;
            }
        }
        return /.^/;
    }

    function safeJSON(s, def) {
        try {
            return JSON.parse(s);
        } catch (e) {
            return def;
        }
    }

    let toastTimer = 0;
    let toastEl = null;
    function toast(msg, ms) {
        if (!toastEl) {
            toastEl = el('div', 'wfv-toast');
            document.documentElement.appendChild(toastEl);
        }
        toastEl.textContent = msg;
        toastEl.classList.add('wfv-show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('wfv-show'), ms || 2000);
    }

    // ============================================================
    // 设置
    // ============================================================
    const DEFAULTS = {
        tolerance: 4,        // 倍数：宽、高、面积五项范围同时取基准图的 1/N ～ N 倍
        f: null,             // 五项筛选范围（相对基准的比例，null 表示未初始化）
        cols: 4,             // 瀑布流列数（1 整屏一列 ～ 12）
        stripH: 60,          // 大图查看的缩略图横栏高度（每格 10px）
        orientation: 'all',  // all | landscape | portrait
        sort: 'order',       // order | size
        minBtnSize: 80,      // 显示悬浮按钮的最小显示尺寸
        maxPages: 5,         // 自动翻页最多抓几页
        autoPager: true,
        siteRules: true,
        customRules: [],     // 自定义站点规则（JSON 数组，优先于内置规则）
        ruleOff: {},         // 按站点停用的规则名：{ host: ['规则名', ...] }
        bgImages: true,
        blankClose: true,
        pageHWheel: true,
        showSize: true,
        fileNaming: 'name',   // name | desc | descName | nameDesc
        titlePrefix: false,   // 文件名前加网页标题
        dlGap: 220,           // 批量下载每张之间的间隔（毫秒）
        webpTo: '',           // '' | 'jpg' | 'png'：下载时把 WebP 转成别的格式
        urlFilter: '',        // 链接关键字或 /正则/，与五项尺寸条件同时生效
        preRead: 2,           // 大图前后各预读几张
        slideGap: 3,          // 幻灯片间隔（秒）
        slideOrder: 'forward',// forward | reverse | random
        slideWait: true,      // 图片加载完成后再倒计时
        stripPos: 'bottom',   // bottom | top | left | right
        magRadius: 110,       // 放大镜半径
        magScale: 3,          // 放大镜默认倍率
    };

    const gGet = (k, d) => (typeof GM_getValue === 'function' ? GM_getValue(k, d) : localStorage.getItem(k));
    const gSet = (k, v) => (typeof GM_setValue === 'function' ? GM_setValue(k, v) : localStorage.setItem(k, v));
    const HOST_KEY = 'wfv:' + location.hostname;
    const cfg = Object.assign({}, DEFAULTS, safeJSON(gGet(HOST_KEY, '{}'), {}) || {});
    // 老设置迁移：旧的百分比列宽作废，栏高按 10px 网格对齐
    if (!Array.isArray(cfg.customRules)) cfg.customRules = [];
    if (['name', 'desc', 'descName', 'nameDesc'].indexOf(cfg.fileNaming) === -1) cfg.fileNaming = 'name';
    if (['', 'jpg', 'png'].indexOf(cfg.webpTo) === -1) cfg.webpTo = '';
    cfg.dlGap = clamp(Math.round(cfg.dlGap == null ? DEFAULTS.dlGap : cfg.dlGap / 50) * 50, 0, 2000);
    if (!cfg.ruleOff || typeof cfg.ruleOff !== 'object' || Array.isArray(cfg.ruleOff)) cfg.ruleOff = {};
    cfg.cols = clamp(Math.round(cfg.cols || DEFAULTS.cols), 1, 12);
    cfg.stripH = clamp(Math.round((cfg.stripH || DEFAULTS.stripH) / 10) * 10, 40, 240);
    cfg.preRead = clamp(Math.round(Number(cfg.preRead) || 0), 0, 4);
    cfg.slideGap = clamp(Math.round(Number(cfg.slideGap) || DEFAULTS.slideGap), 1, 30);
    if (['forward', 'reverse', 'random'].indexOf(cfg.slideOrder) === -1) cfg.slideOrder = 'forward';
    if (['bottom', 'top', 'left', 'right'].indexOf(cfg.stripPos) === -1) cfg.stripPos = 'bottom';
    cfg.magRadius = clamp(Math.round((Number(cfg.magRadius) || DEFAULTS.magRadius) / 10) * 10, 60, 200);
    cfg.magScale = clamp(Math.round((Number(cfg.magScale) || DEFAULTS.magScale) * 4) / 4, 1.5, 8);
    cfg.urlFilter = typeof cfg.urlFilter === 'string' ? cfg.urlFilter : '';

    function saveCfg() {
        gSet(HOST_KEY, JSON.stringify(cfg));
    }

    // ============================================================
    // Picviewer CE+ 站点规则
    // ============================================================
    let rules = [];
    let rulesCountEl = null; // 顶栏“规则 N”按钮，稍后创建
    let lazyAttrs = ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc', 'data-url', 'data-big', 'data-full', 'data-lazy', 'dataecho'];

    // 自定义规则：允许 JSON 里写 "/正则/i" 这种字符串
    function customRuleList() {
        if (!Array.isArray(cfg.customRules)) return [];
        return cfg.customRules.map((r, i) => {
            if (!r || typeof r !== 'object') return null;
            const o = Object.assign({}, r);
            o.name = o.name || '自定义 ' + (i + 1);
            return o;
        }).filter(Boolean);
    }
    function ruleOffList() {
        const o = cfg.ruleOff && cfg.ruleOff[location.host];
        return Array.isArray(o) ? o : [];
    }
    // 本站所有可能命中的规则（含被停用的），自定义排前面
    function siteRuleList() {
        let list = [];
        if (cfg.siteRules && typeof siteInfo !== 'undefined' && Array.isArray(siteInfo)) list = list.concat(siteInfo);
        list = customRuleList().concat(list);
        const url = location.href;
        return list.filter((r) => r && r.enabled !== false && (!r.url || toRE(r.url).test(url)));
    }
    function initRules() {
        const off = ruleOffList();
        rules = siteRuleList().filter((r) => off.indexOf(r.name) === -1);
        rules.forEach((r) => {
            if (r.lazyAttr && lazyAttrs.indexOf(r.lazyAttr) === -1) lazyAttrs.unshift(r.lazyAttr);
        });
        if (rulesCountEl) rulesCountEl.textContent = String(rules.length);
    }

    function replaceByRule(src, rule) {
        if (!rule.r || /^data:/i.test(src)) return src;
        const rep = (s, r, t) => {
            if (!r) return s;
            if (r instanceof RegExp) return s.replace(r, t || '');
            if (Array.isArray(r)) return s.replace(new RegExp(r[0], r[1] || ''), t || '');
            if (typeof r === 'string') {
                const m = r.match(/^\/(.*)\/([a-z]*)$/i);
                if (m) { try { return s.replace(new RegExp(m[1], m[2]), t || ''); } catch (e) { return s; } }
                return s.split(r).join(t || '');
            }
            return s;
        };
        let out;
        if (Array.isArray(rule.r)) {
            out = src;
            for (let j = 0; j < rule.r.length; j++) {
                const r = rule.r[j];
                if (!r) continue;
                const t = Array.isArray(rule.s) ? rule.s[j] : rule.s;
                out = rep(src, r, t);
                if (out && out !== src) break;
            }
        } else {
            out = rep(src, rule.r, rule.s);
        }
        return out && out.length ? out : src;
    }

    function findParentA(node) {
        let n = node;
        while (n && n !== document.body && n.nodeName !== 'HTML') {
            if (n.nodeName === 'A') return n;
            n = n.parentElement || n.host;
        }
        return null;
    }

    function parentChain(node) {
        const arr = [];
        let n = node;
        while ((n = n.parentElement || n.host)) {
            if (n.nodeName === 'BODY') break;
            arr.push(n);
        }
        return arr;
    }

    function lazySrc(node) {
        for (const a of lazyAttrs) {
            const v = node.getAttribute && node.getAttribute(a);
            if (v && v.length > 3) return v;
        }
        return '';
    }

    function matchXhrUrl(xu, a, p, node) {
        if (!xu) return null;
        if (xu instanceof RegExp) return a && xu.test(a.href) ? a.href : null;
        if (typeof xu === 'string') {
            const m = xu.match(/^\/(.*)\/(\w*)$/);
            if (m) return a && new RegExp(m[1], m[2]).test(a.href) ? a.href : null;
            try {
                return a && a.matches(xu) ? a.href : null;
            } catch (e) {
                return null;
            }
        }
        if (Array.isArray(xu)) {
            const re = toRE(xu[0], 'i');
            return a && re.test(a.href) ? a.href.replace(re, xu[1]) : null;
        }
        if (typeof xu === 'function') {
            try {
                const r = xu.call(node, a, p);
                return r || null;
            } catch (e) {
                return null;
            }
        }
        return null;
    }

    // 解析一个节点 → { urls:[], xhr, pageUrl } 或 null
    function resolveNode(node) {
        const isImg = node.nodeName === 'IMG';
        const isA = node.nodeName === 'A';
        const a = isImg ? findParentA(node) : isA ? node : null;
        let imgSrc = '';
        if (isImg) imgSrc = node.currentSrc || node.src || node.getAttribute('src') || lazySrc(node) || '';
        else if (isA) imgSrc = node.href;
        else imgSrc = node.__wfvBg || '';

        if (imgSrc && /^data:image\/(?:png|gif|jpeg);base64,/i.test(imgSrc) && imgSrc.length < 200) return null;

        let p = null;
        for (const rule of rules) {
            let cur = imgSrc;
            if (isImg && rule.lazyAttr) {
                const v = node.getAttribute(rule.lazyAttr);
                if (v) cur = v;
            }
            if (rule.src && !toRE(rule.src).test(cur)) continue;
            if (rule.exclude && toRE(rule.exclude).test(cur)) continue;

            if (rule.xhr && rule.xhr.url) {
                p = p || parentChain(node);
                const u = matchXhrUrl(rule.xhr.url, a, p, node);
                if (u) return { urls: [u], xhr: rule.xhr, pageUrl: u, rule };
            } else if (rule.xhr && a && a.href && !/^javascript:/i.test(a.href)) {
                return { urls: [a.href], xhr: rule.xhr, pageUrl: a.href, rule };
            }

            const isData = /^data:/i.test(cur);
            let out = null;
            if (rule.getImage) {
                p = p || parentChain(node);
                try {
                    out = rule.getImage.call(node, a, p, rule);
                } catch (e) {
                    out = null;
                }
                if (out && out.all) return { urls: out.all.slice(), rule };
            }
            if (!isData && rule.r && cur) {
                out = replaceByRule(out || cur, rule);
            }
            if (Array.isArray(out)) return { urls: out.slice(), rule };
            if (typeof out === 'string' && out.length && out !== cur) return { urls: [out], rule };
        }

        // 通用规则
        if (isA && IMAGE_REG.test(a.href)) return { urls: [cleanLink(a.href)] };
        if (isImg) {
            if (a && a.href && IMAGE_REG.test(a.href) && a.href !== imgSrc) return { urls: [cleanLink(a.href)] };
            const lz = lazySrc(node);
            if (lz && lz !== imgSrc && !/^data:image\/gif;base64,R0lGODlhAQABAIAAAAAAAP/i.test(lz)) return { urls: [absUrl(lz)] };
            if (imgSrc) return { urls: [absUrl(imgSrc)] };
        } else if (imgSrc) {
            return { urls: [absUrl(imgSrc)] };
        }
        return null;
    }

    function cleanLink(href) {
        let s = href;
        if (/[&?]url=/.test(s)) {
            s = s.replace(/.*[&?]url=(.*?)(&.*|$)/, '$1');
            try { s = decodeURIComponent(s); } catch (e) {}
        } else if (/[&?]https?:/.test(s)) {
            s = s.replace(/.*[&?](https?:)/, '$1');
            try { s = decodeURIComponent(s); } catch (e) {}
        }
        return s;
    }

    // ============================================================
    // 尺寸测量
    // ============================================================
    const sizeCache = new Map();
    const measureQueue = [];
    let measuring = 0;
    const MEASURE_LIMIT = 6;

    function measureRaw(url, noRef) {
        return new Promise((resolve) => {
            const img = new Image();
            if (noRef) img.referrerPolicy = 'no-referrer';
            let done = false;
            const finish = (v) => {
                if (done) return;
                done = true;
                resolve(v);
            };
            const timer = setTimeout(() => finish(null), 20000);
            img.onload = () => {
                clearTimeout(timer);
                finish(img.naturalWidth > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null);
            };
            img.onerror = () => {
                clearTimeout(timer);
                finish(null);
            };
            img.src = url;
        });
    }

    async function measureUrl(url) {
        if (sizeCache.has(url)) return sizeCache.get(url);
        let r = null;
        try {
            r = await measureRaw(url, false);
            if (!r) r = await measureRaw(url, true);
        } catch (e) {
            r = null;
        }
        sizeCache.set(url, r);
        return r;
    }

    function knownSize(item) {
        const n = item.node;
        if (n && n.nodeName === 'IMG' && n.complete && n.naturalWidth > 0) {
            const cur = n.currentSrc || n.src;
            if (cur === item.url || (n.getAttribute('src') || '') === item.url) return { w: n.naturalWidth, h: n.naturalHeight };
        }
        return null;
    }

    function scheduleMeasure(item) {
        if (item.state !== 'pending') return;
        const k = knownSize(item);
        if (k) {
            item.w = k.w;
            item.h = k.h;
            item.state = 'ok';
            onMeasured(item);
            return;
        }
        measureQueue.push(item);
        pumpMeasure();
    }

    function pumpMeasure() {
        while (measuring < MEASURE_LIMIT && measureQueue.length) {
            const item = measureQueue.shift();
            if (item.state !== 'pending') continue;
            measuring++;
            measureUrl(item.url).then((r) => {
                measuring--;
                if (item.state !== 'pending') return pumpMeasure();
                if (!r && item.alts && item.alts.length) {
                    // 主地址加载失败：换备用地址重试
                    const alt = item.alts.shift();
                    hashCache.delete(item.url);
                    item.url = alt;
                    measureQueue.unshift(item);
                    return pumpMeasure();
                }
                if (r) {
                    item.w = r.w;
                    item.h = r.h;
                    item.state = 'ok';
                } else {
                    item.state = 'fail';
                }
                onMeasured(item);
                pumpMeasure();
            });
        }
    }

    // ============================================================
    // 网络请求
    // ============================================================
    function gmRequest(opt) {
        return new Promise((resolve) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                const fo = { method: opt.method || 'GET' };
                if (opt.headers) fo.headers = opt.headers;
                if (opt.data) fo.body = opt.data;
                fetch(opt.url, fo)
                    .then((r) => (opt.responseType === 'blob' ? r.blob() : r.text()))
                    .then((v) => resolve({ ok: true, data: v }))
                    .catch(() => resolve({ ok: false }));
                return;
            }
            try {
                const o = {
                    method: opt.method || 'GET',
                    url: opt.url,
                    responseType: opt.responseType,
                    timeout: 30000,
                    onload: (res) => {
                        if (res.status > 399) return resolve({ ok: false, status: res.status });
                        resolve({ ok: true, data: opt.responseType === 'blob' ? res.response : res.responseText, finalUrl: res.finalUrl });
                    },
                    onerror: () => resolve({ ok: false }),
                    ontimeout: () => resolve({ ok: false }),
                };
                if (opt.headers) o.headers = opt.headers;
                if (opt.data) o.data = opt.data;
                GM_xmlhttpRequest(o);
            } catch (e) {
                resolve({ ok: false });
            }
        });
    }

    function getCookie(name) {
        const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
        return m ? m[1] : '';
    }

    async function fetchText(url, xhr) {
        let headers = null;
        let post = null;
        let u = url;
        const pm = u.match(/#p\{(.*)\}$/);
        if (pm) {
            post = pm[1];
            u = u.replace(/#p\{.*$/, '');
        }
        if (xhr && typeof xhr.headers === 'function') {
            try {
                headers = xhr.headers(u + (post ? `#p{${post}}` : ''), xhr, getCookie) || null;
            } catch (e) {
                headers = null;
            }
        }
        if (post) {
            headers = Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', Referer: u }, headers || {});
        }
        const r = await gmRequest({ url: u, headers, data: post });
        return r.ok ? String(r.data) : null;
    }

    function fetchBlob(url) {
        return gmRequest({ url, responseType: 'blob' }).then((r) => {
            if (r.ok && r.data && r.data.size) return r.data;
            return gmRequest({ url, responseType: 'blob', headers: { Referer: location.href } }).then((r2) => (r2.ok && r2.data && r2.data.size ? r2.data : null));
        });
    }

    // ============================================================
    // 状态
    // ============================================================
    const S = {
        open: false,
        base: null,          // { w, h, url }
        baseItem: null,
        baseFollow: null,    // 内页规则下，等待测量的基准图
        items: [],
        map: new Map(),
        visible: [],
        tiles: new Map(),
        blocked: 0,
        failed: 0,
        pending: 0,
        nextUrl: null,
        visited: new Set(),
        pages: 0,
        loadingPage: false,
        xhrCache: new Map(),
        xhrPending: 0,
        xhrActive: 0,
        xhrDone: 0,
        noMore: false,
        norm: new Map(),
        sizeMap: new Map(),
        dups: 0,
        hashFetch: 0,
        hashChain: Promise.resolve(),
        stripTimer: 0,
    };

    // 去重用的地址归一化：忽略参数、锚点和常见的尺寸后缀
    function normKey(url) {
        let u = String(url).split('#')[0];
        if (/^data:/.test(u)) return u;
        const qi = u.indexOf('?');
        const path = qi > -1 ? u.slice(0, qi) : u;
        // 动态图片接口靠参数区分，路径没有图片扩展名时保留参数
        if (qi > -1 && /\.(?:jpe?g|png|gif|webp|bmp|avif|jfif|svg)$/i.test(path)) u = path;
        return u
            .replace(/![\w-]+$/i, '')
            .replace(/~.*$/, '')
            .replace(/[-_@]\d{2,5}[x×]\d{2,5}(?=\.\w+$)/i, '')
            .replace(/_master\d+/i, '')
            .replace(/_(?:thumb|small|middle|large|big|orig|original)\./i, '.')
            .toLowerCase();
    }

    // 内容指纹：16×16 灰度平均哈希，用于找出地址不同但内容相同的图片
    const hashCache = new Map();
    function getHash(item) {
        if (hashCache.has(item.url)) return Promise.resolve(hashCache.get(item.url));
        if (S.hashFetch >= 80 || typeof createImageBitmap !== 'function') return Promise.resolve(null);
        S.hashFetch++;
        return fetchBlob(item.url)
            .then((blob) => (blob ? toBitmap(blob) : null))
            .then((bmp) => {
                if (!bmp) return null;
                const c = document.createElement('canvas');
                c.width = 16;
                c.height = 16;
                const ctx = c.getContext('2d');
                ctx.drawImage(bmp, 0, 0, 16, 16);
                if (bmp.close) bmp.close();
                const d = ctx.getImageData(0, 0, 16, 16).data;
                const g = [];
                let sum = 0;
                let sr = 0, sg = 0, sb = 0;
                for (let i = 0; i < 256; i++) {
                    sr += d[i * 4];
                    sg += d[i * 4 + 1];
                    sb += d[i * 4 + 2];
                    const v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
                    g.push(v);
                    sum += v;
                }
                const avg = sum / 256;
                // 前 3 位是平均颜色（红绿蓝各分 16 档），用于区分纯色块这类没有纹理的图片
                let out = [sr, sg, sb].map((x) => Math.round(x / 256 / 17).toString(16)).join('');
                for (let i = 0; i < 256; i += 4) {
                    let n = 0;
                    for (let j = 0; j < 4; j++) if (g[i + j] > avg) n |= 1 << j;
                    out += n.toString(16);
                }
                return out;
            })
            .catch(() => null)
            .then((h) => {
                hashCache.set(item.url, h);
                return h;
            });
    }

    // 把图片二进制转成可绘制对象：优先 createImageBitmap，不支持（如 SVG）时退回用 Image 加载
    function toBitmap(blob) {
        return createImageBitmap(blob).catch(
            () =>
                new Promise((resolve) => {
                    const url = URL.createObjectURL(blob);
                    const img = new Image();
                    img.onload = () => resolve(img);
                    img.onerror = () => resolve(null);
                    img.src = url;
                })
        );
    }

    function hamming(a, b) {
        let d = 0;
        // 平均颜色相差超过一档，直接视为不同
        for (let i = 0; i < 3; i++) if (Math.abs(parseInt(a[i], 16) - parseInt(b[i], 16)) > 1) return 999;
        for (let i = 3; i < a.length; i++) {
            const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
            d += (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
        }
        return d;
    }

    function hashDedupe(item) {
        const key = item.w + 'x' + item.h;
        const others = S.sizeMap.get(key) || [];
        if (!others.length) {
            S.sizeMap.set(key, [item]);
            return;
        }
        S.hashChain = S.hashChain.then(async () => {
            if (item.state !== 'ok' || !S.open) return;
            const h = await getHash(item);
            if (!h) return;
            for (const o of others.slice()) {
                if (o.state !== 'ok') continue;
                const oh = await getHash(o);
                if (oh && hamming(h, oh) <= 12) {
                    item.state = 'dup';
                    S.dups++;
                    const vi = S.visible.indexOf(item);
                    if (vi !== -1) {
                        S.visible.splice(vi, 1);
                        removeTile(item);
                        requestLayout();
                        if (LB.item === item) closeLightbox();
                    }
                    updateStats();
                    rebuildStrip();
                    return;
                }
            }
            others.push(item);
        }).catch(() => {});
    }

    // ============================================================
    // 样式
    // ============================================================
    const css = `
#wfv-hover-btn{position:fixed;z-index:2147483647;display:none;align-items:center;gap:6px;padding:5px 10px;border-radius:6px;background:rgba(18,18,20,.9);color:#fff;border:1px solid rgba(255,255,255,.22);font:12px/1.2 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer;user-select:none;box-shadow:0 4px 14px rgba(0,0,0,.45);white-space:nowrap}
#wfv-hover-btn:hover{background:rgba(60,120,220,.95);border-color:transparent}
#wfv-hover-btn.wfv-show{display:flex}
#wfv-hover-btn svg{width:14px;height:14px;fill:#fff}
#wfv-hover-btn b{font-weight:600;color:#9fd0ff}
#wfv-root{all:initial;position:fixed;inset:0;z-index:2147483646;display:none;flex-direction:column;background:#0f1012;color:#e8e8e8;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
#wfv-root.wfv-show{display:flex}
.wfv-exitspace{flex:1 1 6px;min-width:6px;max-width:none}
.wfv-topbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 12px;background:#17181b;border-bottom:1px solid #2a2c31;min-height:44px}
.wfv-filter{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}
.wfv-filter::-webkit-scrollbar{display:none}
.wfv-title{font-weight:600;color:#fff;margin-right:2px}
.wfv-base{color:#bbb}.wfv-base b{color:#ffd479;font-weight:600}
.wfv-stats{color:#8a8f98;font-variant-numeric:tabular-nums}
.wfv-ctl{display:flex;align-items:center;gap:6px;color:#bbb;white-space:nowrap}
.wfv-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 12px;background:#141518;border-bottom:1px solid #2a2c31;font-size:12px;color:#bbb;min-height:32px}
.wfv-bound{display:flex;align-items:center;gap:4px;white-space:nowrap;cursor:ns-resize}
.wfv-bound input{width:62px;height:20px;box-sizing:border-box;background:#23252a;border:1px solid #363a41;border-radius:4px;color:#fff;text-align:center;font-size:12px;padding:0 4px;outline:none;cursor:ew-resize;touch-action:none}
.wfv-bound input.wfv-area{width:78px}
.wfv-bound input.wfv-scrub{border-color:#5aa2ff;background:#1d2a40}
.wfv-bound input:focus{border-color:#5aa2ff;cursor:text}
.wfv-bound input::placeholder{color:#6a6f78}
.wfv-unit,.wfv-sep{color:#7a7f88}
.wfv-tol{padding:3px 8px;border:1px solid #3a3f47;border-radius:6px;color:#cfd3da;cursor:ns-resize;white-space:nowrap;user-select:none}
.wfv-tol:hover{border-color:#5a6270;color:#fff}
.wfv-filter .wfv-hint{margin-left:auto;flex:none;max-width:46%}
.wfv-ctl b{color:#fff;min-width:56px;text-align:center;font-variant-numeric:tabular-nums}
.wfv-slider{position:relative;width:96px;height:16px;border-radius:8px;background:#2c2f35;cursor:pointer;flex:none;touch-action:none}
.wfv-slider-fill{position:absolute;left:0;top:0;bottom:0;border-radius:8px;background:linear-gradient(90deg,#3a7bd5,#5aa2ff);pointer-events:none}
.wfv-slider-knob{position:absolute;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.5);pointer-events:none}
.wfv-slider:hover{box-shadow:0 0 0 2px rgba(90,162,255,.35)}
.wfv-seg{display:flex;border:1px solid #3a3d44;border-radius:6px;overflow:hidden}
.wfv-seg span{padding:3px 9px;cursor:pointer;color:#bbb;user-select:none}
.wfv-seg span:hover{background:#26282d}
.wfv-seg span.wfv-on{background:#3a7bd5;color:#fff}
.wfv-btn{padding:4px 10px;border-radius:6px;border:1px solid #3a3d44;background:#222428;color:#ddd;cursor:pointer;font:inherit;white-space:nowrap;user-select:none}
.wfv-btn:hover{background:#2e3137;color:#fff}
.wfv-btn.wfv-on{background:#2f6b3a;border-color:#3f8a4d;color:#fff}
.wfv-btn.wfv-primary{background:#3a7bd5;border-color:#3a7bd5;color:#fff}
.wfv-btn.wfv-primary:hover{background:#4a8be5}
.wfv-btn.wfv-close{font-size:16px;line-height:1;padding:4px 9px}
.wfv-spacer{flex:1}
.wfv-hint{color:#6f747c;font-size:12px;text-align:right;padding-right:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wfv-exitblock{position:absolute;z-index:6;opacity:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border:1px dashed #35383f;border-radius:10px;background:rgba(255,255,255,.025);color:#8f959f;font-size:12px;letter-spacing:.5px;cursor:pointer;user-select:none;white-space:nowrap;box-sizing:border-box;transition:background .15s,border-color .15s,color .15s,opacity .18s}
.wfv-exitblock:hover{border-color:#8b3232;background:rgba(96,32,32,.55);color:#fff;opacity:1}
.wfv-exit-main{font-size:13px;color:#d2d7de;letter-spacing:1px}
.wfv-exit-sub{font-size:11px;color:#767c86;letter-spacing:1px}
.wfv-exitblock:hover .wfv-exit-main{color:#fff}
.wfv-exitblock[hidden]{display:none}
.wfv-selgroup{display:flex;align-items:center;gap:6px;padding:3px 6px;border:1px solid #2a2c31;border-radius:8px;background:#141519}
.wfv-btn:disabled{opacity:.42;cursor:default}
.wfv-range{display:none;background:#3a2f18;border-color:#6a5527;color:#ffd48a}
.wfv-range.wfv-show{display:inline-block}
#wfv-root.wfv-sliding .wfv-masonry,#wfv-root.wfv-sliding .wfv-tile{cursor:crosshair}
#wfv-root.wfv-sliding .wfv-check{pointer-events:none}
.wfv-menu{all:initial;position:fixed;display:none;min-width:150px;padding:4px;border-radius:8px;background:#1f2126;border:1px solid #353840;box-shadow:0 8px 28px rgba(0,0,0,.6);z-index:9;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#e8e8e8}
.wfv-menu.wfv-show{display:block}
.wfv-menu-item{padding:6px 14px;border-radius:5px;cursor:pointer;white-space:nowrap}
.wfv-menu-item:hover{background:#3a7bd5;color:#fff}
@media (max-width:1500px){.wfv-title{display:none}}
@media (max-width:1100px){.wfv-stats{display:none}}
.wfv-masonry-wrap{flex:1;overflow-x:hidden;overflow-y:auto;position:relative;overscroll-behavior:contain}
.wfv-masonry{position:relative;margin:12px auto 40px}
.wfv-tile{position:absolute;overflow:hidden;border-radius:6px;background:#1c1e22;cursor:pointer;box-sizing:border-box;transition:box-shadow .12s;user-select:none;-webkit-user-select:none}
.wfv-tile:hover{box-shadow:0 0 0 2px #5aa2ff}
.wfv-tile img{display:block;width:100%;height:100%;object-fit:cover;pointer-events:none;user-select:none;-webkit-user-drag:none}
.wfv-tile.wfv-broken img{display:none}
.wfv-tile.wfv-broken::after{content:"✕";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#666;font-size:22px}
.wfv-check{position:absolute;left:4px;top:4px;width:20px;height:20px;margin:0;cursor:pointer;accent-color:#3a7bd5;opacity:0;transition:opacity .12s}
.wfv-tile:hover .wfv-check,.wfv-tile.wfv-selected .wfv-check,.wfv-tile.wfv-selected{opacity:1}
.wfv-tile.wfv-selected{box-shadow:0 0 0 3px #ffb84d}
.wfv-tile.wfv-selected::before{content:"";position:absolute;inset:0;background:rgba(0,0,0,.18);pointer-events:none;z-index:1}
.wfv-tile.wfv-selected::after{content:"✓";position:absolute;top:6px;right:6px;width:24px;height:24px;border-radius:50%;background:#ffb84d;color:#1b1c20;font:700 15px/24px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center;z-index:2;box-shadow:0 2px 6px rgba(0,0,0,.45)}
.wfv-size{position:absolute;left:0;right:0;bottom:0;padding:2px 6px;font-size:11px;color:#eee;background:linear-gradient(transparent,rgba(0,0,0,.75));opacity:0;transition:opacity .12s;pointer-events:none;font-variant-numeric:tabular-nums}
.wfv-tile:hover .wfv-size{opacity:1}
.wfv-status{padding:14px;text-align:center;color:#777}
.wfv-toast{position:fixed;left:50%;bottom:36px;transform:translateX(-50%) translateY(10px);z-index:2147483647;background:rgba(20,20,22,.94);color:#fff;padding:8px 14px;border-radius:8px;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.5);opacity:0;pointer-events:none;transition:opacity .15s,transform .15s;max-width:70vw}
.wfv-toast.wfv-show{opacity:1;transform:translateX(-50%) translateY(0)}
.wfv-lightbox{all:initial;position:absolute;inset:0;background:rgba(8,8,10,.96);display:none;flex-direction:column;z-index:5}
.wfv-lightbox.wfv-show{display:flex}
.wfv-lb-stage-wrap{position:relative;flex:1;overflow:hidden;display:flex;align-items:flex-start;justify-content:flex-start}
.wfv-lb-toolbar .wfv-btn[hidden]{display:none}
.wfv-lb-stage{position:relative;transform-origin:0 0;will-change:transform;cursor:grab}
.wfv-lb-stage.wfv-dragging{cursor:grabbing}
.wfv-lb-stage img{display:block;user-select:none;-webkit-user-drag:none;max-width:none}
.wfv-lb-stage.wfv-loading::after{content:"";position:absolute;left:50%;top:50%;width:36px;height:36px;margin:-18px 0 0 -18px;border:3px solid #444;border-top-color:#5aa2ff;border-radius:50%;animation:wfv-spin .8s linear infinite}
@keyframes wfv-spin{to{transform:rotate(360deg)}}
.wfv-lb-nav{position:absolute;top:50%;transform:translateY(-50%);width:44px;height:72px;border:none;border-radius:8px;background:rgba(255,255,255,.08);color:#fff;font-size:30px;cursor:pointer;display:flex;align-items:center;justify-content:center;opacity:.6}
.wfv-lb-nav:hover{background:rgba(255,255,255,.18);opacity:1}
.wfv-lb-nav:disabled{opacity:.15;cursor:default}
.wfv-lb-prev{left:10px}.wfv-lb-next{right:10px}
.wfv-lb-toolbar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:center;padding:8px 12px;background:#17181b;border-top:1px solid #2a2c31;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#ddd}
.wfv-lb-strip-wrap{flex:none;position:relative;background:#121316;border-top:1px solid #2a2c31}
.wfv-lb-strip-wrap::before{content:"";position:absolute;left:50%;top:3px;bottom:3px;width:2px;margin-left:-1px;background:rgba(90,162,255,.55);pointer-events:none;z-index:2}
.wfv-lb-strip{display:flex;gap:6px;overflow-x:auto;overflow-y:hidden;padding:8px 10px;box-sizing:border-box;scrollbar-width:thin;scrollbar-color:#3a3d44 transparent}
.wfv-lb-strip::-webkit-scrollbar{height:8px}
.wfv-lb-strip::-webkit-scrollbar-thumb{background:#3a3d44;border-radius:4px}
.wfv-lb-strip::-webkit-scrollbar-track{background:transparent}
.wfv-lb-thumb{flex:none;height:var(--wfv-sh,64px);padding:0;border:2px solid transparent;border-radius:6px;overflow:hidden;background:#222428;cursor:pointer;display:flex;align-items:center;justify-content:center}
.wfv-lb-thumb img{display:block;width:100%;height:calc(var(--wfv-sh,64px) - 4px);object-fit:cover}
.wfv-lb-thumb:hover{border-color:#7a7f88}
.wfv-lb-thumb.wfv-on{border-color:#5aa2ff}
.wfv-lb-thumb.wfv-on{border-color:#5aa2ff}
.wfv-lb-info{margin:0 10px;color:#999;font-variant-numeric:tabular-nums}
.wfv-settings{all:initial;position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center;z-index:2147483647;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
#wfv-root.wfv-nosize .wfv-size{display:none}
.wfv-settings.wfv-show{display:flex}
.wfv-settings-box{width:540px;max-width:92vw;max-height:86vh;overflow:auto;background:#1b1d21;color:#e8e8e8;border:1px solid #2f3238;border-radius:10px;padding:16px 18px;box-shadow:0 10px 40px rgba(0,0,0,.6)}
.wfv-set-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 10px}
.wfv-set-head h3{margin:0;font-size:15px;color:#fff}
.wfv-set-tabs{display:flex;gap:4px;background:#22252a;border:1px solid #2f3238;border-radius:7px;padding:2px}
.wfv-set-tab{all:unset;cursor:pointer;padding:3px 10px;border-radius:5px;color:#9aa0a8;font-size:12px;display:flex;align-items:center;gap:5px;line-height:18px}
.wfv-set-tab:hover{color:#dfe3e8;background:#2a2d33}
.wfv-set-tab.wfv-on{background:#3a6fd8;color:#fff}
.wfv-set-badge{font-weight:400;font-size:11px;color:inherit;opacity:.85;font-variant-numeric:tabular-nums}
.wfv-settings-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #26282d}
.wfv-settings-row:last-of-type{border-bottom:none}
.wfv-rules{margin:12px 0 4px;border-top:1px solid #2a2c31;padding-top:10px}
.wfv-rules-title{font-size:13px;color:#fff;margin-bottom:7px}
.wfv-rules-chips{display:flex;flex-wrap:wrap;gap:6px}
.wfv-rules-chip{display:flex;align-items:center;gap:5px;padding:3px 9px;border:1px solid #33373e;border-radius:12px;background:#15171a;font-size:12px;cursor:pointer;user-select:none}
.wfv-rules-chip input{width:12px;height:12px;margin:0}
.wfv-rules-chip.wfv-off{opacity:.4;text-decoration:line-through}
.wfv-rules-empty{font-size:12px;color:#7b818b}
.wfv-rules-tip{font-size:11px;color:#787e88;margin:7px 0 8px;line-height:1.6}
.wfv-rules-ta{width:100%;height:150px;box-sizing:border-box;background:#121316;color:#d6dae1;border:1px solid #2f3238;border-radius:6px;padding:8px;font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;resize:vertical;outline:none}
.wfv-rules-ta:focus{border-color:#3b6fb8}
.wfv-rules-btns{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
.wfv-rules-msg{margin-top:8px;font-size:11px;color:#9aa1ab;line-height:1.65;word-break:break-all}
.wfv-rules-line{font-family:ui-monospace,Menlo,Consolas,monospace}
.wfv-settings-row label{color:#ccc}
.wfv-settings-row small{display:block;color:#888;font-size:11px;margin-top:2px}
.wfv-settings-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.wfv-switch{position:relative;width:38px;height:20px;border-radius:10px;background:#3a3d44;cursor:pointer;flex:none;transition:background .15s}
.wfv-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}
.wfv-switch.wfv-on{background:#3a7bd5}
.wfv-switch.wfv-on::after{left:20px}
.wfv-linkbar{display:flex;align-items:center;gap:8px;padding:6px 12px;background:#181a1e;border-bottom:1px solid #2a2c31;color:#bbb;font-size:12px}
.wfv-linkbar[hidden]{display:none}
.wfv-linkbar input{flex:1;min-width:120px;height:26px;box-sizing:border-box;background:#23252a;border:1px solid #3a3f47;border-radius:5px;color:#fff;padding:3px 8px;outline:none;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace}
.wfv-linkbar input:focus{border-color:#5aa2ff}.wfv-linkbar .wfv-linkstate{color:#7fc08a;white-space:nowrap}
.wfv-cond{display:none;background:#25364a;border-color:#416284;color:#bfe0ff}.wfv-cond.wfv-show{display:inline-block}
.wfv-fav{position:absolute;right:6px;bottom:20px;z-index:3;width:27px;height:27px;padding:0;border:0;border-radius:50%;background:rgba(15,16,19,.72);color:#d6d9de;font-size:18px;line-height:27px;cursor:pointer;opacity:0;transition:opacity .12s,color .12s}
.wfv-tile:hover .wfv-fav,.wfv-fav.wfv-on{opacity:1}.wfv-fav.wfv-on{color:#ffd45e}
.wfv-retry{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:4;display:none;padding:6px 12px;border:1px solid #59616d;border-radius:6px;background:#242830;color:#fff;cursor:pointer}
.wfv-tile.wfv-broken .wfv-retry{display:block}.wfv-tile.wfv-broken::after{content:"图片加载失败";top:35%;font-size:12px}
.wfv-note{position:absolute;left:5px;right:36px;bottom:4px;z-index:2;color:#ffe3a1;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;text-shadow:0 1px 3px #000}
.wfv-lightbox.wfv-show{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto auto}
.wfv-lb-stage-wrap,.wfv-lb-strip,.wfv-lb-strip-wrap{min-width:0;min-height:0}
.wfv-lb-group{display:flex;align-items:center;gap:5px;padding-left:7px;border-left:1px solid #34373d}
#wfv-root.wfv-exit-priority .wfv-stats,#wfv-root.wfv-exit-priority .wfv-base{display:none}
.wfv-lb-error-actions{display:flex;gap:8px}
.wfv-lightbox[data-strip="left"] .wfv-lb-strip-wrap,.wfv-lightbox[data-strip="right"] .wfv-lb-strip-wrap{border-top:0}
.wfv-lightbox[data-strip="left"] .wfv-lb-strip-wrap{border-right:1px solid #2a2c31}
.wfv-lightbox[data-strip="right"] .wfv-lb-strip-wrap{border-left:1px solid #2a2c31}
.wfv-lightbox[data-strip="top"] .wfv-lb-strip-wrap{border-top:0;border-bottom:1px solid #2a2c31}
.wfv-lightbox[data-strip="left"] .wfv-lb-strip-wrap::before,.wfv-lightbox[data-strip="right"] .wfv-lb-strip-wrap::before{left:3px;right:3px;top:50%;bottom:auto;width:auto;height:2px;margin-left:0;margin-top:-1px}
.wfv-lightbox[data-strip="left"] .wfv-lb-strip::-webkit-scrollbar,.wfv-lightbox[data-strip="right"] .wfv-lb-strip::-webkit-scrollbar{width:8px;height:0}
.wfv-lb-error{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:4;display:flex;flex-direction:column;align-items:center;gap:10px;padding:18px 24px;border:1px solid #3b3f47;border-radius:10px;background:rgba(25,27,31,.94);color:#ccc}.wfv-lb-error[hidden]{display:none}
.wfv-mag{position:absolute;z-index:4;border:2px solid rgba(255,255,255,.9);border-radius:50%;box-shadow:0 4px 24px rgba(0,0,0,.55),inset 0 0 0 1px rgba(0,0,0,.4);pointer-events:none;background-repeat:no-repeat;background-color:#111;display:none}.wfv-mag.wfv-show{display:block}
.wfv-dialog{all:initial;position:absolute;inset:0;z-index:20;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.58);font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#e8e8e8}.wfv-dialog.wfv-show{display:flex}
.wfv-dialog-box{width:520px;max-width:88vw;max-height:82vh;overflow:auto;background:#1b1d21;border:1px solid #353940;border-radius:10px;padding:16px 18px;box-shadow:0 12px 40px rgba(0,0,0,.65)}
.wfv-dialog-box h3{margin:0 0 12px;color:#fff;font-size:15px}.wfv-dialog-body{color:#bbc0c8}
.wfv-dialog-body textarea{width:100%;height:150px;box-sizing:border-box;resize:vertical;background:#121316;color:#e3e6eb;border:1px solid #363a42;border-radius:6px;padding:9px;font:12px/1.55 ui-monospace,Menlo,Consolas,monospace;outline:none}.wfv-dialog-body textarea:focus{border-color:#5aa2ff}
.wfv-dialog-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap}.wfv-dialog-tip{font-size:11px;color:#7f858f;margin-top:7px;line-height:1.6}
.wfv-compare{position:absolute;inset:0;z-index:8;display:none;flex-direction:column;background:#0c0d0f;color:#ddd}.wfv-compare.wfv-show{display:flex}
.wfv-compare-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;background:#17191d;border-bottom:1px solid #2c3036}
.wfv-compare-body{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:2px;background:#2b2e34}
.wfv-compare-pane{position:relative;min-width:0;min-height:0;background:#111315;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer}.wfv-compare-pane img{display:block;max-width:100%;max-height:100%;object-fit:contain}
.wfv-compare-label{position:absolute;left:10px;bottom:10px;padding:4px 8px;border-radius:5px;background:rgba(0,0,0,.68);color:#eee;font-size:12px;pointer-events:none}
.wfv-locate-flash{position:fixed;z-index:2147483647;pointer-events:none;border:4px solid #ffb84d;border-radius:6px;box-shadow:0 0 0 9999px rgba(0,0,0,.22);transition:opacity .35s}
@media (max-width:700px){.wfv-compare-body{grid-template-columns:1fr;grid-template-rows:1fr 1fr}.wfv-set-head{align-items:flex-start;flex-direction:column}.wfv-set-tabs{flex-wrap:wrap}}
`;
    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.documentElement.appendChild(styleEl);

    // ============================================================
    // 通用控件
    // ============================================================
    // 数字框的滚轮：一次滚轮事件就是一档，滚得快滚得慢都一样。
    // 只有触控板那种每下几像素的碎步才按累计距离走档，且停顿超过 200ms 就丢掉零头，
    // 免得出现“慢滚好几下不动、稍微一快就连跳几档”。
    const wheelAcc = new WeakMap();
    function wheelNotches(e) {
        const inp = e.currentTarget;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const st = wheelAcc.get(inp) || { acc: 0, t: 0 };
        const gap = st.t ? now - st.t : 1e9;
        st.t = now;
        const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
        const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * k;
        const ad = Math.abs(d);
        if (!ad) return 0;
        if (gap > 200) st.acc = 0;
        let n = 0;
        if (ad >= 12) {
            st.acc = 0;
            n = 1;
        } else {
            st.acc += ad;
            n = Math.trunc(st.acc / 40);
            if (n) st.acc -= n * 40;
        }
        wheelAcc.set(inp, st);
        return -Math.sign(d) * n; // 往上滚（deltaY 负）= 数值变大
    }

    function makeSlider(opt) {
        const root = el('div', 'wfv-slider');
        const fill = el('div', 'wfv-slider-fill');
        const knob = el('div', 'wfv-slider-knob');
        root.append(fill, knob);
        let value = clamp(opt.value, opt.min, opt.max);

        const snap = (v) => {
            v = clamp(v, opt.min, opt.max);
            if (opt.step) v = Math.round(v / opt.step) * opt.step;
            return Math.round(v * 1000) / 1000;
        };
        const render = () => {
            const p = ((value - opt.min) / (opt.max - opt.min)) * 100;
            fill.style.width = p + '%';
            knob.style.left = p + '%';
        };
        const set = (v, fire) => {
            v = snap(v);
            if (v === value) return;
            value = v;
            render();
            syncRange();
            if (fire !== false && opt.onChange) opt.onChange(value);
        };
        // 滚轮：一次滚轮事件就是一档，跟筛选数字框完全一致
        root.addEventListener('wheel', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const n = wheelNotches(e);
            if (!n) return;
            set(value + n * (opt.wheelStep || opt.step || (opt.max - opt.min) / 20));
        }, { passive: false });
        let dragging = false;
        const posToVal = (e) => {
            const r = root.getBoundingClientRect();
            return opt.min + ((e.clientX - r.left) / r.width) * (opt.max - opt.min);
        };
        root.addEventListener('pointerdown', (e) => {
            dragging = true;
            try { root.setPointerCapture(e.pointerId); } catch (err) {}
            set(posToVal(e));
        });
        root.addEventListener('pointermove', (e) => { if (dragging) set(posToVal(e)); });
        root.addEventListener('pointerup', () => { dragging = false; });
        root.addEventListener('pointercancel', () => { dragging = false; });
        root.addEventListener('dblclick', () => set(opt.def != null ? opt.def : opt.value));
        const syncRange = () => {
            root.dataset.min = opt.min;
            root.dataset.max = opt.max;
            root.title = opt.title + '：' + (opt.format ? opt.format(value) : value) + '（范围 ' + opt.min + '～' + opt.max + '）\n鼠标放上去滚动滚轮即可调节，也可拖动，双击恢复默认';
        };
        render();
        syncRange();
        return {
            root,
            set: (v) => set(v, false),
            get: () => value,
            // 上限随页面实际数据实时变化；当前值超出新范围时收回到边界
            setRange(min, max) {
                if (min === opt.min && max === opt.max) return;
                opt.min = min;
                opt.max = max;
                set(clamp(value, min, max));
                render();
                syncRange();
            },
        };
    }

    function makeSwitch(on, onChange) {
        const s = el('div', 'wfv-switch' + (on ? ' wfv-on' : ''));
        s.addEventListener('click', () => {
            const v = !s.classList.contains('wfv-on');
            s.classList.toggle('wfv-on', v);
            onChange(v);
        });
        return s;
    }

    function makeSeg(options, value, onChange) {
        const box = el('div', 'wfv-seg');
        const spans = [];
        options.forEach(([v, label]) => {
            const sp = el('span', v === value ? 'wfv-on' : '', label);
            sp.addEventListener('click', () => {
                spans.forEach((x) => x.classList.remove('wfv-on'));
                sp.classList.add('wfv-on');
                onChange(v);
            });
            spans.push(sp);
            box.appendChild(sp);
        });
        return box;
    }

    // ============================================================
    // 悬浮按钮
    // ============================================================
    const hoverBtn = el('div');
    hoverBtn.id = 'wfv-hover-btn';
    hoverBtn.innerHTML = '<svg viewBox="0 0 16 16"><path d="M1 2h6v6H1zM9 2h6v6H9zM1 10h6v4H1zM9 10h6v4H9z"/></svg><span>查看</span><b></b>';
    document.documentElement.appendChild(hoverBtn);
    const hoverSize = hoverBtn.querySelector('b');
    const hoverText = hoverBtn.querySelector('span');
    let hoverNode = null;
    let hoverRect = null;
    let hoverResolve = null;
    let hideTimer = 0;

    function nodeDisplaySize(node) {
        const r = node.getBoundingClientRect();
        if (r.width && r.height) {
            const m = Math.max(r.width, r.height);
            if (m > (S.maxDisp || 0)) { S.maxDisp = m; updateSettingRanges(); }
            return r;
        }
        if (node.width && node.height) return { width: node.width, height: node.height, left: 0, top: 0, right: 0, bottom: 0 };
        return r;
    }

    function inOverlay(n) {
        return !!(n && (n.closest && n.closest('#wfv-root, #wfv-hover-btn')));
    }

    function findHoverTarget(t) {
        if (!t || inOverlay(t)) return null;
        if (t.nodeName === 'IMG') return t;
        if (t.nodeName === 'A' && IMAGE_REG.test(t.getAttribute('href') || '')) return t;
        const bg = t.__wfvBg || '';
        if (bg) return t;
        return null;
    }

    function placeHoverBtn() {
        if (!hoverRect) return;
        const bw = hoverBtn.offsetWidth || 90;
        const bh = hoverBtn.offsetHeight || 26;
        let left = hoverRect.right - bw - 6;
        let top = hoverRect.top + 6;
        left = clamp(left, 4, window.innerWidth - bw - 4);
        top = clamp(top, 4, window.innerHeight - bh - 4);
        hoverBtn.style.left = left + 'px';
        hoverBtn.style.top = top + 'px';
    }

    function showHover(node) {
        hoverNode = node;
        const r = nodeDisplaySize(node);
        if (r.width < cfg.minBtnSize || r.height < cfg.minBtnSize) return hideHover();
        hoverRect = r;
        const isImg = node.nodeName === 'IMG';
        if (isImg && node.complete && node.naturalWidth > 0) {
            hoverSize.textContent = node.naturalWidth + '×' + node.naturalHeight;
        } else {
            hoverSize.textContent = '';
        }
        hoverText.textContent = '查看';
        hoverBtn.classList.add('wfv-show');
        placeHoverBtn();
    }

    function hideHover() {
        hoverNode = null;
        hoverRect = null;
        hoverBtn.classList.remove('wfv-show');
    }

    document.addEventListener('mouseover', (e) => {
        if (S.open) return;
        const t = e.target;
        let node = findHoverTarget(t);
        if (!node && t && t.nodeType === 1 && cfg.bgImages && !inOverlay(t)) {
            // 背景：仅检测鼠标直接命中的元素
            try {
                const bg = getComputedStyle(t).backgroundImage;
                const m = bg && bg !== 'none' ? bg.match(/url\(["']?(.*?)["']?\)/) : null;
                if (m && t.offsetWidth >= cfg.minBtnSize && t.offsetHeight >= cfg.minBtnSize) {
                    t.__wfvBg = m[1].replace(/\\(["'])/g, '$1');
                    node = t;
                }
            } catch (err) {}
        }
        if (!node) {
            if (hoverNode && !hoverBtn.matches(':hover')) scheduleHide();
            return;
        }
        clearTimeout(hideTimer);
        if (node !== hoverNode) showHover(node);
        else placeHoverBtn();
    }, true);

    document.addEventListener('mouseout', (e) => {
        if (!hoverNode) return;
        const to = e.relatedTarget;
        if (to && (to === hoverBtn || hoverBtn.contains(to))) return;
        if (to && (to === hoverNode || (hoverNode.contains && hoverNode.contains(to)))) return;
        scheduleHide();
    }, true);

    function scheduleHide() {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            if (!hoverBtn.matches(':hover')) hideHover();
        }, 180);
    }

    hoverBtn.addEventListener('mouseleave', () => { hideTimer = setTimeout(hideHover, 120); });
    window.addEventListener('scroll', () => {
        if (!hoverNode) return;
        // 页面滚动时让按钮跟随图片；图片完全滚出可视区才隐藏
        const r = nodeDisplaySize(hoverNode);
        if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return hideHover();
        hoverRect = r;
        placeHoverBtn();
    }, true);
    window.addEventListener('resize', () => { if (hoverNode) hideHover(); });

    // “查看”按钮：中键在新标签页打开该图，右键直接下载
    hoverBtn.addEventListener('auxclick', (e) => {
        if (e.button !== 1 || !hoverNode) return;
        const res = resolveNode(hoverNode);
        if (res && res.urls && res.urls[0] && !res.xhr) window.open(res.urls[0], '_blank');
    });
    hoverBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!hoverNode) return;
        const res = resolveNode(hoverNode);
        if (res && res.urls && res.urls[0] && !res.xhr) downloadItems([{ url: res.urls[0], w: 0, h: 0 }]);
    });

    hoverBtn.addEventListener('click', async () => {
        const node = hoverNode;
        if (!node) return;
        const res = resolveNode(node);
        if (!res || !res.urls || !res.urls.length) return toast('没有找到可用的图片地址');
        const url = res.urls[0];
        let size = null;
        if (res.xhr) {
            // 指向内页：先以缩略图尺寸打开，内页大图测出后以其为基准
            size = node.nodeName === 'IMG' && node.complete && node.naturalWidth > 0 ? { w: node.naturalWidth, h: node.naturalHeight } : await measureUrl(node.currentSrc || node.src || '');
        } else if (node.nodeName === 'IMG' && node.complete && node.naturalWidth > 0 && (node.currentSrc || node.src) === url) {
            size = { w: node.naturalWidth, h: node.naturalHeight };
        } else {
            hoverText.textContent = '检测尺寸…';
            size = await measureUrl(url);
        }
        if (!size) {
            hoverText.textContent = '查看';
            return toast('无法识别该图片尺寸');
        }
        hideHover();
        openViewer({ url, w: size.w, h: size.h }, Object.assign({ node }, res));
    });

    // ============================================================
    // 界面：主视图
    // ============================================================
    const root = el('div');
    root.id = 'wfv-root';

    const topbar = el('div', 'wfv-topbar');
    const titleEl = el('div', 'wfv-title', '一流看图');
    const baseEl = el('div', 'wfv-base');
    const statsEl = el('div', 'wfv-stats');

    // 五项筛选：最小宽、最大宽、最小高、最大高、面积范围（都相对基准图，按比例保存）
    const FIELDS = [
        ['wLo', '宽', 'px', '最小宽度'], ['wHi', '', 'px', '最大宽度'],
        ['hLo', '高', 'px', '最小高度'], ['hHi', '', 'px', '最大高度'],
        ['aLo', '面积', 'px', '最小面积'], ['aHi', '', 'px', '最大面积'],
    ];
    const filterBar = el('div', 'wfv-filter');
    const filterInputs = {};
    FIELDS.forEach(([key, label, unit, tip]) => {
        const box = el('label', 'wfv-bound');
        if (label) box.appendChild(el('span', null, label));
        const inp = el('input');
        inp.type = 'text';
        inp.placeholder = '不限';
        inp.title = tip + '：鼠标放上去滚动滚轮，在本页图片出现过的尺寸之间切换；也可按住左右拖动、直接输入数字，双击改为不限';
        inp.addEventListener('wheel', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const n = wheelNotches(e);
            if (n) stepBound(key, n);
        }, { passive: false });
        // 按住左右拖动微调：拖得越慢越精细
        let scrub = null;
        let scrubbed = false;
        let scrubTimer = 0;
        inp.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            scrub = { x: e.clientX, r: cfg.f[key] == null ? 1 : cfg.f[key], moved: false };
        });
        inp.addEventListener('pointermove', (e) => {
            if (!scrub) return;
            if (!(e.buttons & 1)) { scrub = null; return; } // 鼠标键已松开（在框外松开）
            const dx = e.clientX - scrub.x;
            if (!scrub.moved) {
                if (Math.abs(dx) < 4) return;
                scrub.moved = true;
                scrubbed = true;
                inp.blur();
                inp.classList.add('wfv-scrub');
                try { inp.setPointerCapture(e.pointerId); } catch (err) {}
            }
            clearTimeout(scrubTimer);
            scrubTimer = setTimeout(() => setBound(key, scrub.r + (dx / 6) * 0.02), 25);
        });
        const scrubEnd = () => {
            clearTimeout(scrubTimer);
            if (scrub && scrub.moved) setBound(key, scrub.r + ((inp._lastX - scrub.x) / 6) * 0.02);
            scrub = null;
            inp.classList.remove('wfv-scrub');
        };
        inp.addEventListener('pointerup', (e) => { inp._lastX = e.clientX; scrubEnd(); });
        inp.addEventListener('pointercancel', scrubEnd);
        // 拖动结束后的那一下点击不再让输入框获得焦点
        inp.addEventListener('click', (e) => {
            if (scrubbed) { scrubbed = false; e.preventDefault(); }
        }, true);
        inp.addEventListener('dblclick', () => setBound(key, null));
        inp.addEventListener('change', () => {
            const t = parseFloat(inp.value);
            if (isNaN(t)) return setBound(key, null);
            const b = S.base || { w: 1, h: 1 };
            const v = key[0] === 'a' ? t / (b.w * b.h) : t / b[key[0]];
            setBound(key, v);
        });
        if (key[0] === 'a') inp.classList.add('wfv-area');
        box.appendChild(inp);
        if (unit) box.appendChild(el('span', 'wfv-unit', unit));
        filterBar.appendChild(box);
        filterInputs[key] = inp;
        if (key === 'wHi' || key === 'hHi') filterBar.appendChild(el('span', 'wfv-sep', '　'));
    });
    const byBaseBtn = el('button', 'wfv-btn', '按基准');
    byBaseBtn.title = '把六项范围重置为基准图的当前倍数（宽高 ×1/n～n，面积 ×1/n²～n²）';
    byBaseBtn.addEventListener('click', () => { applyTolerance(); saveCfg(); refilter(); });
    filterBar.appendChild(byBaseBtn);
    // 范围倍数：滚一格换一档，宽高 n 倍、面积 n² 倍，保证三个维度一样严
    const tolBtn = el('span', 'wfv-tol');
    const syncTol = () => { tolBtn.textContent = '范围 ×' + cfg.tolerance; };
    tolBtn.title = '鼠标放上去滚动滚轮调节：基准允许的尺寸范围，宽高 = 基准的 1/n～n 倍，面积 = 1/n²～n² 倍（三者一样严）；双击恢复 ×4';
    tolBtn.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const n = wheelNotches(e);
        if (!n) return;
        stepTolerance(n);
    }, { passive: false });
    tolBtn.addEventListener('click', () => stepTolerance(1));
    tolBtn.addEventListener('dblclick', () => { cfg.tolerance = DEFAULTS.tolerance; syncTol(); applyTolerance(); saveCfg(); refilter(); });
    syncTol();
    filterBar.appendChild(tolBtn);

    // 倍数档位：滚一下换一档，别让手感变成“滚半天不动”
    const TOL_STEPS = [2, 3, 4, 6, 8, 12, 16];
    function stepTolerance(n) {
        let i = TOL_STEPS.indexOf(cfg.tolerance);
        if (i === -1) i = TOL_STEPS.findIndex((v) => v >= cfg.tolerance);
        if (i === -1) i = TOL_STEPS.length - 1;
        i = clamp(i + n, 0, TOL_STEPS.length - 1);
        cfg.tolerance = TOL_STEPS[i];
        syncTol();
        applyTolerance();
        saveCfg();
        refilter();
    }

    // 三个维度按同一个“等级差”放宽：宽高 1/n～n，面积 1/n²～n²
    function applyTolerance() {
        const n = cfg.tolerance || DEFAULTS.tolerance;
        cfg.f = { wLo: 1 / n, wHi: n, hLo: 1 / n, hHi: n, aLo: 1 / (n * n), aHi: n * n };
        renderFilter();
    }
    // 老版本的 area 只放宽到 1/4～4，和宽高不等价；升级后统一重算一次
    if (!cfg.f || typeof cfg.f !== 'object' || cfg.fVer !== 2) {
        cfg.fVer = 2;
        applyTolerance();
        saveCfg();
    }

    // 已测出尺寸的图片里，宽 / 高 / 面积各自的实际最小值和最大值
    function imgRange(kind) {
        let lo = Infinity;
        let hi = 0;
        S.items.forEach((it) => {
            if (it.state !== 'ok' || !it.w || !it.h) return;
            const v = kind === 'a' ? it.w * it.h : it[kind];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        });
        return hi ? { lo, hi } : null;
    }
    function boundToPx(key, r) {
        const b = S.base || { w: 1, h: 1 };
        return key[0] === 'a' ? b.w * b.h * r : b[key[0]] * r;
    }
    function pxToBound(key, px) {
        const b = S.base || { w: 1, h: 1 };
        return key[0] === 'a' ? px / (b.w * b.h) : px / b[key[0]];
    }
    // 本页图片实际出现过的宽 / 高 / 面积，从小到大，作为数字框的档位
    // 输入框里实际看到的数字（面积：万像素 2 位小数，精度 100px²；宽高：整数像素）
    function boundShown(kind, px) {
        return String(Math.round(px));
    }

    // 档位 = 页面上每个不同的真实尺寸，一格一档
    function sizeSteps(kind) {
        const set = new Set();
        S.items.forEach((it) => {
            if (it.state === 'ok' && it.w && it.h) set.add(kind === 'a' ? it.w * it.h : it[kind]);
        });
        return Array.from(set).sort((a, b) => a - b);
    }
    // 向上滚动：跳到下一个更大的档位；向下：跳到下一个更小的档位。到头为止。
    function stepBound(key, n) {
        const kind = key[0];
        const steps = sizeSteps(kind);
        const cur = cfg.f[key] == null ? null : boundToPx(key, cfg.f[key]);
        if (!steps.length) {
            setBound(key, (cur == null ? 1 : cfg.f[key]) + n * 0.1);
            return;
        }
        // idx 先定位到“当前值的上一档”，再加 n 得到目标档；从“不限”出发时，向上从最小档起步，向下从最大档起步
        let idx;
        if (cur == null) idx = n > 0 ? -1 : steps.length;
        else if (n > 0) {
            const g = steps.findIndex((v) => v > cur + 0.5); // 第一个比当前大的档；没有则为 length，结果会停在最大档
            idx = (g === -1 ? steps.length : g) - 1;
        }
        else idx = steps.reduce((acc, v, i) => (v < cur - 0.5 ? i + 1 : acc), 0);
        idx = clamp(idx + n, 0, steps.length - 1);
        setBound(key, pxToBound(key, steps[idx]));
    }
    function setBound(key, r) {
        const f = (cfg.f = cfg.f || {});
        if (r == null || isNaN(r)) {
            f[key] = null;
        } else {
            // 上限不超过本页最大的图，下限不低于本页最小的图
            const rg = imgRange(key[0]);
            if (rg) r = pxToBound(key, clamp(boundToPx(key, r), rg.lo, rg.hi));
            r = clamp(Math.round(r * 1e10) / 1e10, 1e-9, 1000);
            f[key] = r;
            // 最小值不能大于最大值：超出时把另一头一起推开
            const other = key.endsWith('Lo') ? key.slice(0, 1) + 'Hi' : key.slice(0, 1) + 'Lo';
            if (f[other] != null && ((key.endsWith('Lo') && r > f[other]) || (key.endsWith('Hi') && r < f[other]))) f[other] = r;
        }
        saveCfg();
        renderFilter();
        refilter();
    }

    function boundText(key) {
        const r = cfg.f[key];
        if (r == null || !S.base) return '';
        const v = key[0] === 'a' ? S.base.w * S.base.h * r : S.base[key[0]] * r;
        return boundShown(key[0], v);
    }
    function renderFilter() {
        FIELDS.forEach(([key]) => {
            const inp = filterInputs[key];
            if (document.activeElement !== inp) inp.value = boundText(key);
        });
    }

    // 列数：1 列铺满整窗，列宽只由列数和窗口宽度决定
    const COL_GAP = 10;
    function curCols() {
        return clamp(Math.round(cfg.cols) || 1, 1, 12);
    }
    // 列宽由列数除出来，只跟窗口宽度有关
    function curColWidth() {
        const avail = Math.max(300, wrap0Width() - 24);
        const n = curCols();
        return (avail - COL_GAP * (n - 1)) / n;
    }
    function wrap0Width() {
        return (root.classList.contains('wfv-show') && wrap.clientWidth) || window.innerWidth;
    }
    const colCtl = el('div', 'wfv-ctl');
    colCtl.appendChild(el('span', null, '列数'));
    const colVal = el('b', null, curCols() + ' 列');
    const colSlider = makeSlider({
        min: 1, max: 12, step: 1, wheelStep: 1, value: curCols(), def: DEFAULTS.cols,
        title: '列数（1 列铺满整窗，列宽随窗口宽度自动换算）', format: (v) => v + ' 列',
        onChange: (v) => {
            cfg.cols = clamp(Math.round(v), 1, 12);
            saveCfg();
            colVal.textContent = cfg.cols + ' 列';
            layout();
        },
    });
    colCtl.append(colSlider.root, colVal);

    const oriSeg = makeSeg([['all', '全部'], ['landscape', '横图'], ['portrait', '竖图']], cfg.orientation, (v) => {
        cfg.orientation = v;
        saveCfg();
        refilter();
    });
    const sortSeg = makeSeg([['order', '顺序'], ['size', '尺寸']], cfg.sort, (v) => {
        cfg.sort = v;
        saveCfg();
        refilter();
    });

    // 选择相关的按钮收进一个组里：滑选 / 全选 / 取消选择 / 选中区间 / 下载选中
    const selGroup = el('div', 'wfv-selgroup');
    const slideBtn = el('button', 'wfv-btn', '滑选');
    slideBtn.title = '开启后按住左键在图片上拖着刷：起点未选中就依次选中，起点已选中就依次取消；再点一下退出';
    const rangeBtn = el('button', 'wfv-btn wfv-range', '选中区间');
    rangeBtn.title = '只在恰好选中两张、且这两张不相邻时出现：点一下把它们之间的图片全部选中';
    const compareBtn = el('button', 'wfv-btn wfv-cond', '对比');
    compareBtn.title = '恰好选中两张时出现：并排比较';
    const stitchBtn = el('button', 'wfv-btn wfv-cond', '拼接');
    stitchBtn.title = '选中两张及以上时出现：按当前顺序横向或纵向拼成一张 PNG';
    const selAllBtn = el('button', 'wfv-btn', '全选');
    const invertSelBtn = el('button', 'wfv-btn', '反选');
    invertSelBtn.title = '反转当前筛选结果中每张图片的选中状态';
    const clearSelBtn = el('button', 'wfv-btn', '取消选择');
    clearSelBtn.title = '清空已选中的图片，不关闭瀑布流';
    clearSelBtn.disabled = true;
    const dlBtn = el('button', 'wfv-btn wfv-primary', '下载选中 (0)');
    const dlMenuBtn = el('button', 'wfv-btn', '▾');
    dlMenuBtn.title = '下载当前全部、复制地址或导出地址清单';
    selGroup.append(slideBtn, rangeBtn, compareBtn, stitchBtn, selAllBtn, invertSelBtn, clearSelBtn, dlBtn, dlMenuBtn);
    const pagerBtn = el('button', 'wfv-btn' + (cfg.autoPager ? ' wfv-on' : ''), '自动翻页：' + (cfg.autoPager ? '开' : '关'));
    const moreBtn = el('button', 'wfv-btn', '更多');
    moreBtn.title = '链接筛选、收藏库、手动添加图片与失败重试';
    const gearBtn = el('button', 'wfv-btn', '设置');
    // 顶栏中间的提示块：点它就退出（左右各留一段安全距离，不会误碰两侧控件）
    const exitBlock = el('div', 'wfv-exitblock');
    const exitMain = el('span', 'wfv-exit-main', '退出瀑布流');
    const exitSub = el('span', 'wfv-exit-sub', '点这里');
    exitBlock.append(exitMain, exitSub);
    exitBlock.title = '关闭瀑布流；右键空白处也有退出项';
    exitBlock.addEventListener('click', () => closeViewer());

    const exitSpace = el('div', 'wfv-exitspace'); // 只在布局里占位，本身不显示
    const linkFilterBar = el('div', 'wfv-linkbar');
    linkFilterBar.hidden = true;
    linkFilterBar.appendChild(el('span', null, '链接'));
    const linkFilterInput = el('input');
    linkFilterInput.placeholder = '关键字或 /正则/i，例如 /\\d{4,}\\.jpg$/i';
    linkFilterInput.title = '与宽、高、面积和横竖图条件同时生效；只筛选图片地址，不影响原网页';
    const linkApplyBtn = el('button', 'wfv-btn wfv-primary', '应用');
    const linkClearBtn = el('button', 'wfv-btn', '清除');
    const linkState = el('span', 'wfv-linkstate');
    linkFilterBar.append(linkFilterInput, linkApplyBtn, linkClearBtn, linkState);
    function applyLinkFilter() {
        const raw = linkFilterInput.value.trim();
        if (raw) {
            const m = raw.match(/^\/(.*)\/([a-z]*)$/i);
            try { if (m) new RegExp(m[1], m[2]); } catch (e) { toast('链接正则有误：' + e.message); return; }
        }
        cfg.urlFilter = raw;
        saveCfg();
        linkState.textContent = raw ? '已生效' : '';
        refilter();
        queueExitBlock();
    }
    linkApplyBtn.addEventListener('click', applyLinkFilter);
    linkFilterInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyLinkFilter();
        else if (e.key === 'Escape') linkFilterInput.blur();
        else e.stopPropagation();
    });
    linkClearBtn.addEventListener('click', () => { linkFilterInput.value = ''; applyLinkFilter(); });
    function toggleLinkFilter() {
        linkFilterBar.hidden = !linkFilterBar.hidden;
        if (!linkFilterBar.hidden) { linkFilterInput.value = cfg.urlFilter || ''; linkFilterInput.focus(); }
        queueExitBlock();
    }
    topbar.append(titleEl, baseEl, statsEl, selGroup, exitSpace, pagerBtn, moreBtn, gearBtn);
    filterBar.appendChild(el('span', 'wfv-spacer'));
    filterBar.append(colCtl, oriSeg, sortSeg);

    root.appendChild(exitBlock);
    // 浮动退出块：骑在顶栏下沿上，上下一共 44px，比原来在顶栏里那一条厚得多
    // 浮区只放在两行顶栏里真正空着的那段：先量出这一带所有控件占的区间，再取补集里最宽的一段
    // 在给定的一组行里找“每一行都空着”的横向区段
    function exitGaps(rows, bandTop, bandBottom) {
        const rw = root.clientWidth;
        const obs = [];
        const push = (n) => {
            if (n === exitBlock || n === exitSpace || n.classList.contains('wfv-spacer') || getComputedStyle(n).display === 'none') return;
            const b = n.getBoundingClientRect();
            if (!b.width || b.bottom <= bandTop || b.top >= bandBottom) return;
            obs.push([Math.max(0, b.left), Math.min(rw, b.right)]);
        };
        rows.forEach((row) => { for (let i = 0; i < row.children.length; i++) push(row.children[i]); });
        obs.sort((a, b) => a[0] - b[0]);
        const gaps = [];
        let cur = 0;
        obs.forEach(([l, r]) => {
            if (r <= cur) return;
            if (l > cur) gaps.push([cur, l]);
            cur = Math.max(cur, r);
        });
        if (cur < rw) gaps.push([cur, rw]);
        const cx = rw / 2;
        let best = null;
        gaps.forEach(([l, r]) => {
            const w = r - l - 10;
            if (w < 70) return;
            const d = Math.abs((l + r) / 2 - cx);
            if (!best || d < best.d) best = { l, r, w, d };
        });
        return best;
    }
    function placeExitBlock() {
        updateExitPriority();
        if (!S.open) { exitBlock.style.visibility = 'hidden'; return; }
        const rows = [topbar].concat(linkFilterBar.offsetParent ? [linkFilterBar] : []).concat(filterBar.offsetParent ? [filterBar] : []);
        let top = rows[0].offsetTop + 5;
        let bottom = rows[rows.length - 1].offsetTop + rows[rows.length - 1].offsetHeight - 5;
        let best = exitGaps(rows, top, bottom);
        if (!best) {
            // 两行没有共同的空白：退而只占用顶栏这一行的空白，保证始终能退出
            top = topbar.offsetTop + 5;
            bottom = topbar.offsetTop + topbar.offsetHeight - 5;
            best = exitGaps([topbar], top, bottom);
        }
        exitBlock.style.top = top + 'px';
        exitBlock.style.height = Math.max(28, bottom - top) + 'px';
        if (!best) { exitBlock.style.visibility = 'hidden'; return; }
        exitBlock.style.visibility = '';
        exitMain.textContent = best.w < 112 ? '退出' : '退出瀑布流';
        exitBlock.style.width = best.w + 'px';
        exitBlock.style.left = Math.round((best.l + best.r) / 2 - best.w / 2) + 'px';
    }

    const wrap = el('div', 'wfv-masonry-wrap');
    const masonry = el('div', 'wfv-masonry');
    const statusEl = el('div', 'wfv-status');
    wrap.append(masonry, statusEl);
    root.append(topbar, filterBar, linkFilterBar, wrap);
    // 顶栏优先显示退出区：空间不足时自动收起次要信息
    function updateExitPriority() {
        const need = !!S.open && (S.visible.some((it) => it.selected) || topbar.scrollWidth > topbar.clientWidth + 2);
        root.classList.toggle('wfv-exit-priority', need);
    }
    let exitPlaceRaf = 0;
    function queueExitBlock() {
        if (exitPlaceRaf) return;
        exitPlaceRaf = requestAnimationFrame(() => { exitPlaceRaf = 0; placeExitBlock(); });
    }
    if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => queueExitBlock());
        ro.observe(topbar);
        ro.observe(filterBar);
        ro.observe(linkFilterBar);
    }
    document.documentElement.appendChild(root);

    function fmtRatio(v) {
        return v >= 1 ? String(v) : '1/' + Math.round(1 / v);
    }

    // ---- 灯箱 ----
    const lightbox = el('div', 'wfv-lightbox');
    const stageWrap = el('div', 'wfv-lb-stage-wrap');
    const strip = el('div', 'wfv-lb-strip');
    const stripWrap = el('div', 'wfv-lb-strip-wrap');
    stripWrap.appendChild(strip);
    const stage = el('div', 'wfv-lb-stage');
    const lbImg = new Image();
    lbImg.draggable = false;
    stage.appendChild(lbImg);
    const magGlass = el('div', 'wfv-mag');
    stageWrap.appendChild(magGlass);
    const lbError = el('div', 'wfv-lb-error');
    lbError.hidden = true;
    const lbErrorText = el('div', null, '图片加载失败');
    const lbErrorActions = el('div', 'wfv-lb-error-actions');
    const lbRetryBtn = el('button', 'wfv-btn wfv-primary', '重试');
    const lbOpenFailedBtn = el('button', 'wfv-btn', '新标签打开');
    lbErrorActions.append(lbRetryBtn, lbOpenFailedBtn);
    lbError.append(lbErrorText, lbErrorActions);
    stageWrap.appendChild(lbError);
    const prevBtn = el('button', 'wfv-lb-nav wfv-lb-prev', '‹');
    const nextBtn = el('button', 'wfv-lb-nav wfv-lb-next', '›');
    prevBtn.title = '上一张（也可用鼠标侧键）';
    nextBtn.title = '下一张（也可用鼠标侧键）';
    const lbToolbar = el('div', 'wfv-lb-toolbar');
    const lbInfo = el('div', 'wfv-lb-info');
    stageWrap.append(stage, prevBtn, nextBtn);
    lightbox.append(stageWrap, stripWrap, lbToolbar);
    root.appendChild(lightbox);

    // ---- 大图查看的四向缩略图栏：统一以主轴计算，保持一格一张、当前图居中 ----
    let stripTarget = 0;
    function stripVertical() { return cfg.stripPos === 'left' || cfg.stripPos === 'right'; }
    function stripViewport() { return stripVertical() ? strip.clientHeight : strip.clientWidth; }
    function stripContent() { return stripVertical() ? strip.scrollHeight : strip.scrollWidth; }
    function stripPosNow() { return stripVertical() ? strip.scrollTop : strip.scrollLeft; }
    function stripSetPos(v) { if (stripVertical()) strip.scrollTop = v; else strip.scrollLeft = v; }
    function stripMax() { return Math.max(0, stripContent() - stripViewport()); }
    function childStart(node) { return stripVertical() ? node.offsetTop : node.offsetLeft; }
    function childSize(node) { return stripVertical() ? node.offsetHeight : node.offsetWidth; }

    strip.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        pauseSlideshow();
        const n = wheelNotches(e);
        if (!n) return;
        const total = S.visible.length;
        if (!total) return;
        const idx = clamp(LB.idx - n, 0, total - 1); // 往下滚（n<0）就是下一张
        if (idx === LB.idx) { stripScrollToActive(true); return; }
        openLightbox(S.visible[idx]);
    }, { passive: false });

    function stripPadding() {
        const half = Math.max(10, Math.floor(stripViewport() / 2));
        if (stripVertical()) {
            strip.style.paddingTop = half + 'px'; strip.style.paddingBottom = half + 'px';
            strip.style.paddingLeft = '8px'; strip.style.paddingRight = '8px';
        } else {
            strip.style.paddingLeft = half + 'px'; strip.style.paddingRight = half + 'px';
            strip.style.paddingTop = '8px'; strip.style.paddingBottom = '8px';
        }
    }

    function applyStripLayout() {
        root.style.setProperty('--wfv-sh', cfg.stripH + 'px');
        const pos = cfg.stripPos;
        const vertical = stripVertical();
        lightbox.dataset.strip = pos;
        lightbox.style.gridTemplateColumns = vertical ? (pos === 'left' ? 'auto minmax(0,1fr)' : 'minmax(0,1fr) auto') : 'minmax(0,1fr)';
        lightbox.style.gridTemplateRows = vertical ? 'minmax(0,1fr) auto' : (pos === 'top' ? 'auto minmax(0,1fr) auto' : 'minmax(0,1fr) auto auto');
        stageWrap.style.gridColumn = vertical ? (pos === 'left' ? '2' : '1') : '1';
        stageWrap.style.gridRow = vertical ? '1' : (pos === 'top' ? '2' : '1');
        stripWrap.style.gridColumn = vertical ? (pos === 'left' ? '1' : '2') : '1';
        stripWrap.style.gridRow = vertical ? '1' : (pos === 'top' ? '1' : '2');
        lbToolbar.style.gridColumn = vertical ? '1 / -1' : '1';
        lbToolbar.style.gridRow = vertical ? '2' : '3';
        strip.style.flexDirection = vertical ? 'column' : 'row';
        strip.style.overflowX = vertical ? 'hidden' : 'auto';
        strip.style.overflowY = vertical ? 'auto' : 'hidden';
        strip.style.width = vertical ? (cfg.stripH + 20) + 'px' : '';
        // 垂直模式：缩略图栏必须被限制在网格行内，否则会被内容撑高溢出窗口
        stripWrap.style.alignSelf = vertical ? 'stretch' : '';
        stripWrap.style.minHeight = vertical ? '0' : '';
        stripWrap.style.overflow = vertical ? 'hidden' : '';
        strip.style.height = vertical ? '100%' : (cfg.stripH + 24) + 'px';
        if (!lightbox.classList.contains('wfv-show')) return;
        rebuildStrip();
        if (lbImg.naturalWidth) { lbReset(); lbApply(); }
        stripScrollToActive();
    }

    function rebuildStrip() {
        if (!lightbox.classList.contains('wfv-show')) return;
        if (stripUserScroll) { scheduleStrip(); return; }
        const vertical = stripVertical();
        stripPadding();
        const keep = stripPosNow();
        strip.innerHTML = '';
        S.visible.forEach((it, i) => {
            const b = el('button', 'wfv-lb-thumb' + (it === LB.item ? ' wfv-on' : ''));
            b.type = 'button';
            b.title = `${i + 1}/${S.visible.length}  ${it.w}×${it.h}`;
            if (vertical) {
                b.style.width = cfg.stripH + 'px';
                b.style.height = clamp(cfg.stripH * (it.h / it.w), cfg.stripH * 0.6, cfg.stripH * 2.4) + 'px';
            } else {
                b.style.width = clamp(cfg.stripH * (it.w / it.h), cfg.stripH * 0.6, cfg.stripH * 2.4) + 'px';
                b.style.height = '';
            }
            const img = new Image();
            img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
            img.style.height = vertical ? '100%' : '';
            img.addEventListener('load', () => { if (it === LB.item) stripScrollToActive(); });
            img.addEventListener('error', () => {
                if (!img.dataset.retry) { img.dataset.retry = '1'; img.referrerPolicy = 'no-referrer'; img.src = it.url; }
            });
            img.src = it.url;
            b.appendChild(img);
            b.addEventListener('click', () => {
                pauseSlideshow();
                if (it !== LB.item) openLightbox(it); else stripScrollToActive(true);
            });
            strip.appendChild(b);
        });
        stripSetPos(keep);
        stripScrollToActive();
    }

    function updateStripActive() {
        const kids = strip.children;
        for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('wfv-on', S.visible[i] === LB.item);
    }
    function stripIndexAtCenter() {
        const kids = strip.children;
        if (!kids.length) return -1;
        const center = stripPosNow() + stripViewport() / 2;
        let best = 0, bd = Infinity;
        for (let i = 0; i < kids.length; i++) {
            const d = Math.abs(childStart(kids[i]) + childSize(kids[i]) / 2 - center);
            if (d < bd) { bd = d; best = i; }
        }
        return best;
    }

    let stripSuppress = false;
    let stripSnapTimer2 = 0;
    function stripScrollToActive(smooth) {
        const on = strip.querySelector('.wfv-lb-thumb.wfv-on');
        if (!on) return;
        const target = clamp(childStart(on) - (stripViewport() - childSize(on)) / 2, 0, stripMax());
        stripTarget = target;
        clearTimeout(stripSnapTimer2);
        stripSuppress = true;
        if (!smooth) {
            stripSetPos(target);
            clearTimeout(S.stripSuppressTimer);
            S.stripSuppressTimer = setTimeout(() => { stripSuppress = false; }, 80);
            return;
        }
        const from = stripPosNow();
        const t0 = performance.now();
        const step = () => {
            const p = Math.min(1, (performance.now() - t0) / 180);
            stripSetPos(from + (target - from) * (1 - Math.pow(1 - p, 3)));
            if (p < 1) stripSnapTimer2 = setTimeout(step, 16);
            else { stripSnapTimer2 = 0; stripSuppress = false; }
        };
        step();
    }
    function scheduleStrip() {
        clearTimeout(S.stripTimer);
        S.stripTimer = setTimeout(rebuildStrip, 120);
    }

    let stripUserScroll = false;
    let stripSyncTimer = 0;
    let stripSnapTimer = 0;
    function stripSwitchTo(idx) {
        const item = S.visible[idx];
        if (!item || item === LB.item) return;
        pauseSlideshow();
        LB.item = item; LB.idx = idx;
        updateStripActive();
        loadLightboxImage(item);
        updateNavText();
    }
    strip.addEventListener('scroll', () => {
        if (stripSuppress || !lightbox.classList.contains('wfv-show')) return;
        stripUserScroll = true;
        if (!stripSyncTimer) {
            stripSyncTimer = setTimeout(() => {
                stripSyncTimer = 0;
                if (!stripSuppress) stripSwitchTo(stripIndexAtCenter());
            }, 80);
        }
        clearTimeout(stripSnapTimer);
        stripSnapTimer = setTimeout(() => {
            if (stripSuppress) return;
            stripSwitchTo(stripIndexAtCenter());
            stripUserScroll = false;
            stripScrollToActive(true);
            scheduleStrip();
        }, 260);
    });

    const LB = {
        item: null, idx: -1, scale: 1, x: 0, y: 0, rot: 0, fh: false, fv: false, moved: false, view: null, // view: null 完整显示 | 'long' 长边适应 | 'native' 原图
    };

    let lbButtonParent = lbToolbar;
    let slidePlayBtn = null;
    let fullscreenBtn = null;
    function lbGroup(title) {
        const g = el('div', 'wfv-lb-group');
        g.title = title;
        lbToolbar.appendChild(g);
        lbButtonParent = g;
        return g;
    }
    function lbBtn(label, title, fn) {
        const b = el('button', 'wfv-btn', label);
        b.title = title;
        b.addEventListener('click', (e) => { if (b !== slidePlayBtn) pauseSlideshow(); fn(e); });
        lbButtonParent.appendChild(b);
        return b;
    }

    lbToolbar.appendChild(lbInfo);
    const stripH_ctl = el('div', 'wfv-ctl');
    stripH_ctl.appendChild(el('span', null, '栏高'));
    const stripHVal = el('b', null, cfg.stripH + 'px');
    stripH_ctl.appendChild(
        makeSlider({
            min: 40, max: 240, step: 10, wheelStep: 10, value: cfg.stripH, def: DEFAULTS.stripH,
            title: '缩略图横栏的高度', format: (v) => v + 'px',
            onChange: (v) => {
                cfg.stripH = v;
                saveCfg();
                stripHVal.textContent = v + 'px';
                applyStripLayout();
            },
        }).root
    );
    stripH_ctl.appendChild(stripHVal);
    stripH_ctl.classList.add('wfv-strip-h');
    lbToolbar.appendChild(stripH_ctl);
    root.style.setProperty('--wfv-sh', cfg.stripH + 'px');
    lbGroup('旋转与翻转');
    const rotL = lbBtn('↺', '向左旋转 90°', () => { LB.rot -= 90; lbApply(); refreshMagnifier(); });
    const rotR = lbBtn('↻', '向右旋转 90°', () => { LB.rot += 90; lbApply(); refreshMagnifier(); });
    lbBtn('⇋', '水平翻转', () => { LB.fh = !LB.fh; lbApply(); refreshMagnifier(); });
    lbBtn('⇅', '垂直翻转', () => { LB.fv = !LB.fv; lbApply(); refreshMagnifier(); });
    lbGroup('缩放与显示');
    lbBtn('－', '缩小', () => lbZoomAt(null, 1 / 1.25));
    const zoomValBtn = lbBtn('100%', '当前缩放比例，点击恢复 100%', () => { lbSetScale(1); });
    lbBtn('＋', '放大', () => lbZoomAt(null, 1.25));
    const nativeBtn = lbBtn('原图', '按原始尺寸 100% 显示，超出部分可拖动查看', () => lbSetView(LB.view === 'native' ? null : 'native'));
    const fitBtn = lbBtn('适应', '整图全部可见并尽量放大：能顶满的一边正好贴住窗口边框，不会裁掉画面（小图也会放大到贴边）', () => lbSetView(LB.view === 'long' ? null : 'long'));
    const scrollBtn = lbBtn('长图', '按窗口宽度铺开，上下滚动看整张长图（滚轮到顶/到底才会翻页）', () => lbSetView(LB.view === 'scroll' ? null : 'scroll'));
    lbGroup('播放与查看工具');
    slidePlayBtn = lbBtn('▶ 幻灯片', '按当前筛选结果自动播放；任何手动翻页、缩放或拖动都会暂停', toggleSlideshow);
    const magBtn = lbBtn('放大镜', '局部放大原图；放大镜内滚轮只调镜头倍率，不影响整图缩放', toggleMagnifier);
    fullscreenBtn = lbBtn('全屏', '进入浏览器真正的全屏模式；Esc 退出全屏，再 Esc 关闭大图', toggleFullscreen);
    lbGroup('文件与来源');
    const lbDl = lbBtn('下载原图', '下载未叠加旋转翻转效果的原始图片', () => { if (LB.item) downloadItems([LB.item]); });
    lbBtn('下载效果', '下载当前旋转和翻转后的完整 PNG；不包含窗口缩放和平移裁剪', downloadCurrentEffect);
    lbBtn('收藏/备注', '未收藏时加入收藏；已收藏时编辑备注或移除', () => { if (!LB.item) return; if (findFavorite(LB.item)) showFavoriteNote(LB.item); else toggleFavorite(LB.item); });
    lbBtn('以图搜图', '只有点击具体搜索引擎后才打开第三方页面', showSearchMenu);
    lbBtn('定位原图', '关闭瀑布流并滚动到原网页对应图片', () => { if (LB.item) locateItem(LB.item); });
    lbBtn('新标签打开', '在新标签页中打开原图', () => { if (LB.item) window.open(LB.item.url, '_blank'); });
    lbBtn('复制地址', '复制图片地址', () => { if (LB.item) copyText(LB.item.url); });
    lbBtn('复制图片', '复制图片到剪贴板', () => { if (LB.item) copyImage(LB.item); });
    lbButtonParent = lbToolbar;
    const lbClose = lbBtn('✕ 关闭', '关闭大图查看', closeLightbox);
    lbClose.classList.add('wfv-primary');

    // ---- 幻灯片、放大镜、全屏与当前效果下载 ----
    const slidePlay = { on: false, timer: 0 };
    function pauseSlideshow() {
        clearTimeout(slidePlay.timer); slidePlay.timer = 0;
        if (!slidePlay.on) return;
        slidePlay.on = false;
        if (slidePlayBtn) { slidePlayBtn.textContent = '▶ 幻灯片'; slidePlayBtn.classList.remove('wfv-on'); }
    }
    function scheduleSlide() {
        clearTimeout(slidePlay.timer); slidePlay.timer = 0;
        if (!slidePlay.on || !LB.item || (cfg.slideWait && !LB.loaded)) return;
        slidePlay.timer = setTimeout(() => {
            if (!slidePlay.on) return;
            const total = S.visible.length;
            if (total < 2) { pauseSlideshow(); return; }
            let next;
            if (cfg.slideOrder === 'random') {
                do { next = Math.floor(Math.random() * total); } while (next === LB.idx);
            } else {
                const d = cfg.slideOrder === 'reverse' ? -1 : 1;
                next = LB.idx + d;
                if (next < 0 || next >= total) { pauseSlideshow(); toast('幻灯片播放完毕'); return; }
            }
            openLightbox(S.visible[next], true);
        }, Math.max(1, cfg.slideGap) * 1000);
    }
    function toggleSlideshow() {
        if (slidePlay.on) { pauseSlideshow(); return; }
        if (!LB.item || S.visible.length < 2) return toast('至少需要两张可播放的图片');
        slidePlay.on = true;
        slidePlayBtn.textContent = '❚❚ 暂停'; slidePlayBtn.classList.add('wfv-on');
        scheduleSlide();
    }

    let lastMagEvent = null;
    function toggleMagnifier() {
        LB.mag = !LB.mag;
        magBtn.classList.toggle('wfv-on', LB.mag);
        magGlass.classList.toggle('wfv-show', LB.mag && !!lastMagEvent);
        if (LB.mag) {
            if (LB.view === 'scroll') lbSetView(null);
            refreshMagnifier();
        } else magGlass.classList.remove('wfv-show');
    }
    function refreshMagnifier(e) {
        if (e) lastMagEvent = e;
        if (!LB.mag || !lastMagEvent || !lbImg.naturalWidth || LB.view === 'scroll') { magGlass.classList.remove('wfv-show'); return; }
        const ev = lastMagEvent;
        const wr = stageWrap.getBoundingClientRect();
        const px = ev.clientX - wr.left;
        const py = ev.clientY - wr.top;
        let local;
        try {
            const matrix = new DOMMatrix(getComputedStyle(stage).transform === 'none' ? undefined : getComputedStyle(stage).transform);
            const point = matrix.inverse().transformPoint(new DOMPoint(px - stage.offsetLeft, py - stage.offsetTop));
            local = { x: point.x, y: point.y };
        } catch (err) { magGlass.classList.remove('wfv-show'); return; }
        const n = lbNatural();
        if (local.x < 0 || local.y < 0 || local.x > n.w || local.y > n.h) { magGlass.classList.remove('wfv-show'); return; }
        const radius = cfg.magRadius;
        const scale = LB.magScale || cfg.magScale;
        const diameter = radius * 2;
        magGlass.style.width = diameter + 'px'; magGlass.style.height = diameter + 'px';
        magGlass.style.left = (px - radius) + 'px'; magGlass.style.top = (py - radius) + 'px';
        magGlass.style.backgroundImage = `url("${String(lbImg.src).replace(/"/g, '%22')}")`;
        magGlass.style.backgroundSize = `${n.w * scale}px ${n.h * scale}px`;
        magGlass.style.backgroundPosition = `${-(local.x * scale - radius)}px ${-(local.y * scale - radius)}px`;
        magGlass.classList.add('wfv-show');
    }
    stageWrap.addEventListener('pointermove', (e) => { if (LB.mag) refreshMagnifier(e); });
    stageWrap.addEventListener('pointerleave', () => { if (LB.mag) magGlass.classList.remove('wfv-show'); });

    async function toggleFullscreen() {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else if (root.requestFullscreen) await root.requestFullscreen();
            else toast('当前浏览器不支持全屏 API');
        } catch (e) { toast('浏览器未允许全屏，请再点一次'); }
    }
    document.addEventListener('fullscreenchange', () => {
        if (fullscreenBtn) {
            const on = !!document.fullscreenElement;
            fullscreenBtn.textContent = on ? '退出全屏' : '全屏';
            fullscreenBtn.classList.toggle('wfv-on', on);
        }
        queueExitBlock();
        if (lightbox.classList.contains('wfv-show')) { applyStripLayout(); lbReset(); lbApply(); }
    });

    function preloadAround(idx) {
        const count = cfg.preRead || 0;
        if (!count) return;
        for (let d = -count; d <= count; d++) {
            if (!d) continue;
            const item = S.visible[idx + d];
            if (!item || item.preloaded) continue;
            item.preloaded = true;
            const img = new Image();
            img.referrerPolicy = 'no-referrer';
            img.src = item.url;
        }
    }
    async function downloadCurrentEffect() {
        if (!LB.item) return;
        toast('正在生成旋转/翻转后的 PNG…');
        let loaded;
        try {
            loaded = await loadCanvasImage(LB.item);
            const img = loaded.img;
            const quarter = ((LB.rot % 180) + 180) % 180 !== 0;
            const canvas = document.createElement('canvas');
            canvas.width = quarter ? img.naturalHeight : img.naturalWidth;
            canvas.height = quarter ? img.naturalWidth : img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.translate(canvas.width / 2, canvas.height / 2);
            ctx.rotate(LB.rot * Math.PI / 180);
            ctx.scale(LB.fh ? -1 : 1, LB.fv ? -1 : 1);
            ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (!blob) throw new Error('浏览器未能生成 PNG');
            const base = filenameOf(LB.item, 0, 'png').replace(/\.[^.]+$/, '');
            saveBlob(blob, base + '-效果.png');
            toast('已下载当前旋转/翻转效果');
        } catch (e) { toast('效果导出失败：' + (e.message || '图片无法读取')); }
        finally { if (loaded && loaded.objectUrl) URL.revokeObjectURL(loaded.objectUrl); }
    }
    function showSearchMenu(e) {
        if (!LB.item) return;
        const u = encodeURIComponent(LB.item.url);
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(r.left, r.top - 4, [
            ['Google 智能镜头', () => window.open('https://lens.google.com/uploadbyurl?url=' + u, '_blank', 'noopener')],
            ['Bing 以图搜图', () => window.open('https://www.bing.com/images/searchbyimage/upload?cbir=sbi&imgurl=' + u, '_blank', 'noopener')],
            ['SauceNAO（插画）', () => window.open('https://saucenao.com/search.php?url=' + u, '_blank', 'noopener')],
            ['Yandex 图片', () => window.open('https://yandex.com/images/search?rpt=imageview&url=' + u, '_blank', 'noopener')],
        ]);
    }
    lbRetryBtn.addEventListener('click', () => { if (LB.item) loadLightboxImage(LB.item, true); });
    lbOpenFailedBtn.addEventListener('click', () => { if (LB.item) window.open(LB.item.url, '_blank'); });

    function lbNatural() {
        const it = LB.item;
        return { w: lbImg.naturalWidth || (it && it.w) || 1, h: lbImg.naturalHeight || (it && it.h) || 1 };
    }

    function lbFitScale() {
        const n = lbNatural();
        const pad = 40;
        const sw = stageWrap.clientWidth || window.innerWidth;
        const sh = stageWrap.clientHeight || window.innerHeight - 120;
        if (!n.w || !n.h) return 1;
        const rot90 = ((LB.rot % 180) + 180) % 180 !== 0;
        const w = rot90 ? n.h : n.w;
        const h = rot90 ? n.w : n.h;
        return Math.min((sw - pad) / w, (sh - pad) / h, 1);
    }

    // 适应窗口：整图必须全部可见，能顶满的一边正好贴着窗口边框。
    // 比窗口更狭长的图，贴边的那一边就是它的长边；接近正方形、窗口又很扁时，
    // 长边顶满必然会把另一边裁掉，所以这里优先保证“不裁画面”。
    function lbLongScale() {
        const n = lbNatural();
        const sw = stageWrap.clientWidth || window.innerWidth;
        const sh = stageWrap.clientHeight || window.innerHeight - 120;
        if (!n.w || !n.h) return 1;
        const rot90 = ((LB.rot % 180) + 180) % 180 !== 0;
        const w = rot90 ? n.h : n.w;
        const h = rot90 ? n.w : n.h;
        return Math.min(sw / w, sh / h);
    }

    function lbViewScale() {
        if (LB.view === 'long') return lbLongScale();
        if (LB.view === 'native') return 1;
        return lbFitScale();
    }

    function isLongPic(item) {
        return !!(item && item.w && item.h && item.h > item.w * 2.2);
    }

    // 长图模式下按窗口宽度铺开后，是否真的会超出一屏（不超就没必要切成滚动模式）
    function longNeedsScroll(item) {
        if (!isLongPic(item)) return false;
        const sw = Math.max(120, stageWrap.clientWidth - 40);
        const w = Math.min(item.w, sw);
        const h = Math.round((item.h * w) / item.w);
        return h > stageWrap.clientHeight + 8;
    }

    function syncViewBtns() {
        fitBtn.classList.toggle('wfv-on', LB.view === 'long');
        nativeBtn.classList.toggle('wfv-on', LB.view === 'native');
        scrollBtn.classList.toggle('wfv-on', LB.view === 'scroll');
        scrollBtn.hidden = !longNeedsScroll(LB.item); // 只有明显偏长、且铺开后确实超出一屏的图才出现
    }

    // 切换显示模式；null 回到默认的完整显示
    function lbSetView(v) {
        if (v === 'scroll' && LB.mag) {
            LB.mag = false;
            magBtn.classList.remove('wfv-on');
            magGlass.classList.remove('wfv-show');
        }
        LB.view = v;
        LB.rot = 0;
        LB.fh = false;
        LB.fv = false;
        LB.scale = lbViewScale();
        const n = lbNatural();
        LB.x = (stageWrap.clientWidth - n.w * LB.scale) / 2;
        LB.y = (stageWrap.clientHeight - n.h * LB.scale) / 2;
        syncViewBtns();
        lbApply();
    }

    function lbReset() {
        LB.rot = 0;
        LB.fh = false;
        LB.fv = false;
        LB.scale = lbViewScale();
        LB.x = (stageWrap.clientWidth - lbNatural().w * LB.scale) / 2;
        LB.y = (stageWrap.clientHeight - lbNatural().h * LB.scale) / 2;
        syncViewBtns();
    }

    function lbApply() {
        const n = lbNatural();
        if (LB.view === 'scroll') {
            // 长图模式：按窗口宽度铺开，纵向滚动，不做缩放/平移
            const sw = Math.max(120, stageWrap.clientWidth - 40);
            const w = Math.min(n.w, sw);
            stageWrap.style.overflowY = 'auto';
            stageWrap.style.overflowX = 'hidden';
            stage.style.transform = 'none';
            stage.style.margin = '0 auto';
            stage.style.width = w + 'px';
            stage.style.height = Math.round((n.h * w) / n.w) + 'px';
            lbImg.style.width = '100%';
            lbImg.style.height = 'auto';
            zoomValBtn.textContent = '长图';
            if (LB.item) lbInfo.textContent = infoText(LB.item);
            return;
        }
        stageWrap.style.overflow = 'hidden';
        stageWrap.style.overflowY = '';
        stageWrap.style.overflowX = '';
        stage.style.margin = '';
        stage.style.width = '';
        stage.style.height = '';
        // 旋转与翻转绕图片中心进行，缩放与平移仍以左上角为原点（保持缩放锚点计算不变）
        stage.style.transform = `translate(${LB.x}px, ${LB.y}px) scale(${LB.scale}) translate(${n.w / 2}px, ${n.h / 2}px) rotate(${LB.rot}deg) scale(${LB.fh ? -1 : 1}, ${LB.fv ? -1 : 1}) translate(${-n.w / 2}px, ${-n.h / 2}px)`;
        lbImg.style.width = n.w + 'px';
        lbImg.style.height = n.h + 'px';
        const pct = Math.round(LB.scale * 100);
        zoomValBtn.textContent = pct + '%';
        if (LB.item) lbInfo.textContent = infoText(LB.item);
    }

    function infoText(item) {
        const bits = [`${LB.idx + 1} / ${S.visible.length}`, `${item.w}×${item.h}`, extFromUrl(item.url).toUpperCase()];
        if (item.bytes) bits.push(fmtBytes(item.bytes));
        return bits.join('   ');
    }

    // 文件大小：先 HEAD，失败再用 Range 只取 1 字节读 Content-Range
    async function probeSize(item) {
        if (!item || item.bytes) return;
        const grab = async (opt) => {
            const r = await fetch(item.url, Object.assign({ referrerPolicy: 'no-referrer', credentials: 'omit' }, opt));
            const cr = r.headers.get('content-range') || '';
            const cl = r.headers.get('content-length') || '';
            let n = 0;
            if (/\/(\d+)\s*$/.test(cr)) n = Number(cr.split('/').pop());
            else if (cl) n = Number(cl);
            if (opt.method !== 'HEAD') { try { r.body && r.body.cancel(); } catch (e) {} }
            return n;
        };
        for (const opt of [{ method: 'HEAD' }, { headers: { Range: 'bytes=0-0' } }]) {
            try {
                const n = await grab(opt);
                if (n > 0) {
                    item.bytes = n;
                    if (LB.item === item) updateNavText();
                    return;
                }
            } catch (e) {}
        }
    }

    // cx/cy：缩放锚点相对舞台区域左上角的位置（不传则以区域中心为锚点）
    function lbSetScale(s, cx, cy) {
        if (LB.view) { LB.view = null; syncViewBtns(); }
        const n = lbNatural();
        const minS = Math.min(0.05, lbFitScale() / 4);
        s = clamp(s, minS, 20);
        cx = cx == null ? stageWrap.clientWidth / 2 : cx;
        cy = cy == null ? stageWrap.clientHeight / 2 : cy;
        const k = s / LB.scale;
        LB.x = cx - (cx - LB.x) * k;
        LB.y = cy - (cy - LB.y) * k;
        LB.scale = s;
        lbApply();
    }

    function lbZoomAt(e, factor) {
        const r = stageWrap.getBoundingClientRect();
        lbSetScale(LB.scale * factor, e ? e.clientX - r.left : null, e ? e.clientY - r.top : null);
    }

    function openLightbox(item, fromSlide) {
        if (!fromSlide) pauseSlideshow();
        exitBlock.hidden = true;
        const idx = S.visible.indexOf(item);
        if (idx === -1) return;
        LB.item = item;
        LB.idx = idx;
        lightbox.classList.add('wfv-show'); // 先显示，才能按实际区域尺寸计算居中位置
        stripUserScroll = false;
        applyStripLayout();
        rebuildStrip();
        loadLightboxImage(item);
        updateNav();
        probeSize(item);
        preloadAround(idx);
    }

    function loadLightboxImage(item, force) {
        // 换图：新图不需要滚动时退出长图模式；长图滚动位置回到顶部
        if (LB.view === 'scroll' && !longNeedsScroll(item)) LB.view = null;
        LB.loaded = false;
        lbError.hidden = true;
        stageWrap.scrollTop = 0;
        stage.classList.add('wfv-loading');
        const done = () => {
            if (LB.item !== item) return;
            LB.loaded = true;
            lbError.hidden = true;
            stage.classList.remove('wfv-loading');
            lbReset();
            lbApply();
            refreshMagnifier();
            scheduleSlide();
        };
        lbImg.onload = done;
        lbImg.onerror = () => {
            if (LB.item !== item) return;
            if (lbImg.referrerPolicy !== 'no-referrer') {
                lbImg.referrerPolicy = 'no-referrer';
                lbImg.src = item.url;
                return;
            }
            LB.loaded = false;
            stage.classList.remove('wfv-loading');
            lbError.hidden = false;
            pauseSlideshow();
            toast('图片加载失败，可在大图中央重试');
        };
        lbImg.referrerPolicy = '';
        if (force) lbImg.src = '';
        lbImg.src = item.url;
        if (lbImg.complete && lbImg.naturalWidth) done();
    }

    function updateNavText() {
        prevBtn.disabled = S.visible.length < 2;
        nextBtn.disabled = S.visible.length < 2;
        if (!LB.item) return;
        lbInfo.textContent = infoText(LB.item);
    }
    function updateNav() {
        updateNavText();
        if (lightbox.classList.contains('wfv-show')) scheduleStrip();
    }

    function closeLightbox() {
        pauseSlideshow();
        exitBlock.hidden = false;
        lightbox.classList.remove('wfv-show');
        lbError.hidden = true;
        magGlass.classList.remove('wfv-show');
        LB.item = null;
        LB.loaded = false;
        lastMagEvent = null;
    }

    function lbStep(d) {
        if (!S.visible.length) return;
        LB.idx = (LB.idx + d + S.visible.length) % S.visible.length;
        openLightbox(S.visible[LB.idx]);
    }
    prevBtn.addEventListener('click', () => lbStep(-1));
    nextBtn.addEventListener('click', () => lbStep(1));

    stageWrap.addEventListener('wheel', (e) => {
        if (LB.view === 'scroll') return; // 长图模式：滚轮直接滚这张长图
        e.preventDefault();
        e.stopPropagation();
        pauseSlideshow();
        if (LB.mag) {
            const n = wheelNotches(e);
            if (!n) return;
            LB.magScale = clamp(Math.round(((LB.magScale || cfg.magScale) + n * 0.25) * 4) / 4, 1.5, 8);
            cfg.magScale = LB.magScale;
            saveCfg();
            refreshMagnifier(e);
            return;
        }
        const factor = Math.pow(1.0015, -e.deltaY);
        lbZoomAt(e, factor);
    }, { passive: false });

    stageWrap.addEventListener('pointerdown', (e) => {
        if (LB.view === 'scroll' || LB.mag) return; // 长图滚动与局部放大时不抢拖动
        if (e.button !== 0) return;
        pauseSlideshow();
        if (!stage.contains(e.target)) return; // 点在空白处：不拖动，交给点击关闭处理
        LB.moved = false;
        stage.setPointerCapture(e.pointerId);
        stage.classList.add('wfv-dragging');
        const sx = e.clientX;
        const sy = e.clientY;
        const ox = LB.x;
        const oy = LB.y;
        const move = (ev) => {
            const dx = ev.clientX - sx;
            const dy = ev.clientY - sy;
            if (Math.abs(dx) + Math.abs(dy) > 3) LB.moved = true;
            LB.x = ox + dx;
            LB.y = oy + dy;
            lbApply();
        };
        const up = () => {
            stage.classList.remove('wfv-dragging');
            stage.removeEventListener('pointermove', move);
            stage.removeEventListener('pointerup', up);
            stage.removeEventListener('pointercancel', up);
        };
        stage.addEventListener('pointermove', move);
        stage.addEventListener('pointerup', up);
        stage.addEventListener('pointercancel', up);
    });
    stage.addEventListener('dblclick', () => lbSetView(LB.view === 'native' ? null : 'native'));
    stageWrap.addEventListener('click', (e) => {
        if (LB.moved) return;
        if (!stage.contains(e.target) && !e.target.closest('.wfv-lb-nav')) closeLightbox();
    });

    // ---- 设置面板 ----
    const settings = el('div', 'wfv-settings');
    const settingsBox = el('div', 'wfv-settings-box');

    // 设置只有一扇门：常规 / 看图 / 下载 / 站点规则，避免顶栏按钮堆叠
    const setHead = el('div', 'wfv-set-head');
    setHead.appendChild(el('h3', null, '一流看图 · 设置'));
    const setTabs = el('div', 'wfv-set-tabs');
    const tabGeneral = el('button', 'wfv-set-tab wfv-on', '常规');
    const tabView = el('button', 'wfv-set-tab', '看图');
    const tabDownload = el('button', 'wfv-set-tab', '下载');
    const tabRules = el('button', 'wfv-set-tab');
    tabRules.appendChild(document.createTextNode('站点规则'));
    const rulesBadge = el('b', 'wfv-set-badge', String(rules.length));
    rulesBadge.title = '本站命中的站点规则数量';
    tabRules.appendChild(rulesBadge);
    rulesCountEl = rulesBadge;
    setTabs.append(tabGeneral, tabView, tabDownload, tabRules);
    setHead.appendChild(setTabs);
    settingsBox.appendChild(setHead);

    const pageGeneral = el('div', 'wfv-set-page');
    const pageView = el('div', 'wfv-set-page');
    const pageDownload = el('div', 'wfv-set-page');
    const pageRules = el('div', 'wfv-set-page');
    pageView.hidden = true;
    pageDownload.hidden = true;
    pageRules.hidden = true;
    settingsBox.append(pageGeneral, pageView, pageDownload, pageRules);

    settings.append(settingsBox);
    document.documentElement.appendChild(settings);

    let setTarget = pageGeneral; // addRow 往哪个页面里加
    function showSetTab(kind) {
        const tabs = { general: tabGeneral, view: tabView, download: tabDownload, rules: tabRules };
        const pages = { general: pageGeneral, view: pageView, download: pageDownload, rules: pageRules };
        Object.keys(pages).forEach((k) => {
            pages[k].hidden = k !== kind;
            tabs[k].classList.toggle('wfv-on', k === kind);
        });
        settingsBox.scrollTop = 0;
    }
    tabGeneral.addEventListener('click', () => showSetTab('general'));
    tabView.addEventListener('click', () => showSetTab('view'));
    tabDownload.addEventListener('click', () => showSetTab('download'));
    tabRules.addEventListener('click', () => showSetTab('rules'));

    function addRow(label, control, tip) {
        const row = el('div', 'wfv-settings-row');
        const l = el('label');
        l.appendChild(document.createTextNode(label));
        if (tip) l.appendChild(el('small', null, tip));
        row.append(l, control);
        setTarget.appendChild(row);
        return row;
    }

    setTarget = pageGeneral;
    const minVal = el('b', null, cfg.minBtnSize + 'px');
    const minCtl = el('div', 'wfv-ctl');
    const minSlider = makeSlider({
        min: 40, max: 300, step: 10, wheelStep: 10, value: cfg.minBtnSize, def: DEFAULTS.minBtnSize, title: '悬浮按钮最小显示尺寸', format: (v) => v + 'px',
        onChange: (v) => { cfg.minBtnSize = v; minVal.textContent = v + 'px'; saveCfg(); },
    });
    minCtl.append(minSlider.root, minVal);
    addRow('悬浮按钮触发尺寸', minCtl, '图片在页面上的显示宽高都小于该值时不显示“查看”按钮；上限随本页最大图片实时扩展');

    const pageVal = el('b', null, cfg.maxPages + ' 页');
    const pageCtl = el('div', 'wfv-ctl');
    const pageSlider = makeSlider({
        min: 0, max: 20, step: 1, wheelStep: 1, value: cfg.maxPages, def: DEFAULTS.maxPages, title: '自动翻页最多抓取页数', format: (v) => v + ' 页',
        onChange: (v) => { cfg.maxPages = v; pageVal.textContent = v + ' 页'; saveCfg(); },
    });
    pageCtl.append(pageSlider.root, pageVal);
    addRow('自动翻页上限', pageCtl, '滚到底部时最多再抓取几页，0 表示不自动翻页');

    // 滑块上限与页面实际数据实时匹配
    function updateSettingRanges() {
        if (typeof minSlider === 'undefined') return;
        const disp = Math.ceil((S.maxDisp || 0) / 10) * 10;
        minSlider.setRange(40, Math.max(300, disp));
    }

    // ---- 站点规则：本站命中清单 + 自定义 JSON ----
    setTarget = pageRules;
    addRow('内置站点规则（Picviewer 规则库）', makeSwitch(cfg.siteRules, (v) => { cfg.siteRules = v; saveCfg(); initRules(); renderRules(); }), '整包开关；下面可以只停用本站的某几条，或者自己写规则，自定义规则优先');
    const rulePanel = el('div', 'wfv-rules');
    rulePanel.appendChild(el('div', 'wfv-rules-title', '站点规则（本页域名）'));
    const ruleChips = el('div', 'wfv-rules-chips');
    const ruleTip = el('div', 'wfv-rules-tip');
    const ruleTA = el('textarea', 'wfv-rules-ta');
    ruleTA.spellcheck = false;
    ruleTA.value = JSON.stringify(cfg.customRules || [], null, 2);
    ruleTA.placeholder = '[{ "name": "示例", "url": "^https?://example\\.com/", "r": "/thumb/i", "s": "large" }]';
    const ruleBtns = el('div', 'wfv-rules-btns');
    const saveRuleBtn = el('button', 'wfv-btn wfv-primary', '保存并试跑');
    const newRuleBtn = el('button', 'wfv-btn', '从本页新建');
    const importRuleBtn = el('button', 'wfv-btn', '导入');
    const exportRuleBtn = el('button', 'wfv-btn', '导出');
    const ruleMsg = el('div', 'wfv-rules-msg');
    ruleBtns.append(saveRuleBtn, newRuleBtn, importRuleBtn, exportRuleBtn);
    rulePanel.append(ruleChips, ruleTip, ruleTA, ruleBtns, ruleMsg);
    pageRules.appendChild(rulePanel);

    const fileIn = document.createElement('input');
    fileIn.type = 'file';
    fileIn.accept = '.json,application/json';
    fileIn.style.display = 'none';
    pageRules.appendChild(fileIn);

    // 规则区之后的行都回到“常规”页
    setTarget = pageGeneral;

    function renderRules() {
        ruleChips.innerHTML = '';
        const off = ruleOffList();
        const list = siteRuleList();
        const customNames = customRuleList().map((r) => r.name);
        if (!list.length) ruleChips.appendChild(el('span', 'wfv-rules-empty', '本站没有命中任何规则'));
        list.forEach((r) => {
            const on = off.indexOf(r.name) === -1;
            const chip = el('label', 'wfv-rules-chip' + (on ? '' : ' wfv-off'));
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = on;
            cb.addEventListener('change', () => {
                const host = location.host;
                const cur = (cfg.ruleOff[host] || []).slice();
                const i = cur.indexOf(r.name);
                if (cb.checked) { if (i !== -1) cur.splice(i, 1); }
                else if (i === -1) cur.push(r.name);
                cfg.ruleOff[host] = cur;
                saveCfg();
                initRules();
                renderRules();
                ruleMsg.textContent = '已' + (cb.checked ? '启用' : '停用') + '「' + r.name + '」，重新打开瀑布流生效';
            });
            chip.append(cb, document.createTextNode(r.name + (customNames.indexOf(r.name) !== -1 ? ' ·自定义' : '')));
            ruleChips.appendChild(chip);
        });
        const builtin = typeof siteInfo !== 'undefined' && Array.isArray(siteInfo) ? siteInfo.length : 0;
        ruleTip.textContent = '内置 ' + (cfg.siteRules ? builtin + ' 条' : '已关闭') + ' · 本站命中 ' + rules.length + ' 条'
            + (off.length ? ' · 本站停用 ' + off.length + ' 条' : '')
            + ' · 取消勾选只对本站生效；自定义规则排在内置前面';
    }

    saveRuleBtn.addEventListener('click', () => {
        let arr;
        try { arr = JSON.parse(ruleTA.value || '[]'); } catch (e) { ruleMsg.textContent = 'JSON 有误：' + e.message; return; }
        if (!Array.isArray(arr)) { ruleMsg.textContent = '最外层要是一个数组：[ { … }, { … } ]'; return; }
        cfg.customRules = arr;
        saveCfg();
        initRules();
        renderRules();
        ruleTA.value = JSON.stringify(arr, null, 2);
        const imgs = Array.prototype.filter.call(document.images, (n) => n.getBoundingClientRect().width > 40).slice(0, 3);
        ruleMsg.innerHTML = '';
        ruleMsg.appendChild(el('div', null, '本站命中 ' + rules.length + ' 条；试跑本页前 ' + imgs.length + ' 张图：'));
        if (!imgs.length) ruleMsg.appendChild(el('div', 'wfv-rules-line', '（本页没有可试跑的图片）'));
        imgs.forEach((n) => {
            let res = null;
            try { res = resolveNode(n); } catch (e) { res = null; }
            const src = String(n.currentSrc || n.src || '');
            const short = (u) => String(u).split('?')[0].split('/').slice(-1)[0];
            if (!res || !res.urls || !res.urls.length) ruleMsg.appendChild(el('div', 'wfv-rules-line', '✗ ' + short(src) + ' → 未命中'));
            else {
                const u = res.urls[0];
                const same = String(u).split('?')[0] === src.split('?')[0];
                ruleMsg.appendChild(el('div', 'wfv-rules-line', (same ? '· ' : '✓ ') + short(src) + ' → ' + String(u).split('?')[0].slice(-46)));
            }
        });
        ruleMsg.appendChild(el('div', null, '（重新打开瀑布流后生效）'));
    });

    newRuleBtn.addEventListener('click', () => {
        let arr = [];
        try { arr = JSON.parse(ruleTA.value || '[]'); } catch (e) { arr = []; }
        if (!Array.isArray(arr)) arr = [];
        const host = location.host;
        arr.push({
            name: host.replace(/^www\./, ''),
            url: '^https?://' + host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/',
            src: '',
            r: '',
            s: '',
        });
        ruleTA.value = JSON.stringify(arr, null, 2);
        ruleMsg.textContent = '已加一条骨架：把 src（图片地址正则，可留空）、r（要替换的部分）、s（替换成什么）填好，再点“保存并试跑”';
    });

    importRuleBtn.addEventListener('click', () => fileIn.click());
    fileIn.addEventListener('change', () => {
        const f = fileIn.files && fileIn.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => { ruleTA.value = String(rd.result || ''); ruleMsg.textContent = '已读入文件，点“保存并试跑”才会生效'; };
        rd.readAsText(f);
        fileIn.value = '';
    });

    exportRuleBtn.addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(cfg.customRules || [], null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '瀑布流规则-' + location.hostname + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        toast('已导出 ' + (cfg.customRules || []).length + ' 条自定义规则');
    });
    setTarget = pageGeneral;
    addRow('收集背景图片', makeSwitch(cfg.bgImages, (v) => { cfg.bgImages = v; saveCfg(); }), '把 CSS 背景图也纳入瀑布流');
    addRow('点击空白处关闭瀑布流', makeSwitch(cfg.blankClose, (v) => { cfg.blankClose = v; saveCfg(); }), '关闭后只能通过右上角 ✕ 关闭；在空白处拖动框选不受影响');
    addRow('网页横向滚动条用滚轮滚动', makeSwitch(cfg.pageHWheel, (v) => { cfg.pageHWheel = v; saveCfg(); }), '鼠标放在只能横向滚动的区域上，滚轮直接横向滚动');

    { const probeVal = el('b', null, '把鼠标放这一行上滚一下');
      const probe = el('div', 'wfv-ctl');
      probe.appendChild(probeVal);
      let pt = 0;
      probe.addEventListener('wheel', (e) => {
          const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
          const d = Math.round((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * k);
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const gap = pt ? Math.round(now - pt) : 0;
          pt = now;
          const big = Math.abs(d) >= 12;
          probeVal.textContent = '一格 ' + d + 'px · 间隔 ' + gap + 'ms → ' + (big ? '跳 1 档' : '碎步，累计 40px 跳 1 档');
      }, { passive: true });
      addRow('滚轮诊断', probe, '鼠标移到这一行上滚一下，就能看到你这只鼠标“一格”到底多少像素、两格间隔多久，方便对判断手感'); }

    // ---- 下载与命名 ----
    setTarget = pageDownload;
    const NAME_MODES = [['name', '原始文件名'], ['desc', '描述优先'], ['descName', '描述 + 原名'], ['nameDesc', '原名 + 描述']];
    const nameBtn = el('button', 'wfv-btn');
    const nameLabel = () => {
        const hit = NAME_MODES.find((m) => m[0] === cfg.fileNaming) || NAME_MODES[0];
        nameBtn.textContent = '命名：' + hit[1];
    };
    nameLabel();
    nameBtn.addEventListener('click', () => {
        const i = NAME_MODES.findIndex((m) => m[0] === cfg.fileNaming);
        cfg.fileNaming = NAME_MODES[(i + 1) % NAME_MODES.length][0];
        saveCfg();
        nameLabel();
    });
    addRow('下载文件命名', nameBtn, '点一下换一种：原始文件名 / 描述优先 / 描述 + 原名 / 原名 + 描述。描述取图片的 alt 或 title；站点规则里写了 saveName 模板时以规则为准');

    addRow('文件名前加网页标题', makeSwitch(cfg.titlePrefix, (v) => { cfg.titlePrefix = v; saveCfg(); }), '批量下载同一站点的图时，靠标题区分来源页面');

    const gapVal = el('b', null, cfg.dlGap + ' ms');
    const gapCtl = el('div', 'wfv-ctl');
    const gapSlider = makeSlider({
        min: 0, max: 2000, step: 50, wheelStep: 50, value: cfg.dlGap, def: DEFAULTS.dlGap, title: '批量下载每张之间的间隔', format: (v) => v + ' ms',
        onChange: (v) => { cfg.dlGap = v; gapVal.textContent = v + ' ms'; saveCfg(); },
    });
    gapCtl.append(gapSlider.root, gapVal);
    addRow('批量下载间隔', gapCtl, '间隔太短浏览器会把连续下载当成弹窗拦截；0 表示不等待');

    const WEBP_MODES = [['', '不转换'], ['jpg', '转 JPG'], ['png', '转 PNG']];
    const webpBtn = el('button', 'wfv-btn');
    const webpLabel = () => {
        const hit = WEBP_MODES.find((m) => m[0] === cfg.webpTo) || WEBP_MODES[0];
        webpBtn.textContent = 'WebP：' + hit[1];
    };
    webpLabel();
    webpBtn.addEventListener('click', () => {
        const i = WEBP_MODES.findIndex((m) => m[0] === cfg.webpTo);
        cfg.webpTo = WEBP_MODES[(i + 1) % WEBP_MODES.length][0];
        saveCfg();
        webpLabel();
    });
    addRow('下载时 WebP 转格式', webpBtn, '很多站只给 WebP；转成 JPG 兼容性最好，转 PNG 保留无损');

    setTarget = pageView;
    addRow('缩略图栏位置', makeSeg([['bottom', '底部'], ['top', '顶部'], ['left', '左侧'], ['right', '右侧']], cfg.stripPos, (v) => { cfg.stripPos = v; saveCfg(); applyStripLayout(); }), '纵向栏同样保持滚轮一格换一张、当前图居中');
    const preVal = el('b', null, cfg.preRead + ' 张');
    const preCtl = el('div', 'wfv-ctl');
    const preSlider = makeSlider({ min: 0, max: 4, step: 1, wheelStep: 1, value: cfg.preRead, def: DEFAULTS.preRead, title: '当前图前后各预读数量', format: (v) => v + ' 张', onChange: (v) => { cfg.preRead = v; preVal.textContent = v + ' 张'; saveCfg(); if (LB.item) preloadAround(LB.idx); } });
    preCtl.append(preSlider.root, preVal);
    addRow('邻图预读', preCtl, '0 为关闭；只预读当前图前后各几张，避免整页原图同时下载');
    const gapSlideVal = el('b', null, cfg.slideGap + ' 秒');
    const gapSlideCtl = el('div', 'wfv-ctl');
    const gapSlideSlider = makeSlider({ min: 1, max: 30, step: 1, wheelStep: 1, value: cfg.slideGap, def: DEFAULTS.slideGap, title: '幻灯片每张停留时间', format: (v) => v + ' 秒', onChange: (v) => { cfg.slideGap = v; gapSlideVal.textContent = v + ' 秒'; saveCfg(); } });
    gapSlideCtl.append(gapSlideSlider.root, gapSlideVal);
    addRow('幻灯片间隔', gapSlideCtl, '播放当前筛选结果；手动操作时自动暂停');
    addRow('幻灯片顺序', makeSeg([['forward', '正序'], ['reverse', '倒序'], ['random', '随机']], cfg.slideOrder, (v) => { cfg.slideOrder = v; saveCfg(); }), '正序/倒序播到末尾自动停止；随机播放不连续重复同一张');
    addRow('载入后再倒计时', makeSwitch(cfg.slideWait, (v) => { cfg.slideWait = v; saveCfg(); }), '开启时等当前图完全载入后才开始计算停留时间');
    const magRVal = el('b', null, cfg.magRadius + 'px');
    const magRCtl = el('div', 'wfv-ctl');
    const magRSlider = makeSlider({ min: 60, max: 200, step: 10, wheelStep: 10, value: cfg.magRadius, def: DEFAULTS.magRadius, title: '放大镜半径', format: (v) => v + 'px', onChange: (v) => { cfg.magRadius = v; magRVal.textContent = v + 'px'; saveCfg(); refreshMagnifier(); } });
    magRCtl.append(magRSlider.root, magRVal);
    addRow('放大镜半径', magRCtl, '鼠标移动时查看局部；滚轮只调镜头倍率，不改变整图缩放');
    const magSVal = el('b', null, cfg.magScale + '×');
    const magSCtl = el('div', 'wfv-ctl');
    const magSSlider = makeSlider({ min: 1.5, max: 8, step: 0.25, wheelStep: 0.25, value: cfg.magScale, def: DEFAULTS.magScale, title: '放大镜默认倍率', format: (v) => v + '×', onChange: (v) => { cfg.magScale = v; magSVal.textContent = v + '×'; saveCfg(); refreshMagnifier(); } });
    magSCtl.append(magSSlider.root, magSVal);
    addRow('放大镜倍率', magSCtl, '每 0.25 倍一档；放大镜内滚轮也按这个步长调节');
    addRow('缩略图上显示尺寸', makeSwitch(cfg.showSize, (v) => { cfg.showSize = v; saveCfg(); root.classList.toggle('wfv-nosize', !v); }), '鼠标悬停缩略图时在底部显示像素尺寸');

    const foot = el('div', 'wfv-settings-foot');
    const resetBtn = el('button', 'wfv-btn', '恢复默认');
    resetBtn.addEventListener('click', () => {
        Object.assign(cfg, DEFAULTS);
        saveCfg();
        location.reload();
    });
    const okBtn = el('button', 'wfv-btn wfv-primary', '完成');
    okBtn.addEventListener('click', () => settings.classList.remove('wfv-show'));
    foot.append(resetBtn, okBtn);
    settingsBox.appendChild(foot);
    settings.addEventListener('click', (e) => { if (e.target === settings) settings.classList.remove('wfv-show'); });
    root.classList.toggle('wfv-nosize', !cfg.showSize);

    gearBtn.addEventListener('click', () => { updateSettingRanges(); renderRules(); showSetTab('general'); settings.classList.add('wfv-show'); });

    // ---- 主视图：收集与筛选 ----
    function makeItem(url, node, page, extra) {
        if (!url || S.map.has(url)) return null;
        if (/^data:,/.test(url)) return null;
        const key = normKey(url);
        const pri = S.norm.get(key);
        if (pri) {
            // 地址不同但很可能是同一张图：先不收录，记为备用地址
            S.dups++;
            (pri.alts || (pri.alts = [])).push(url);
            return null;
        }
        const item = { url, node, page, order: S.items.length, w: 0, h: 0, state: 'pending', xhr: extra && extra.xhr, pageUrl: extra && extra.pageUrl, desc: extra && extra.desc, rule: extra && extra.rule, bytes: 0, tile: null, selected: false, alts: null };
        S.norm.set(key, item);
        S.map.set(url, item);
        S.items.push(item);
        return item;
    }

    function collectFromDoc(doc, page) {
        let nodes = [];
        const galleryRule = doc === document ? rules.find((r) => r.gallery) : null;
        if (galleryRule) {
            try {
                const g = galleryRule.gallery;
                nodes = Array.from(typeof g === 'string' ? $$(g) : g() || []);
            } catch (e) {
                nodes = [];
            }
        } else {
            nodes = $$('img', doc.body || doc);
            if (doc === document && cfg.bgImages) nodes = nodes.concat(bgNodes());
            if (doc.body) {
                $$('a[href]', doc.body).forEach((a) => {
                    if (IMAGE_REG.test(a.getAttribute('href') || '') && !a.querySelector('img')) nodes.push(a);
                });
            }
        }
        const before = S.items.length;
        nodes.forEach((n) => {
            if (inOverlay(n)) return;
            if (doc === document) nodeDisplaySize(n);
            const res = resolveNode(n);
            if (!res) return;
            res.urls.forEach((u, i) => {
                const it = makeItem(u, n, page, { xhr: res.xhr, pageUrl: res.pageUrl, rule: res.rule, desc: i === 0 ? (n.alt || n.title || '') : '' });
                if (it) {
                    if (res.xhr) { it.state = 'xhr'; S.xhrPending++; xhrQueue.push(it); }
                    else scheduleMeasure(it);
                }
            });
        });
        return S.items.length - before;
    }

    function bgNodes() {
        const out = [];
        const all = document.body.querySelectorAll('*');
        const limit = Math.min(all.length, 12000);
        const skip = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, HTML: 1, HEAD: 1, BODY: 1, NOSCRIPT: 1, IFRAME: 1, TEXTAREA: 1, SELECT: 1, OPTION: 1, SVG: 1, PATH: 1 };
        for (let i = 0; i < limit; i++) {
            const n = all[i];
            if (skip[n.nodeName] || inOverlay(n)) continue;
            const w = n.offsetWidth;
            const h = n.offsetHeight;
            if (w < cfg.minBtnSize || h < cfg.minBtnSize) continue;
            let bg = '';
            try {
                bg = getComputedStyle(n).backgroundImage;
            } catch (e) {
                continue;
            }
            if (!bg || bg === 'none' || bg.indexOf('url(') === -1) continue;
            const m = bg.match(/url\(["']?(.*?)["']?\)/);
            if (!m) continue;
            if (getComputedStyle(n).backgroundRepeat.indexOf('repeat') === 0 && !/no-repeat/.test(getComputedStyle(n).backgroundRepeat)) continue;
            n.__wfvBg = m[1].replace(/\\(["'])/g, '$1');
            out.push(n);
        }
        return out;
    }

    // 五项范围同时满足才通过；某一头为空（不限）则不限制
    function inRange(v, lo, hi) {
        if (lo != null && v < lo) return false;
        if (hi != null && v > hi) return false;
        return true;
    }
    function boundPx(key) {
        const r = cfg.f[key];
        if (r == null) return null;
        return key[0] === 'a' ? S.base.w * S.base.h * r : S.base[key[0]] * r;
    }
    function matchLinkFilter(item) {
        const raw = (cfg.urlFilter || '').trim();
        if (!raw) return true;
        const m = raw.match(/^\/(.*)\/([a-z]*)$/i);
        try {
            if (m) return new RegExp(m[1], m[2]).test(item.url);
            return item.url.toLowerCase().indexOf(raw.toLowerCase()) !== -1;
        } catch (e) { return true; }
    }
    function passes(item) {
        if (!item || !item.w || !item.h || !matchLinkFilter(item)) return false;
        if (S.collection) {
            if (cfg.orientation === 'landscape' && item.w <= item.h) return false;
            if (cfg.orientation === 'portrait' && item.w >= item.h) return false;
            return true;
        }
        if (item === S.baseItem) return true;
        const f = cfg.f;
        if (!inRange(item.w, boundPx('wLo'), boundPx('wHi'))) return false;
        if (!inRange(item.h, boundPx('hLo'), boundPx('hHi'))) return false;
        if (!inRange(item.w * item.h, boundPx('aLo'), boundPx('aHi'))) return false;
        if (cfg.orientation === 'landscape' && item.w <= item.h) return false;
        if (cfg.orientation === 'portrait' && item.w >= item.h) return false;
        return true;
    }

    function onMeasured(item) {
        if (!S.open) return;
        if (item.state === 'fail') S.failed++;
        if (S.baseFollow === item) {
            // 内页大图测出尺寸：改用它作为基准
            S.baseFollow = null;
            S.base = { w: item.w, h: item.h, url: item.url };
            S.baseItem = item;
            if (!S.sizeMap.has(item.w + 'x' + item.h)) S.sizeMap.set(item.w + 'x' + item.h, [item]);
            baseEl.innerHTML = '';
            baseEl.append(document.createTextNode('基准 '));
            baseEl.appendChild(el('b', null, `${item.w}×${item.h}`));
            baseEl.title = item.url;
            renderFilter();
            refilter();
            return;
        }
        if (passes(item)) insertVisible(item);
        else S.blocked++;
        if (item.state === 'ok') hashDedupe(item);
        updateStats();
    }

    function visibleSorted(list) {
        if (cfg.sort === 'size') return list.slice().sort((a, b) => b.w * b.h - a.w * a.h || a.order - b.order);
        return list.slice().sort((a, b) => a.order - b.order);
    }

    function insertVisible(item) {
        if (S.visible.indexOf(item) !== -1) return;
        S.visible.push(item);
        S.visible = visibleSorted(S.visible);
        addTile(item);
        updateNav();
    }

    function addTile(item) {
        let t = item.tile;
        if (!t) {
            t = el('div', 'wfv-tile');
            const img = new Image();
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = '';
            img.draggable = false;
            img.addEventListener('load', () => t.classList.remove('wfv-broken'));
            img.addEventListener('error', () => {
                if (!img.dataset.retry) {
                    img.dataset.retry = '1';
                    img.referrerPolicy = 'no-referrer';
                    img.src = item.url + '';
                } else {
                    t.classList.add('wfv-broken');
                }
            });
            img.src = item.url;
            const cb = el('input', 'wfv-check');
            cb.type = 'checkbox';
            cb.title = '选中用于批量下载';
            cb.addEventListener('click', (e) => e.stopPropagation());
            cb.addEventListener('change', () => {
                item.selected = cb.checked;
                t.classList.toggle('wfv-selected', cb.checked);
                updateDlBtn();
            });
            const size = el('div', 'wfv-size', item.w + '×' + item.h);
            const fav = el('button', 'wfv-fav', findFavorite(item) ? '★' : '☆');
            fav.title = findFavorite(item) ? '取消收藏；在收藏库中可编辑备注' : '收藏图片（跨页面保存于本机）';
            fav.addEventListener('pointerdown', (e) => e.stopPropagation());
            fav.addEventListener('click', (e) => {
                e.stopPropagation();
                if (S.collection && findFavorite(item)) showFavoriteNote(item);
                else toggleFavorite(item);
            });
            const note = el('div', 'wfv-note');
            const retry = el('button', 'wfv-retry', '重试');
            retry.addEventListener('pointerdown', (e) => e.stopPropagation());
            retry.addEventListener('click', (e) => {
                e.stopPropagation();
                item.state = 'pending';
                sizeCache.delete(item.url);
                hashCache.delete(item.url);
                t.classList.remove('wfv-broken');
                img.dataset.retry = '';
                img.style.display = '';
                img.src = item.url;
                scheduleMeasure(item);
            });
            item.favBtn = fav;
            item.noteEl = note;
            t.append(img, cb, size, fav, note, retry);
            persistFavorites();
            // 单击/拖拽统一由瀑布流区域的指针逻辑处理，这里不挂 click，避免拖完又弹大图
            t._cb = cb;
            t._item = item;
            item.tile = t;
        }
        S.tiles.set(item, t);
        masonry.appendChild(t);
        requestLayout();
    }

    function removeTile(item) {
        const t = item.tile;
        if (t && t.parentNode) t.parentNode.removeChild(t);
        S.tiles.delete(item);
    }

    function refilter() {
        if (!S.open) return;
        const keep = new Set();
        S.items.forEach((it) => {
            if (it.state === 'ok' && passes(it)) keep.add(it);
        });
        S.visible.forEach((it) => { if (!keep.has(it)) { removeTile(it); it.selected = false; if (it.tile) { it.tile.classList.remove('wfv-selected'); it.tile._cb.checked = false; } } });
        S.visible = visibleSorted(Array.from(keep));
        S.blocked = S.items.filter((it) => (it.state === 'ok' && !keep.has(it)) || it.state === 'fail').length;
        S.visible.forEach((it) => { if (!S.tiles.has(it)) addTile(it); else masonry.appendChild(it.tile); });
        if (LB.item && S.visible.indexOf(LB.item) === -1) closeLightbox();
        else if (LB.item) { LB.idx = S.visible.indexOf(LB.item); updateNav(); }
        updateDlBtn();
        updateStats();
        requestLayout();
    }

    function updateStats() {
        S.pending = S.items.filter((it) => it.state === 'pending' || it.state === 'xhr').length;
        let s = `符合 ${S.visible.length} · 已屏蔽 ${S.blocked}`;
        if (S.dups) s += ` · 重复 ${S.dups}`;
        if (S.pending) s += ` · 检测中 ${S.pending}`;
        if (S.pages) s += ` · 已翻 ${S.pages} 页`;
        statsEl.textContent = s;
        statusEl.textContent = S.visible.length ? '' : (S.pending ? '正在检测图片尺寸…' : (S.collection ? '收藏库为空，或链接/横竖图筛选后没有结果' : '没有符合尺寸范围的图片，试试把“范围”滑块调大'));
        updateDlBtn();
    }

    function updateDlBtn() {
        const n = S.items.filter((it) => it.selected && S.visible.indexOf(it) !== -1).length;
        dlBtn.textContent = `下载选中 (${n})`;
        selAllBtn.textContent = n > 0 && n === S.visible.length ? '取消全选' : '全选';
        // 区间按钮：恰好两张、且在当前顺序里不相邻才出现
        const sel = S.visible.filter((it) => it.selected);
        const far = sel.length === 2 && Math.abs(S.visible.indexOf(sel[0]) - S.visible.indexOf(sel[1])) > 1;
        if (rangeBtn) rangeBtn.classList.toggle('wfv-show', far);
        if (compareBtn) compareBtn.classList.toggle('wfv-show', sel.length === 2);
        if (stitchBtn) stitchBtn.classList.toggle('wfv-show', sel.length >= 2);
        if (clearSelBtn) clearSelBtn.disabled = n === 0;
        queueExitBlock();
    }

    // ---- 瀑布流布局 ----
    let layoutReq = 0;
    function requestLayout() {
        if (layoutReq) return;
        const run = () => {
            if (!layoutReq) return;
            layoutReq = 0;
            layout();
        };
        layoutReq = setTimeout(run, 40);
        try { requestAnimationFrame(() => { if (layoutReq) { clearTimeout(layoutReq); run(); } }); } catch (e) {}
    }

    function layout() {
        const width = wrap.clientWidth - 24;
        if (width <= 0) return;
        const gap = COL_GAP;
        const cols = curCols();
        const cw = (width - gap * (cols - 1)) / cols;
        const heights = new Array(cols).fill(0);
        // 按筛选后的顺序排列；新检测通过的图片是后加入的，这里统一把 DOM 顺序校正
        S.visible.forEach((item, i) => {
            const t = item.tile;
            if (!t) return;
            if (masonry.children[i] !== t) masonry.insertBefore(t, masonry.children[i] || null);
            const ratio = item.w ? item.h / item.w : 0.75;
            const rH = Math.min(cw * ratio, wrap.clientHeight * 2.5);
            let c = 0;
            for (let i = 1; i < cols; i++) if (heights[i] < heights[c]) c = i;
            const x = c * (cw + gap);
            const y = heights[c];
            t.style.width = cw + 'px';
            t.style.height = rH + 'px';
            t.style.transform = `translate(${x}px, ${y}px)`;
            heights[c] += rH + gap;
        });
        masonry.style.width = width + 'px';
        masonry.style.height = Math.max.apply(null, heights) + 'px';
    }

    let resizeTimer = 0;
    window.addEventListener('resize', () => {
        if (!S.open) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { placeExitBlock(); layout(); if (LB.item) { lbReset(); lbApply(); stripScrollToActive(); } }, 80);
    });

    // ---- 滚轮路由 ----
    wrap.addEventListener('wheel', (e) => {
        // 瀑布流区域：滚轮直接滚动瀑布流，不带动底下的网页
        if (e.ctrlKey) return;
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
        wrap.scrollTop += d;
        e.preventDefault();
    }, { passive: false });

    root.addEventListener('wheel', (e) => {
        // 非滑块、非灯箱区域：找到可横向滚动的祖先则横向滚动，否则滚动瀑布流
        if (e.defaultPrevented) return;
        const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
        let n = e.target;
        while (n && n !== root && n !== wrap) {
            if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) {
                n.scrollLeft += d || e.deltaX;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            n = n.parentElement;
        }
        if (lightbox.classList.contains('wfv-show') || settings.classList.contains('wfv-show')) return;
        if (n === wrap) return; // 已由 wrap 处理
        wrap.scrollTop += d;
        e.preventDefault();
        e.stopPropagation();
    }, { passive: false });

    // 页面内的横向滚动条：鼠标放上去滚轮直接横向滚动
    document.addEventListener('wheel', (e) => {
        if (!cfg.pageHWheel || S.open) return;
        if (e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
        if (Math.abs(e.deltaX) > 0) return;
        let n = e.target;
        for (let i = 0; i < 8 && n && n !== document.body && n.nodeType === 1; i++, n = n.parentElement) {
            if (n.scrollWidth > n.clientWidth + 2) {
                const cs = getComputedStyle(n);
                if (/auto|scroll/.test(cs.overflowX) && !/auto|scroll/.test(cs.overflowY)) {
                    n.scrollLeft += e.deltaY;
                    e.preventDefault();
                    return;
                }
            }
        }
    }, { passive: false, capture: false });

    // ---- 打开 / 关闭 ----
    let bodyOverflow = '';
    let htmlOverflow = '';
    function openViewer(base, res) {
        S.open = true;
        S.collection = false;
        titleEl.textContent = '一流看图';
        filterBar.style.display = '';
        pagerBtn.hidden = false;
        linkFilterInput.value = cfg.urlFilter || '';
        linkFilterBar.hidden = !cfg.urlFilter;
        linkState.textContent = cfg.urlFilter ? '已生效' : '';
        S.base = base;
        S.baseItem = null;
        S.baseFollow = null;
        S.items = [];
        S.map.clear();
        S.visible = [];
        S.tiles.clear();
        S.blocked = 0;
        S.failed = 0;
        S.pages = 0;
        S.maxDisp = 0;
        S.noMore = false;
        S.xhrPending = 0;
        S.xhrDone = 0;
        S.visited = new Set([location.href]);
        S.xhrCache.clear();
        S.norm.clear();
        S.sizeMap.clear();
        S.dups = 0;
        S.hashFetch = 0;
        measureQueue.length = 0;
        masonry.innerHTML = '';
        statusEl.textContent = '正在收集图片…';
        baseEl.innerHTML = '';
        baseEl.append(document.createTextNode('基准 '));
        baseEl.appendChild(el('b', null, `${base.w}×${base.h}`));
        baseEl.title = base.url;
        renderFilter();
        pagerBtn.className = 'wfv-btn' + (cfg.autoPager && cfg.maxPages > 0 ? ' wfv-on' : '');
        pagerBtn.textContent = '自动翻页：' + (cfg.autoPager && cfg.maxPages > 0 ? '开' : '关');
        closeLightbox();
        settings.classList.remove('wfv-show');

        htmlOverflow = document.documentElement.style.overflow;
        bodyOverflow = document.body.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        root.classList.add('wfv-show');

        // 基准图本身（若基准指向内页，则交给内页规则展开）
        if (res && res.xhr) {
            const it = makeItem(base.url, res.node, 0, { xhr: res.xhr, pageUrl: res.pageUrl });
            if (it) { it.state = 'xhr'; it.isBase = true; xhrQueue.push(it); }
        } else {
            const baseItem = makeItem(base.url, res ? res.node : null, 0, { desc: '' });
            if (baseItem) {
                baseItem.w = base.w;
                baseItem.h = base.h;
                baseItem.state = 'ok';
                S.baseItem = baseItem;
                insertVisible(baseItem);
                S.sizeMap.set(base.w + 'x' + base.h, [baseItem]);
            }
        }
        // 悬停对象解析出的其余地址（如相册规则返回多张）
        if (res && res.urls) res.urls.slice(1).forEach((u) => { const it = makeItem(u, null, 0); if (it) scheduleMeasure(it); });

        collectFromDoc(document, 0);
        S.nextUrl = findNextUrl(document, location.href);
        updateStats();
        placeExitBlock();
        requestLayout();
        pumpXhr();
        maybeLoadMore();
    }

    function closeViewer() {
        S.open = false;
        S.collection = false;
        closeLightbox();
        root.classList.remove('wfv-show');
        closeCompare();
        closeDialog();
        closeLightbox();
        settings.classList.remove('wfv-show');
        document.documentElement.style.overflow = htmlOverflow;
        document.body.style.overflow = bodyOverflow;
        S.items.length = 0;
        S.visible = [];
        masonry.innerHTML = '';
        S.tiles.clear();
        S.map.clear();
        S.norm.clear();
        S.sizeMap.clear();
        S.dups = 0;
        S.failed = 0;
        S.blocked = 0;
        S.pending = 0;
        S.baseItem = null;
        S.xhrPending = 0;
        S.xhrDone = 0;
        measureQueue.length = 0;
        xhrQueue.length = 0;
    }

    // ---- 右键菜单 ----
    const menu = el('div', 'wfv-menu');
    root.appendChild(menu);
    function closeMenu() {
        menu.classList.remove('wfv-show');
    }
    function openMenu(x, y, entries) {
        menu.innerHTML = '';
        entries.forEach(([label, fn]) => {
            const it = el('div', 'wfv-menu-item', label);
            it.addEventListener('click', () => {
                closeMenu();
                fn();
            });
            menu.appendChild(it);
        });
        menu.classList.add('wfv-show');
        const mw = menu.offsetWidth;
        const mh = menu.offsetHeight;
        menu.style.left = clamp(x, 8, window.innerWidth - mw - 8) + 'px';
        menu.style.top = clamp(y, 8, window.innerHeight - mh - 8) + 'px';
    }
    const imageEntries = (item, extra) => {
        const list = extra || [];
        list.push(
            ['下载这张', () => downloadItems([item])],
            ['新标签页打开原图', () => window.open(item.url, '_blank')],
            ['复制图片地址', () => copyText(item.url)],
            ['复制图片', () => copyImage(item)]
        );
        return list;
    };
    root.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        closeMenu();
        if (lightbox.classList.contains('wfv-show')) {
            if (!LB.item) return;
            openMenu(e.clientX, e.clientY, imageEntries(LB.item, [['✕ 关闭大图查看', closeLightbox]]));
            return;
        }
        const t = e.target.closest && e.target.closest('.wfv-tile');
        if (!t || !t._item) {
            // 图片以外的空白：给一个兜底菜单，铺满时也能从这里退出
            if (isBlank(e.target)) {
                openMenu(e.clientX, e.clientY, [
                    ['全选', () => selAllBtn.click()],
                    ['取消选择', () => clearSelBtn.click()],
                    ['✕ 退出瀑布流', closeViewer],
                ]);
            }
            return;
        }
        const item = t._item;
        openMenu(e.clientX, e.clientY, imageEntries(item, [
            ['查看大图', () => openLightbox(item)],
            [item.selected ? '取消选中' : '选中', () => toggleSelect(item)]
        ]));
    });
    dlMenuBtn.addEventListener('click', () => {
        const r = dlMenuBtn.getBoundingClientRect();
        openMenu(r.left, r.bottom + 4, [
            ['下载选中', () => dlBtn.click()],
            [`下载当前全部 (${S.visible.length})`, () => { if (!S.visible.length) return toast('当前没有可下载图片'); downloadItems(S.visible.slice()); }],
            [`复制全部地址 (${S.visible.length})`, () => copyText(S.visible.map((it) => it.url).join('\n'), `已复制 ${S.visible.length} 个地址`)],
            ['导出地址清单', () => exportVisibleUrls()],
        ]);
    });
    moreBtn.addEventListener('click', () => {
        const r = moreBtn.getBoundingClientRect();
        const failed = S.items.filter((it) => it.state === 'fail').length;
        const entries = [
            ['链接筛选', toggleLinkFilter],
            [`收藏库 (${favorites.length})`, openCollection],
        ];
        if (!S.collection) entries.push(['手动添加图片 URL', showAddImages]);
        else entries.push(['退出收藏库', closeViewer]);
        if (failed) entries.push([`重试失败图片 (${failed})`, retryFailedItems]);
        entries.push(['定位当前网页基准图', () => { if (S.baseItem) locateItem(S.baseItem); else toast('当前没有可定位的基准图'); }]);
        openMenu(r.left, r.bottom + 4, entries);
    });
    compareBtn.addEventListener('click', openCompare);
    stitchBtn.addEventListener('click', showStitchDialog);

    root.addEventListener('pointerdown', (e) => {
        if (!menu.contains(e.target)) closeMenu();
    }, true);
    wrap.addEventListener('scroll', closeMenu);
    window.addEventListener('blur', closeMenu);

    function toggleSelect(item, on) {
        const v = on == null ? !item.selected : on;
        item.selected = v;
        if (item.tile) {
            item.tile.classList.toggle('wfv-selected', v);
            item.tile._cb.checked = v;
        }
        updateDlBtn();
    }

    // 中键点击：新标签页打开原图
    root.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        if (lightbox.classList.contains('wfv-show')) {
            if (LB.item) window.open(LB.item.url, '_blank');
            return;
        }
        const t = e.target.closest && e.target.closest('.wfv-tile');
        if (t && t._item) window.open(t._item.url, '_blank');
    });

    // 空白处关闭改在 pointerup 里判定：指针捕获会把 click 的 target 变成 wrap，靠 click 判空白会误判

    // 瀑布流里的“空白区域”：图片以外的背景、底部留白和提示文字
    function isBlank(t) {
        return t === wrap || t === masonry || t === statusEl;
    }

    // ---- 拖拽即滑选，单击才看大图 ----
    // 按住左键在图上拖动：经过哪张选哪张；起点那张已选中时这一趟改成擦除。
    // 单击（没拖动）才打开大图；“滑选”按钮开着时单击只切换选中。
    let slideOn = false;
    let slide = null;

    function tileAt(x, y) {
        const n = document.elementFromPoint(x, y);
        const t = n && n.closest ? n.closest('.wfv-tile') : null;
        return (t && t._item) || null;
    }
    function slidePaint(it) {
        if (!it || !slide) return;
        toggleSelect(it, slide.mode === 'add');
    }
    // 拖到上下边缘附近就自动滚，滚动时指针下面新露出的图继续被刷上
    function slideTick() {
        if (!slide) return;
        const r = wrap.getBoundingClientRect();
        const zone = 72;
        let v = 0;
        if (slide.y < r.top + zone) v = -Math.min(1, (r.top + zone - slide.y) / zone);
        else if (slide.y > r.bottom - zone) v = Math.min(1, (slide.y - (r.bottom - zone)) / zone);
        if (v) {
            const before = wrap.scrollTop;
            wrap.scrollTop = before + v * 26;
            if (wrap.scrollTop !== before) slidePaint(tileAt(slide.x, slide.y));
        }
        slide.raf = requestAnimationFrame(slideTick);
    }
    function slideStop() {
        if (!slide) return;
        cancelAnimationFrame(slide.raf);
        slide = null;
    }
    slideBtn.addEventListener('click', () => {
        slideOn = !slideOn;
        slideBtn.classList.toggle('wfv-on', slideOn);
        root.classList.toggle('wfv-sliding', slideOn);
        if (!slideOn) slideStop();
    });
    wrap.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !S.open) return;
        if (e.target.closest && e.target.closest('.wfv-check')) return; // 勾选框自己处理
        const it = tileAt(e.clientX, e.clientY);
        slide = { mode: it && it.selected ? 'del' : 'add', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, raf: 0, moved: false, start: it };
        try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault(); // 拖拽时不要选中页面文字、也不要拖出图片幽灵
    });
    wrap.addEventListener('pointermove', (e) => {
        if (!slide) return;
        slide.x = e.clientX;
        slide.y = e.clientY;
        if (!slide.moved) {
            if (Math.abs(e.clientX - slide.sx) + Math.abs(e.clientY - slide.sy) < 5) return;
            slide.moved = true;
            slidePaint(slide.start);
            slide.raf = requestAnimationFrame(slideTick);
        }
        slidePaint(tileAt(e.clientX, e.clientY));
    });
    wrap.addEventListener('pointerup', () => {
        if (!slide) return;
        const s0 = slide;
        cancelAnimationFrame(s0.raf);
        slide = null;
        if (s0.moved) return; // 拖过就只算滑选
        if (!s0.start) { if (cfg.blankClose) closeViewer(); return; } // 点在空白上就退出瀑布流
        if (slideOn) { toggleSelect(s0.start); return; } // 滑选模式里单击只切换选中
        if (S.visible.indexOf(s0.start) !== -1) openLightbox(s0.start);
    });
    wrap.addEventListener('pointercancel', slideStop);
    wrap.addEventListener('dragstart', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !S.open || document.fullscreenElement) return;
        if (settings.classList.contains('wfv-show')) { settings.classList.remove('wfv-show'); return; }
        if (menu.classList.contains('wfv-show')) { closeMenu(); return; }
        if (dialogLayer.classList.contains('wfv-show')) { closeDialog(); return; }
        if (compareLayer.classList.contains('wfv-show')) { closeCompare(); return; }
        if (lightbox.classList.contains('wfv-show')) closeLightbox();
        else closeViewer();
    }, true); // 捕获阶段：输入框获得焦点时 Esc 也不会被吞掉
    const stopMouseNav = (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); };
    ['mousedown', 'mouseup', 'auxclick', 'click'].forEach((t) => root.addEventListener(t, stopMouseNav));
    root.addEventListener('mouseup', (e) => {
        if (e.button === 3 || e.button === 4) {
            e.preventDefault();
            if (lightbox.classList.contains('wfv-show')) lbStep(e.button === 3 ? -1 : 1);
        }
    });

    selAllBtn.addEventListener('click', () => {
        const all = S.visible.length > 0 && S.visible.every((it) => it.selected);
        S.visible.forEach((it) => toggleSelect(it, !all));
    });

    invertSelBtn.addEventListener('click', () => {
        S.visible.forEach((it) => toggleSelect(it, !it.selected));
        updateDlBtn();
    });

    clearSelBtn.addEventListener('click', () => {
        S.visible.forEach((it) => { if (it.selected) toggleSelect(it, false); });
    });

    // 选中区间：把两张已选图之间的图片全部选上
    rangeBtn.addEventListener('click', () => {
        const sel = S.visible.filter((it) => it.selected);
        if (sel.length !== 2) return;
        const a = S.visible.indexOf(sel[0]);
        const b = S.visible.indexOf(sel[1]);
        if (a < 0 || b < 0) return;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        for (let i = lo; i <= hi; i++) toggleSelect(S.visible[i], true);
        updateDlBtn();
    });

    pagerBtn.addEventListener('click', () => {
        cfg.autoPager = !(cfg.autoPager && cfg.maxPages > 0);
        if (cfg.autoPager && cfg.maxPages === 0) cfg.maxPages = DEFAULTS.maxPages;
        saveCfg();
        pagerBtn.className = 'wfv-btn' + (cfg.autoPager ? ' wfv-on' : '');
        pagerBtn.textContent = '自动翻页：' + (cfg.autoPager ? '开' : '关');
        if (cfg.autoPager) maybeLoadMore();
    });

    dlBtn.addEventListener('click', () => {
        const list = S.visible.filter((it) => it.selected);
        if (!list.length) return toast('请先勾选要下载的图片');
        downloadItems(list);
    });

    // ---- 自动翻页 ----
    function findNextUrl(doc, cur) {
        const cands = [];
        const push = (href) => {
            if (!href) return;
            try {
                const u = new URL(href, cur).href;
                if (u !== cur && !/^javascript:/i.test(u) && !S.visited.has(u)) cands.push(u);
            } catch (e) {}
        };
        $$('link[rel="next"]', doc.head || doc).forEach((l) => push(l.href));
        $$('a[rel="next"]', doc).forEach((a) => push(a.getAttribute('href')));
        if (!cands.length) {
            const re = /^\s*(下一页|下页|后页|後頁|次页|次のページ|next\s*(page)?|›|»|→|older)\s*$/i;
            $$('a[href]', doc).forEach((a) => {
                const t = (a.getAttribute('aria-label') || a.getAttribute('title') || a.textContent || '').trim();
                if (re.test(t)) push(a.getAttribute('href'));
            });
        }
        return cands[0] || null;
    }

    wrap.addEventListener('scroll', () => {
        if (!S.open) return;
        if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 400) maybeLoadMore();
    });

    function maybeLoadMore() {
        if (!S.open || !cfg.autoPager || cfg.maxPages <= 0) return;
        if (S.loadingPage || S.noMore) return;
        if (S.pages >= cfg.maxPages) return;
        if (!S.nextUrl) return;
        if (wrap.scrollTop + wrap.clientHeight < wrap.scrollHeight - 600) return;
        loadNext();
    }

    async function loadNext() {
        const url = S.nextUrl;
        if (!url || S.visited.has(url)) { S.noMore = true; return; }
        S.loadingPage = true;
        S.visited.add(url);
        S.nextUrl = null;
        const html = await fetchText(url, null);
        if (!S.open) return;
        S.loadingPage = false;
        if (html == null) {
            S.noMore = true;
            toast('翻页失败：' + url);
            return;
        }
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const added = collectFromDoc(doc, S.pages + 1);
        pumpXhr();
        S.pages++;
        S.nextUrl = findNextUrl(doc, url);
        if (!S.nextUrl) S.noMore = true;
        if (!added && !S.nextUrl) S.noMore = true;
        updateStats();
        toast(`已加载第 ${S.pages + 1} 页，新增 ${added} 张`);
        requestLayout();
        if (!S.nextUrl && S.pages < cfg.maxPages) maybeLoadMore();
    }

    // ---- 内页大图（规则 xhr） ----
    const xhrQueue = [];
    function pumpXhr() {
        while (S.xhrActive < 2 && xhrQueue.length) {
            const item = xhrQueue.shift();
            if (!S.open || item.state !== 'xhr') continue;
            if (S.xhrDone >= 60) { item.state = 'fail'; continue; }
            S.xhrActive++;
            S.xhrDone++;
            expandXhr(item).then(() => {
                S.xhrActive--;
                updateStats();
                pumpXhr();
            });
        }
    }

    async function expandXhr(item) {
        const x = item.xhr;
        const pageUrl = item.pageUrl;
        item.state = 'done';
        S.xhrPending = Math.max(0, S.xhrPending - 1);
        let urls = S.xhrCache.get(pageUrl);
        if (!urls) {
            const html = await fetchText(pageUrl, x);
            if (html == null) urls = [];
            else {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                let out = [];
                try {
                    const q = x.query || x.q;
                    if (typeof q === 'function') out = q(html, doc, pageUrl, x) || [];
                    else {
                        const sels = Array.isArray(q) ? q : [q];
                        sels.forEach((s) => { if (s) out.push(...$$(s, doc)); });
                    }
                } catch (e) {
                    out = [];
                }
                const arr = Array.isArray(out) ? out : out.all || [out];
                urls = arr.map((n) => extractSrc(n, doc)).filter((u) => u);
                if (typeof x.after === 'function') urls = urls.map((u) => { try { return x.after(u) || u; } catch (e) { return u; } });
                S.xhrCache.set(pageUrl, urls);
            }
        }
        if (!S.open) return;
        let first = null;
        urls.forEach((u, i) => {
            const existing = S.map.get(u);
            if (existing === item) {
                // 内页图与缩略图地址相同：直接测量自身
                item.state = 'pending';
                scheduleMeasure(item);
                return;
            }
            const it = makeItem(u, null, item.page, { desc: item.desc });
            if (it) {
                if (item.isBase && !first) first = it;
                scheduleMeasure(it);
            }
        });
        if (item.isBase && first) S.baseFollow = first;
        if (!urls.length) {
            item.state = 'fail';
            S.blocked++;
        }
        updateStats();
    }

    function extractSrc(n, doc) {
        if (!n) return null;
        if (typeof n === 'string') return n.trim();
        if (n.getAttribute) {
            const v = n.getAttribute('content') || n.getAttribute('src') || n.getAttribute('data-src') || n.getAttribute('data-original') || n.getAttribute('href') || lazySrc(n) || (n.firstElementChild && n.firstElementChild.getAttribute && n.firstElementChild.getAttribute('src')) || '';
            const s = v.trim();
            if (s && !/^javascript:/i.test(s)) return absUrl(s, (doc && doc.baseURI) || location.href);
        }
        return null;
    }

    // ---- 下载 ----
    const EXT_RE = /^(jpe?g|png|gif|webp|bmp|avif|svg)$/;
    function extFromUrl(url) {
        try {
            const e = (new URL(url).pathname.split('.').pop() || '').toLowerCase();
            if (EXT_RE.test(e)) return e === 'jpeg' ? 'jpg' : e;
        } catch (err) {}
        return 'jpg';
    }
    function fmtBytes(n) {
        if (!n) return '';
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
        return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
    }
    function safeName(t) {
        return String(t || '').replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
    function fileStem(item, i) {
        let name = '';
        try { name = decodeURIComponent(new URL(item.url).pathname.split('/').pop() || ''); } catch (e) { name = ''; }
        name = safeName(name);
        const m = name.match(/^(.*)\.([a-z0-9]{2,5})$/i);
        const stem = safeName(m ? m[1] : name);
        return stem || 'image_' + String(i + 1).padStart(3, '0');
    }
    // 命名：全局模式（原名 / 描述 / 组合）+ 标题前缀，站点规则的 saveName 模板优先
    function filenameOf(item, i, ext) {
        const e = ext || extFromUrl(item.url);
        const stem = fileStem(item, i);
        const desc = safeName(item.desc || '').slice(0, 80);
        const title = safeName(document.title || '').slice(0, 60);
        let name = '';
        const rule = item.rule;
        if (rule && typeof rule.saveName === 'string' && rule.saveName) {
            name = rule.saveName
                .replace(/\{filename\}/g, stem)
                .replace(/\{title\}/g, title)
                .replace(/\{description\}/g, desc)
                .replace(/\{url\}/g, item.url)
                .replace(/\{pageUrl\}/g, item.pageUrl || location.href);
        } else {
            if (cfg.fileNaming === 'desc') name = desc || stem;
            else if (cfg.fileNaming === 'descName') name = [desc, stem].filter(Boolean).join(' - ');
            else if (cfg.fileNaming === 'nameDesc') name = [stem, desc].filter(Boolean).join(' - ');
            else name = stem;
            if (cfg.titlePrefix && title) name = title + ' - ' + name;
        }
        return (safeName(name).slice(0, 120) || 'image') + '.' + e;
    }

    // WebP 按设置转成 JPG / PNG；其它格式原样返回
    async function maybeConvert(blob) {
        if (!cfg.webpTo || !blob || blob.type !== 'image/webp') return blob;
        try {
            const bmp = await createImageBitmap(blob);
            const cv = document.createElement('canvas');
            cv.width = bmp.width;
            cv.height = bmp.height;
            const ctx = cv.getContext('2d');
            if (cfg.webpTo === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); }
            ctx.drawImage(bmp, 0, 0);
            const out = await new Promise((res) => cv.toBlob(res, cfg.webpTo === 'png' ? 'image/png' : 'image/jpeg', 0.94));
            return out || blob;
        } catch (e) {
            return blob;
        }
    }

    async function downloadOne(item, i) {
        const raw = await fetchBlob(item.url);
        if (!raw) throw new Error('下载失败');
        const blob = await maybeConvert(raw);
        let ext = extFromUrl(item.url);
        if (blob !== raw && blob.type) {
            const t = blob.type.split('/')[1] || '';
            if (t) ext = t === 'jpeg' ? 'jpg' : t;
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filenameOf(item, i, ext);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }

    async function downloadItems(list) {
        const total = list.length;
        const oldText = dlBtn.textContent;
        dlBtn.disabled = true;
        let ok = 0;
        let bad = 0;
        for (let i = 0; i < total; i++) {
            dlBtn.textContent = `下载中 ${i + 1}/${total}`;
            try {
                await downloadOne(list[i], i);
                ok++;
            } catch (e) {
                bad++;
            }
            if (cfg.dlGap) await sleep(cfg.dlGap); // 隔一点时间，免得浏览器把连续下载当成弹窗拦掉
        }
        dlBtn.disabled = false;
        dlBtn.textContent = oldText;
        if (!ok) toast('全部下载失败');
        else toast(`已下载 ${ok} 张${bad ? '，失败 ' + bad + ' 张' : ''}`, 3000);
    }

    function copyText(text, msg) {
        try {
            if (typeof GM_setClipboard === 'function') GM_setClipboard(text, 'text');
            else navigator.clipboard.writeText(text);
            toast(msg || '已复制');
        } catch (e) {
            toast('复制失败');
        }
    }

    function saveBlob(blob, name) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }

    function exportVisibleUrls() {
        if (!S.visible.length) return toast('当前没有可导出的图片地址');
        const lines = S.visible.map((it, i) => `${String(i + 1).padStart(3, '0')}\t${it.w}×${it.h}\t${it.url}`);
        const text = '# 一流看图 · 图片地址清单\n# 来源：' + location.href + '\n' + lines.join('\n');
        saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `图片地址-${location.hostname || '导出'}.txt`);
        toast(`已导出 ${S.visible.length} 个地址`);
    }

    // ============================================================
    // 通用对话框、收藏库、手动添加、定位与拼接
    // ============================================================
    function storeGet(key, fallback) {
        try {
            const v = typeof GM_getValue === 'function' ? GM_getValue(key, null) : localStorage.getItem(key);
            return v == null ? fallback : v;
        } catch (e) { return fallback; }
    }
    function storeSet(key, value) {
        try {
            if (typeof GM_setValue === 'function') GM_setValue(key, value);
            else localStorage.setItem(key, value);
        } catch (e) { toast('浏览器存储空间不足，未能保存'); }
    }
    let favorites = [];
    try {
        const saved = JSON.parse(storeGet('wfv:favorites', '[]') || '[]');
        if (Array.isArray(saved)) favorites = saved.filter((x) => x && x.url);
    } catch (e) { favorites = []; }

    const dialogLayer = el('div', 'wfv-dialog');
    const dialogBox = el('div', 'wfv-dialog-box');
    const dialogTitle = el('h3');
    const dialogBody = el('div', 'wfv-dialog-body');
    const dialogFoot = el('div', 'wfv-dialog-foot');
    dialogBox.append(dialogTitle, dialogBody, dialogFoot);
    dialogLayer.appendChild(dialogBox);
    dialogLayer.addEventListener('pointerdown', (e) => { if (e.target === dialogLayer) closeDialog(); });
    root.appendChild(dialogLayer);
    function closeDialog() {
        dialogLayer.classList.remove('wfv-show');
        dialogBody.textContent = '';
        dialogFoot.textContent = '';
    }
    function showDialog(title, bodyNode, actions) {
        closeDialog();
        dialogTitle.textContent = title;
        if (typeof bodyNode === 'string') dialogBody.textContent = bodyNode;
        else if (bodyNode) dialogBody.appendChild(bodyNode);
        (actions || []).forEach(([label, fn, primary]) => {
            const b = el('button', 'wfv-btn' + (primary ? ' wfv-primary' : ''), label);
            b.addEventListener('click', () => fn(b));
            dialogFoot.appendChild(b);
        });
        const close = el('button', 'wfv-btn', '关闭');
        close.addEventListener('click', closeDialog);
        dialogFoot.appendChild(close);
        dialogLayer.classList.add('wfv-show');
    }

    function favoriteId(url) {
        let h = 5381;
        const str = String(url || '');
        for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
        return 'fav:' + (h >>> 0).toString(36) + ':' + str.length;
    }
    function findFavorite(item) { return favorites.find((f) => f.id === item.favId || f.url === item.url); }
    function persistFavorites() {
        storeSet('wfv:favorites', JSON.stringify(favorites));
        S.items.forEach((it) => {
            const f = findFavorite(it);
            it.favId = f ? f.id : null;
            if (it.favBtn) {
                it.favBtn.classList.toggle('wfv-on', !!f);
                it.favBtn.textContent = f ? '★' : '☆';
                it.favBtn.title = f ? '取消收藏；在收藏库中可编辑备注' : '收藏图片（跨页面保存于本机）';
            }
            if (it.noteEl) it.noteEl.textContent = f && f.note ? f.note : '';
        });
    }
    function toggleFavorite(item) {
        const old = findFavorite(item);
        if (old) {
            favorites = favorites.filter((f) => f !== old);
            toast('已取消收藏');
        } else {
            favorites.unshift({ id: favoriteId(item.url), url: item.url, w: item.w || 0, h: item.h || 0, desc: item.desc || '', pageUrl: item.pageUrl || location.href, note: '', createdAt: Date.now() });
            toast('已收藏；收藏库在顶栏「更多」中');
        }
        persistFavorites();
    }
    function showFavoriteNote(item) {
        const f = findFavorite(item);
        if (!f) return toast('请先收藏这张图片');
        const box = el('div');
        const ta = el('textarea');
        ta.value = f.note || '';
        ta.placeholder = '备注只保存在本机浏览器，例如：封面候选、待下载、来源说明';
        box.appendChild(ta);
        box.appendChild(el('div', 'wfv-dialog-tip', f.url));
        showDialog('收藏备注', box, [
            ['保存备注', () => { f.note = ta.value.trim(); persistFavorites(); closeDialog(); toast('备注已保存'); }, true],
            ['从收藏库移除', () => { favorites = favorites.filter((x) => x !== f); persistFavorites(); if (S.collection) { item.tile && item.tile.remove(); S.items = S.items.filter((x) => x !== item); refilter(); } closeDialog(); }],
        ]);
        ta.focus();
    }
    function openCollection() {
        closeViewer();
        S.open = true;
        S.collection = true;
        S.base = { w: 0, h: 0, url: '' };
        S.baseItem = null;
        S.autoPager = false;
        titleEl.textContent = '收藏库';
        filterBar.style.display = 'none';
        pagerBtn.hidden = true;
        linkFilterBar.hidden = true;
        favorites.forEach((f) => {
            const item = makeItem(f.url, null, '收藏', { pageUrl: f.pageUrl, desc: f.desc || '收藏图片' });
            if (item) {
                item.w = f.w || 0; item.h = f.h || 0; item.favId = f.id;
                item.state = item.w && item.h ? 'ok' : 'pending';
                addTile(item);
                if (!item.w || !item.h) scheduleMeasure(item);
            }
        });
        root.classList.add('wfv-show');
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        updateStats();
        refilter();
        requestLayout();
        queueExitBlock();
    }
    function showAddImages() {
        const box = el('div');
        const ta = el('textarea');
        ta.placeholder = '每行一个完整图片地址，支持 http(s)、data 和 blob 地址';
        box.appendChild(ta);
        box.appendChild(el('div', 'wfv-dialog-tip', '手动图片会加入当前结果集，并沿用现有筛选、选择和下载。关闭瀑布流后不会自动保存；需要长期保留请点图片上的 ☆。'));
        showDialog('手动添加图片 URL', box, [
            ['添加并测量', () => {
                const urls = ta.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
                if (!urls.length) return toast('请先粘贴图片地址');
                let added = 0;
                urls.forEach((u) => {
                    const item = makeItem(absUrl(u), null, '手动', { pageUrl: location.href, desc: '手动添加' });
                    if (item) { added++; scheduleMeasure(item); }
                });
                closeDialog();
                toast(added ? `已加入 ${added} 张，正在读取尺寸` : '这些地址已在当前结果中');
            }, true],
        ]);
        ta.focus();
    }
    function retryFailedItems() {
        const failed = S.items.filter((it) => it.state === 'fail');
        failed.forEach((it) => {
            it.state = 'pending';
            sizeCache.delete(it.url);
            hashCache.delete(it.url);
            S.failed = Math.max(0, S.failed - 1);
            S.pending++;
            if (it.tile) {
                it.tile.classList.remove('wfv-broken');
                const img = it.tile.querySelector('img');
                if (img) { img.style.display = ''; img.src = it.url; }
            }
            scheduleMeasure(it);
        });
        toast(`正在重试 ${failed.length} 张图片`);
    }
    function locateItem(item) {
        const node = item && item.node;
        if (!node || !node.isConnected) return toast('原网页节点已不存在；收藏图可打开来源页后再定位');
        closeViewer();
        node.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        const flash = el('div', 'wfv-locate-flash');
        document.body.appendChild(flash);
        const draw = () => {
            const r = node.getBoundingClientRect();
            Object.assign(flash.style, { left: (r.left - 5) + 'px', top: (r.top - 5) + 'px', width: (r.width + 10) + 'px', height: (r.height + 10) + 'px' });
        };
        draw();
        setTimeout(draw, 450);
        setTimeout(() => { flash.style.opacity = '0'; }, 1700);
        setTimeout(() => flash.remove(), 2150);
    }

    const compareLayer = el('div', 'wfv-compare');
    const compareHead = el('div', 'wfv-compare-head');
    const compareTitle = el('span', null, '两图对比');
    const compareClose = el('button', 'wfv-btn', '返回瀑布流');
    compareClose.addEventListener('click', closeCompare);
    compareHead.append(compareTitle, compareClose);
    const compareBody = el('div', 'wfv-compare-body');
    compareLayer.append(compareHead, compareBody);
    root.appendChild(compareLayer);
    function closeCompare() { compareLayer.classList.remove('wfv-show'); compareBody.textContent = ''; }
    function openCompare() {
        const selected = S.visible.filter((it) => it.selected);
        if (selected.length !== 2) return toast('请恰好选中两张图片');
        compareBody.textContent = '';
        selected.forEach((item, i) => {
            const pane = el('div', 'wfv-compare-pane');
            const img = el('img');
            img.src = item.url;
            img.alt = item.desc || `对比图 ${i + 1}`;
            const label = el('div', 'wfv-compare-label', `${i + 1} · ${item.w}×${item.h} · 点击看大图`);
            pane.append(img, label);
            pane.addEventListener('click', () => { closeCompare(); openLightbox(item); });
            compareBody.appendChild(pane);
        });
        compareLayer.classList.add('wfv-show');
    }

    async function loadCanvasImage(item) {
        let src = item.url;
        let objectUrl = '';
        try {
            const blob = await fetchBlob(item.url);
            if (blob) { objectUrl = URL.createObjectURL(blob); src = objectUrl; }
        } catch (e) { /* 跨域请求失败时退回原始地址 */ }
        try {
            const img = new Image();
            img.decoding = 'async';
            img.src = src;
            await img.decode();
            if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片尺寸为空');
            return { img, objectUrl };
        } catch (e) {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            throw e;
        }
    }
    function showStitchDialog() {
        const selected = S.visible.filter((it) => it.selected);
        if (selected.length < 2) return toast('请至少选中两张图片');
        const box = el('div');
        box.appendChild(el('div', null, `将按当前排序拼接 ${selected.length} 张图片，导出为 PNG。拼接使用原图，不叠加灯箱里的旋转或缩放。`));
        box.appendChild(el('div', 'wfv-dialog-tip', '横向拼接统一各图高度；纵向拼接统一各图宽度。超大结果会等比缩小到浏览器可可靠导出的范围。'));
        const status = el('div', 'wfv-dialog-tip', '请选择拼接方向');
        box.appendChild(status);
        const run = async (direction, button) => {
            const buttons = Array.from(dialogFoot.querySelectorAll('button'));
            buttons.forEach((b) => { b.disabled = true; });
            button.textContent = '正在读取…';
            try {
                const loaded = [];
                for (let i = 0; i < selected.length; i++) {
                    status.textContent = `读取 ${i + 1} / ${selected.length}`;
                    loaded.push(await loadCanvasImage(selected[i]));
                }
                const horizontal = direction === 'horizontal';
                const cross = horizontal ? Math.max(...loaded.map((x) => x.img.naturalHeight)) : Math.max(...loaded.map((x) => x.img.naturalWidth));
                const width = horizontal ? loaded.reduce((sum, x) => sum + x.img.naturalWidth * cross / x.img.naturalHeight, 0) : cross;
                const height = horizontal ? cross : loaded.reduce((sum, x) => sum + x.img.naturalHeight * cross / x.img.naturalWidth, 0);
                const scale = Math.min(1, Math.sqrt(32000000 / (width * height)), 16000 / Math.max(width, height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(width * scale));
                canvas.height = Math.max(1, Math.round(height * scale));
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
                let offset = 0;
                loaded.forEach(({ img }) => {
                    const w = img.naturalWidth * cross / (horizontal ? img.naturalHeight : img.naturalWidth) * scale;
                    const h = horizontal ? canvas.height : img.naturalHeight * cross / img.naturalWidth * scale;
                    const dw = horizontal ? w : canvas.width;
                    const dh = horizontal ? canvas.height : h;
                    ctx.drawImage(img, horizontal ? offset : 0, horizontal ? 0 : offset, dw, dh);
                    offset += horizontal ? dw : dh;
                });
                loaded.forEach((x) => { if (x.objectUrl) URL.revokeObjectURL(x.objectUrl); });
                status.textContent = '正在生成 PNG…';
                const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                if (!blob) throw new Error('浏览器未能生成图片');
                saveBlob(blob, `拼接-${horizontal ? '横向' : '纵向'}-${canvas.width}x${canvas.height}.png`);
                closeDialog();
                toast(`已导出 ${canvas.width}×${canvas.height} PNG`);
            } catch (e) {
                status.textContent = '拼接失败：' + (e.message || '图片无法读取');
                buttons.forEach((b) => { b.disabled = false; });
                button.textContent = '重试';
            }
        };
        showDialog('多图拼接', box, [
            ['横向拼接', (b) => run('horizontal', b), true],
            ['纵向拼接', (b) => run('vertical', b)],
        ]);
    }

    async function copyImage(item) {
        try {
            const blob = await fetchBlob(item.url);
            if (!blob) throw new Error('empty');
            let png = blob;
            if (blob.type !== 'image/png') {
                const bmp = await createImageBitmap(blob);
                const c = document.createElement('canvas');
                c.width = bmp.width;
                c.height = bmp.height;
                c.getContext('2d').drawImage(bmp, 0, 0);
                png = await new Promise((r) => c.toBlob(r, 'image/png'));
            }
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
            toast('已复制图片');
        } catch (e) {
            toast('复制图片失败，已改为复制地址');
            copyText(item.url);
        }
    }

    // ============================================================
    // 启动
    // ============================================================
    initRules();
    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('一流看图：设置', () => settings.classList.add('wfv-show'));
        GM_registerMenuCommand('一流看图：使用说明', () => toast('把鼠标移到任意图片上，点击右上角“查看”按钮即可', 6000));
    }
})();
