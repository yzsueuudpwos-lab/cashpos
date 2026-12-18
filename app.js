/* 宇智速・夜市點餐自動找零系統｜主程式 (app.js) */
(function (W, D) {
  'use strict';

  const DB = W.CashPosDB;
  const HAL = W.CashboxHAL;

  const state = {
    shopConfig: null,
    menuItems: [],
    orders: [],
    cashboxInventory: null,
    paymentQRs: null,
    lastOrder: null,
    cart: [],
    activeCategory: '全部',
    activeBackendTab: 'dashboard',
    editingMenuId: null,
    selectedItemForOpt: null,
    selectedOpts: {},
    draftOptions: null,
    draftForId: null,
    shownTotals: {},
    cashSession: null,
    activeQrTab: 'linepay',
    pinBuffer: '',
    lastPointer: { x: W.innerWidth / 2, y: W.innerHeight / 2 },
    deferredInstallPrompt: null,
    swRegistration: null,
    isComposing: false,
    busyLock: false,
    autoReturnTimer: null
  };

  const audio = new HAL.CashboxAudio();
  const simDriver = new HAL.SimulationDriver(audio);
  const usbDriver = new HAL.UsbSerialDriver(audio);

  function getDriver() {
    return (state.shopConfig && state.shopConfig.hardwareDriver === 'usb_serial') ? usbDriver : simDriver;
  }

  /* --- Helpers --- */
  const $ = (id) => D.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtMoney = (n) => 'NT$' + Math.round(Number(n) || 0).toLocaleString('zh-TW');

  function vibrate(pattern) {
    try { if (navigator && typeof navigator.vibrate === 'function') navigator.vibrate(pattern); } catch (e) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function nowTimeStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function nextTicketNo() {
    const today = DB.todayStr();
    if (state.shopConfig.ticketDate !== today) {
      state.shopConfig.ticketDate = today;
      state.shopConfig.ticketSeq = 0;
    }
    state.shopConfig.ticketSeq = (state.shopConfig.ticketSeq || 0) + 1;
    const prefix = state.shopConfig.ticketPrefix || 'A';
    return prefix + String(state.shopConfig.ticketSeq).padStart(3, '0');
  }

  /* --- v2 helpers：客製選項正規化（相容舊版字串選項） --- */
  function normChoice(c) {
    if (c && typeof c === 'object') return { label: String(c.label == null ? '' : c.label), price: Math.max(0, Math.round(Number(c.price) || 0)) };
    return { label: String(c == null ? '' : c), price: 0 };
  }
  function normGroups(item) {
    return ((item && item.options) || []).filter((g) => g && g.group).map((g) => {
      const multi = g.type === 'multi';
      return {
        group: String(g.group),
        multi,
        required: multi ? false : (g.required !== false),
        choices: (g.choices || []).map(normChoice).filter((c) => c.label),
        default: g.default
      };
    }).filter((g) => g.choices.length);
  }
  function itemHasPaidOptions(item) {
    return normGroups(item).some((g) => g.choices.some((c) => c.price > 0));
  }

  /* --- v2：AI 收銀助手狀態膠囊 --- */
  let aiIdleTimer = null;
  function setAI(text, mode, autoIdleMs) {
    const cap = $('aiCapsule');
    const el = $('aiText');
    if (!cap || !el) return;
    cap.dataset.state = mode || 'idle';
    if (el.textContent !== text) {
      el.textContent = text;
      el.classList.remove('swap');
      void el.offsetWidth;
      el.classList.add('swap');
    }
    clearTimeout(aiIdleTimer);
    if (autoIdleMs) aiIdleTimer = setTimeout(() => setAI('AI 收銀員待命中，歡迎直接點餐', 'idle'), autoIdleMs);
  }
  function shortName(name) {
    return String(name || '').replace(/（範例）|\(範例\)/g, '');
  }

  /* --- v2：金額 Count-Up 滾動跳字 --- */
  const reduceMotion = W.matchMedia && W.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function countUpMoney(el, to) {
    if (!el) return;
    const from = Number(el.dataset.val || 0);
    el.dataset.val = String(to);
    if (from === to || reduceMotion || !W.requestAnimationFrame) { el.textContent = fmtMoney(to); return; }
    const start = performance.now();
    const dur = 200;
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = fmtMoney(Math.round(from + (to - from) * eased));
      if (t < 1 && Number(el.dataset.val) === to) W.requestAnimationFrame(step);
      else if (t >= 1) el.textContent = fmtMoney(to);
    };
    W.requestAnimationFrame(step);
  }

  function bumpBadge() {
    ['cartCountBadge', 'mobileCartCount'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.classList.remove('bump');
      void el.offsetWidth;
      el.classList.add('bump');
    });
  }

  /* --- v2：菜色大圖（老闆沒上傳照片時，顯示原創插畫風大圖） --- */
  const ART_PALETTE = {
    item_chicken: ['#7A3E12', '#D9822B'],
    item_tempura: ['#8A4B12', '#E2A13A'],
    item_squid: ['#6E3A1E', '#C97A3A'],
    item_steak: ['#5A2410', '#B5532A'],
    item_sausage: ['#6B2F1A', '#C46A3C'],
    item_bloodcake: ['#4A2230', '#8E4A5A'],
    item_boba: ['#3E2A1E', '#9C6B45'],
    item_lemon: ['#5E5A12', '#C9B93A']
  };
  function artFor(item) {
    const pal = ART_PALETTE[item.id] || ['#2A2F3D', '#4A5368'];
    const gid = 'g_' + String(item.id).replace(/[^a-zA-Z0-9_]/g, '');
    return '<svg class="art" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<defs><radialGradient id="' + gid + '" cx="50%" cy="42%" r="70%">' +
      '<stop offset="0" stop-color="' + pal[1] + '"/><stop offset="1" stop-color="' + pal[0] + '"/></radialGradient></defs>' +
      '<rect width="320" height="180" fill="url(#' + gid + ')"/>' +
      '<circle cx="160" cy="92" r="62" fill="rgba(255,255,255,0.10)"/>' +
      '<circle cx="160" cy="92" r="50" fill="rgba(0,0,0,0.14)"/>' +
      '<circle cx="40" cy="30" r="3" fill="rgba(255,255,255,0.35)"/><circle cx="280" cy="150" r="4" fill="rgba(255,255,255,0.25)"/>' +
      '<circle cx="262" cy="34" r="2.5" fill="rgba(255,255,255,0.3)"/><circle cx="58" cy="146" r="2.5" fill="rgba(255,255,255,0.3)"/>' +
      '</svg><span class="art-emoji">' + esc(item.emoji || '🍢') + '</span>';
  }
  function thumbHtml(item) {
    return item.image ? '<img src="' + esc(item.image) + '" alt="' + esc(item.name) + '">' : artFor(item);
  }

  /* --- Button-origin Modal Control --- */
  D.addEventListener('pointerdown', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('button,a') : null;
    if (btn) {
      const r = btn.getBoundingClientRect();
      state.lastPointer = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    } else if (typeof e.clientX === 'number') {
      state.lastPointer = { x: e.clientX, y: e.clientY };
    }
  }, true);

  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.classList.remove('closing');
    el.classList.add('open');
    const card = el.querySelector('.modal-card');
    if (card) {
      const r = card.getBoundingClientRect();
      const ox = Math.max(0, Math.min(r.width, state.lastPointer.x - r.left));
      const oy = Math.max(0, Math.min(r.height, state.lastPointer.y - r.top));
      card.style.setProperty('--ox', Math.round(ox) + 'px');
      card.style.setProperty('--oy', Math.round(oy) + 'px');
    }
  }

  function closeModal(id) {
    const el = $(id);
    if (!el || !el.classList.contains('open')) return;
    el.classList.add('closing');
    setTimeout(() => {
      el.classList.remove('open', 'closing');
    }, 150);
  }

  /* --- Theme --- */
  function applyTheme() {
    const theme = state.shopConfig.theme === 'dark' ? 'dark' : 'light';
    D.documentElement.setAttribute('data-theme', theme);
    const btn = $('btnTheme');
    if (btn) btn.textContent = theme === 'dark' ? '☀️ 日間明亮' : '🌙 夜市深色';
  }

  /* --- Header & Banners --- */
  function renderHeader() {
    const cfg = state.shopConfig;
    $('shopNameTitle').textContent = cfg.shopName || '夜市點餐自動找零';
    $('shopSubtitle').textContent = cfg.subtitle || '';
    const badge = $('modeBadge');
    badge.textContent = cfg.machineTier === 'flagship' ? '旗艦版・百鈔＋硬幣找零' : '標準版・硬幣找零';

    const stack = $('bannerStack');
    const parts = [];
    if (cfg.announcement && cfg.announcement.trim()) {
      parts.push('<div class="banner banner-notice"><span>📢 ' + esc(cfg.announcement) + '</span></div>');
    }
    if (cfg.busyDelayMin > 0) {
      parts.push('<div class="banner banner-busy"><span>🔥 目前爆單中・現點現做預計多等 ' + cfg.busyDelayMin + ' 分鐘，感謝耐心等候！</span></div>');
    }
    if (!navigator.onLine) {
      parts.push('<div class="banner banner-offline"><span>📡 目前為離線模式：點餐、找零與帳目皆安全保存在本機</span></div>');
    }
    stack.innerHTML = parts.join('');
  }

  /* --- Categories & Menu Grid --- */
  function renderCategories() {
    const cats = ['全部'];
    state.menuItems.forEach((it) => {
      if (it.category && !cats.includes(it.category)) cats.push(it.category);
    });
    if (!cats.includes(state.activeCategory)) state.activeCategory = '全部';

    let html = cats.map((c) =>
      '<button class="cat-pill' + (c === state.activeCategory ? ' active' : '') + '" type="button" data-cat="' + esc(c) + '">' + esc(c) + '</button>'
    ).join('');

    if (state.lastOrder && state.lastOrder.items && state.lastOrder.items.length) {
      html += '<button id="btnQuickReorder" class="reorder-pill" type="button">⚡ 2 秒再點上次的</button>';
    }
    $('categoryRow').innerHTML = html;
  }

  function renderMenu() {
    const list = state.activeCategory === '全部'
      ? state.menuItems
      : state.menuItems.filter((it) => it.category === state.activeCategory);

    if (!list.length) {
      $('menuGrid').innerHTML = '<div class="cart-empty">此分類目前沒有品項</div>';
      return;
    }

    $('menuGrid').innerHTML = list.map((it, idx) => {
      const groups = normGroups(it);
      const tags = [];
      const spice = groups.find((g) => g.group === '辣度');
      if (spice) tags.push('<span class="menu-tag hot">🌶️ 可選辣度</span>');
      const add = groups.find((g) => g.multi);
      if (add) tags.push('<span class="menu-tag">＋' + esc(add.group) + '</span>');
      if (groups.some((g) => g.group === '份量')) tags.push('<span class="menu-tag">份量可選</span>');
      if (!tags.length && groups.length) tags.push('<span class="menu-tag">可客製</span>');
      const soldOverlay = it.soldOut ? '<div class="sold-ribbon">今日售完</div>' : '';
      return '<article class="menu-card' + (it.soldOut ? ' sold-out' : '') + '" data-add="' + esc(it.id) + '"' +
        (it.soldOut ? ' aria-disabled="true"' : ' role="button" tabindex="0"') + ' aria-label="' + esc(it.name) + (it.soldOut ? '，今日售完' : '，點餐') + '" style="animation-delay:' + Math.min(idx, 8) * 30 + 'ms">' +
        '<div class="menu-thumb">' + thumbHtml(it) + soldOverlay + '</div>' +
        '<div class="menu-name">' + esc(it.name) + '</div>' +
        (tags.length ? '<div class="menu-tags">' + tags.join('') + '</div>' : '') +
        '<div class="menu-desc">' + esc(it.desc || '') + '</div>' +
        '<div class="menu-foot">' +
          '<span class="menu-price">$' + it.price + '</span>' +
          '<button class="add-btn" type="button" data-add="' + esc(it.id) + '"' + (it.soldOut ? ' disabled' : '') + '>' +
            (it.soldOut ? '售完' : '＋ 點餐') +
          '</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  /* --- Cart --- */
  function cartTotal() {
    return state.cart.reduce((sum, it) => sum + it.price * it.qty, 0);
  }
  function cartCount() {
    return state.cart.reduce((sum, it) => sum + it.qty, 0);
  }

  function addToCart(item, note, unitPrice, mods) {
    const key = item.id + '::' + (note || '');
    const existing = state.cart.find((c) => c.key === key);
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({
        key,
        id: item.id,
        name: item.name,
        price: unitPrice != null ? Number(unitPrice) || 0 : (Number(item.price) || 0),
        basePrice: Number(item.price) || 0,
        note: note || '',
        mods: Array.isArray(mods) ? mods : null,
        qty: 1
      });
    }
    vibrate(12);
    renderCart();
    bumpBadge();
    const card = D.querySelector('.menu-card[data-add="' + CSS.escape(item.id) + '"]');
    if (card) { card.classList.remove('just-added'); void card.offsetWidth; card.classList.add('just-added'); }
    showToast('已加入：' + item.name);
    const brief = modsBrief(note);
    setAI('已幫您加入' + shortName(item.name) + (brief ? '（' + brief + '）' : '') + '，購物車共 ' + cartCount() + ' 份', 'done', 6000);
  }

  function modsBrief(note) {
    return String(note || '').split('／').filter(Boolean).slice(0, 2).map((x) => x.replace(/\s*\+NT\$\d+/, '')).join('、');
  }

  function updateCartQty(key, delta) {
    const idx = state.cart.findIndex((c) => c.key === key);
    if (idx === -1) return;
    state.cart[idx].qty += delta;
    if (state.cart[idx].qty <= 0) state.cart.splice(idx, 1);
    renderCart();
  }

  function renderCartItemsHtml() {
    if (!state.cart.length) {
      return '<div class="cart-empty">尚未點餐<br><span style="font-size:13px;">點選左側品項即可加入</span></div>';
    }
    return state.cart.map((c) => {
      let modsHtml = '';
      if (Array.isArray(c.mods) && c.mods.length) {
        modsHtml = '<ul class="cart-mods">' + c.mods.map((m) => '<li' + (m.price > 0 ? ' class="paid"' : '') + '>' + esc(m.label) + (m.price > 0 ? ' +NT$' + m.price : '') + '</li>').join('') + '</ul>';
      } else if (c.note) {
        modsHtml = '<ul class="cart-mods">' + String(c.note).split('／').filter(Boolean).map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>';
      }
      const custom = c.note && Array.isArray(c.mods) && c.customNote ? '<div class="cart-item-note">備註：' + esc(c.customNote) + '</div>' : '';
      return '<div class="cart-item">' +
        '<div class="cart-item-info">' +
          '<div class="cart-item-name">' + esc(c.name) + '</div>' +
          modsHtml + custom +
          '<div class="cart-item-price">' + fmtMoney(c.price * c.qty) + (c.qty > 1 ? ' <span style="font-weight:700;color:var(--muted);font-size:12px;">（單價 ' + fmtMoney(c.price) + '）</span>' : '') + '</div>' +
        '</div>' +
        '<div class="qty-box">' +
          '<button class="qty-btn" type="button" data-qty-minus="' + esc(c.key) + '">−</button>' +
          '<span class="qty-num">' + c.qty + '</span>' +
          '<button class="qty-btn" type="button" data-qty-plus="' + esc(c.key) + '">＋</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderCart() {
    const html = renderCartItemsHtml();
    const total = cartTotal();
    const count = cartCount();
    $('cartList').innerHTML = html;
    countUpMoney($('cartTotal'), total);
    $('btnPayCash').disabled = count === 0;
    $('btnPayMobile').disabled = count === 0;

    $('mobileCartCount').textContent = String(count);
    if ($('cartCountBadge')) $('cartCountBadge').textContent = String(count);
    countUpMoney($('mobileCartTotal'), total);
    $('btnOpenMobileCart').disabled = count === 0;
    $('mobileCartList').innerHTML = html;
    countUpMoney($('mobileSheetTotal'), total);
    $('btnMobilePayCash').disabled = count === 0;
    $('btnMobilePayQr').disabled = count === 0;
  }

  /* --- Option Modal（v2：必選／可複選大按鈕＋加價＋即時小計） --- */
  function openOptionModal(item) {
    if (item.soldOut) return;
    const groups = normGroups(item);
    if (!groups.length) {
      addToCart(item, '');
      return;
    }
    state.selectedItemForOpt = item;
    state.selectedOpts = {};
    groups.forEach((g) => {
      if (g.multi) {
        state.selectedOpts[g.group] = [];
      } else {
        const labels = g.choices.map((c) => c.label);
        const d = g.default && typeof g.default === 'object' ? g.default.label : g.default;
        state.selectedOpts[g.group] = (d && labels.includes(d)) ? d : labels[0];
      }
    });
    $('optModalTitle').textContent = '客製選擇';
    $('optCustomNote').value = '';
    renderOptGroups();
    setAI('請幫「' + shortName(item.name) + '」選擇口味與加料', 'working');
    openModal('optModal');
  }

  function optUnitPrice() {
    const item = state.selectedItemForOpt;
    if (!item) return 0;
    let extra = 0;
    normGroups(item).forEach((g) => {
      const sel = state.selectedOpts[g.group];
      if (g.multi) {
        (sel || []).forEach((lbl) => { const c = g.choices.find((x) => x.label === lbl); if (c) extra += c.price; });
      } else {
        const c = g.choices.find((x) => x.label === sel); if (c) extra += c.price;
      }
    });
    return (Number(item.price) || 0) + extra;
  }

  function renderOptGroups() {
    const item = state.selectedItemForOpt;
    if (!item) return;
    const groups = normGroups(item);
    const hero = '<div class="opt-hero">' +
      '<div class="opt-hero-thumb">' + thumbHtml(item) + '</div>' +
      '<div><div class="opt-hero-name">' + esc(item.name) + '</div>' +
      '<div class="opt-hero-price">基本價 ' + fmtMoney(item.price) + '</div>' +
      (item.desc ? '<div style="font-size:13px;color:var(--muted);">' + esc(item.desc) + '</div>' : '') +
      '</div></div>';
    $('optModalBody').innerHTML = hero + groups.map((g) => {
      const cur = state.selectedOpts[g.group];
      const tag = g.multi ? '<span class="opt-opt">可複選・可不選</span>' : (g.required ? '<span class="opt-req">必選（擇 1）</span>' : '<span class="opt-opt">擇 1</span>');
      return '<div class="opt-group">' +
        '<div class="opt-label">' + esc(g.group) + tag + '</div>' +
        '<div class="opt-pills">' +
          g.choices.map((ch) => {
            const on = g.multi ? (cur || []).includes(ch.label) : ch.label === cur;
            return '<button class="opt-pill' + (on ? ' selected' : '') + '" type="button" aria-pressed="' + on + '" data-optgroup="' + esc(g.group) + '" data-optval="' + esc(ch.label) + '" data-optmulti="' + (g.multi ? '1' : '0') + '">' +
              '<span>' + esc(ch.label) + '</span>' +
              (ch.price > 0 ? '<span class="opt-add">+NT$' + ch.price + '</span>' : '') +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>';
    }).join('');
    countUpMoney($('optSubtotal'), optUnitPrice());
  }

  function collectOptSelection() {
    const item = state.selectedItemForOpt;
    const mods = [];
    normGroups(item).forEach((g) => {
      const sel = state.selectedOpts[g.group];
      if (g.multi) {
        (sel || []).forEach((lbl) => { const c = g.choices.find((x) => x.label === lbl); if (c) mods.push({ group: g.group, label: c.label, price: c.price }); });
      } else if (sel) {
        const c = g.choices.find((x) => x.label === sel);
        if (c) mods.push({ group: g.group, label: c.label, price: c.price });
      }
    });
    return mods;
  }

  /* --- v2：投鈔找零舞台分步亮燈 --- */
  function setCashStep(n) {
    const steps = $('cashSteps');
    if (!steps) return;
    steps.querySelectorAll('li').forEach((li) => {
      const k = Number(li.dataset.step);
      li.classList.toggle('done', k < n);
      li.classList.toggle('active', k === n);
      const dot = li.querySelector('.step-dot');
      if (dot) dot.textContent = k < n ? '✓' : String(k);
    });
  }
  function setScanning(on) {
    const v = $('cashCheckoutView');
    if (v) v.classList.toggle('scanning', !!on);
  }

  /* --- Cash Auto-Change Checkout --- */
  function startCashCheckout() {
    if (!state.cart.length || state.busyLock) return;
    closeModal('mobileCartModal');
    clearInterval(state.autoReturnTimer);
    const total = cartTotal();
    state.cashSession = {
      total,
      inserted: 0,
      dispensing: false,
      completedOrder: null
    };
    $('cashCheckoutView').style.display = '';
    $('ticketView').style.display = 'none';
    $('dispenseStage').style.display = 'none';
    $('dispenseTokens').innerHTML = '';
    $('cashWarning').style.display = 'none';
    $('btnRefundCash').disabled = false;
    $('btnCashCancelTop').disabled = false;
    D.querySelectorAll('[data-insert]').forEach((b) => { b.disabled = false; });

    const drv = getDriver();
    $('cashDriverTag').textContent = drv.label;
    $('cashTierNote').textContent = state.shopConfig.machineTier === 'flagship'
      ? '旗艦版：可退 100 元鈔＋50/10/5/1 硬幣'
      : '標準版：僅退 50/10/5/1 硬幣';

    updateCashMetrics();
    setCashStep(1);
    setScanning(true);
    setAI('AI 收銀員準備收款：應付 ' + fmtMoney(total) + '，請投入現金', 'working');
    openModal('cashModal');
  }

  function updateCashMetrics() {
    const s = state.cashSession;
    if (!s) return;
    $('cashDue').textContent = fmtMoney(s.total);
    $('cashInserted').textContent = fmtMoney(s.inserted);
    const diff = s.total - s.inserted;
    if (diff > 0) {
      $('cashRemainLabel').textContent = '還差金額';
      $('cashRemain').textContent = fmtMoney(diff);
    } else {
      $('cashRemainLabel').textContent = '應找零金額';
      $('cashRemain').textContent = fmtMoney(Math.abs(diff));
    }
  }

  async function handleInsertMoney(denom) {
    const s = state.cashSession;
    if (!s || s.dispensing || s.completedOrder) return;
    s.inserted += denom;
    getDriver().onInsert(denom);
    vibrate(15);
    updateCashMetrics();
    if (s.inserted < s.total) {
      setAI('AI 已辨識 NT$' + denom + '，已投入 ' + fmtMoney(s.inserted) + '，還差 ' + fmtMoney(s.total - s.inserted), 'working');
    } else {
      setAI('AI 已辨識 NT$' + denom + '，正在辨識鈔票並計算最佳找零…', 'working');
    }
    $('cashWarning').style.display = 'none';

    if (s.inserted >= s.total) {
      await executeAutoChange();
    }
  }

  async function executeAutoChange() {
    const s = state.cashSession;
    if (!s || s.dispensing) return;
    s.dispensing = true;
    state.busyLock = true;
    D.querySelectorAll('[data-insert]').forEach((b) => { b.disabled = true; });
    $('btnRefundCash').disabled = true;
    $('btnCashCancelTop').disabled = true;

    const changeDue = s.inserted - s.total;
    setCashStep(2);
    setAI('AI 正在辨識鈔票並計算最佳找零…', 'working');
    await new Promise((r) => setTimeout(r, reduceMotion ? 0 : 520));
    const plan = HAL.calculateOptimalChange(changeDue, state.cashboxInventory, state.shopConfig.machineTier);

    if (!plan.ok) {
      audio.playError();
      vibrate([40, 60, 40]);
      $('cashWarning').style.display = 'flex';
      $('cashWarning').innerHTML = '<span>⚠️ 機內零錢不足（短缺 ' + fmtMoney(plan.shortage) + '），無法完成自動找零！請按下方退幣並改用行動支付，或通知老闆補幣。</span>';
      setAI('AI 偵測到機內零錢不足，請通知老闆補幣或改用行動支付', 'warn');
      setScanning(false);
      s.dispensing = false;
      state.busyLock = false;
      $('btnRefundCash').disabled = false;
      $('btnCashCancelTop').disabled = false;
      return;
    }

    // Show dispense animation stage
    $('dispenseStage').style.display = '';
    $('dispenseTokens').innerHTML = '';
    setCashStep(3);
    if (changeDue === 0) {
      $('dispenseTitle').textContent = '✅ 剛好免找零，正在產生取餐號碼…';
      audio.playSuccess();
      await new Promise((r) => setTimeout(r, 380));
    } else {
      setAI('AI 算出最省零錢組合，自動退幣 ' + fmtMoney(changeDue) + ' 中…', 'working');
      $('dispenseTitle').textContent = '🪙 正在自動找零 ' + fmtMoney(changeDue) + (plan.usedFallback ? '（已自動改用其他面額補足）' : '') + '…';
      await getDriver().dispense(plan.breakdown, (denom, count) => {
        const chip = D.createElement('span');
        chip.className = 'token-chip' + (denom >= 100 ? ' bill' : '');
        chip.textContent = (denom >= 100 ? '💵 $' : '🪙 $') + denom + ' × ' + count;
        $('dispenseTokens').appendChild(chip);
      });
    }

    // Deduct dispensed denominations from cashbox inventory
    Object.keys(plan.breakdown).forEach((d) => {
      const k = Number(d);
      state.cashboxInventory[k] = Math.max(0, (Number(state.cashboxInventory[k]) || 0) - plan.breakdown[k]);
    });
    await DB.saveCashboxInventory(state.cashboxInventory);

    // Save order
    const order = await finalizeOrder('cash', s.inserted, changeDue, plan.breakdown);
    s.completedOrder = order;
    state.busyLock = false;
    setCashStep(5);
    setScanning(false);
    setAI('找零完成，取餐單 #' + order.ticketNo + ' 已產生，可列印 58mm 出單', 'done');
    showTicketScreen(order);
  }

  async function finalizeOrder(paymentMethod, inserted, change, changeBreakdown) {
    const ticketNo = nextTicketNo();
    const order = {
      id: 'ord_' + Date.now(),
      ticketNo,
      shopName: state.shopConfig.shopName,
      timeStr: nowTimeStr(),
      dateStr: DB.todayStr(),
      paymentMethod,
      total: cartTotal(),
      inserted: inserted != null ? inserted : cartTotal(),
      change: change || 0,
      changeBreakdown: changeBreakdown || {},
      items: JSON.parse(JSON.stringify(state.cart))
    };
    state.orders.unshift(order);
    state.lastOrder = { items: JSON.parse(JSON.stringify(state.cart)) };
    await Promise.all([
      DB.saveShopConfig(state.shopConfig),
      DB.saveOrders(state.orders),
      DB.saveLastOrder(state.lastOrder)
    ]);
    state.cart = [];
    renderCart();
    renderCategories();
    return order;
  }

  function showTicketScreen(order) {
    $('cashCheckoutView').style.display = 'none';
    $('ticketView').style.display = '';
    $('btnCashCancelTop').disabled = false;
    $('ticketBigNo').textContent = order.ticketNo;
    const payLabel = order.paymentMethod === 'cash' ? '現金自動找零'
      : order.paymentMethod === 'linepay' ? 'LINE Pay'
      : order.paymentMethod === 'jkopay' ? '街口支付' : '銀行轉帳';
    $('ticketSummary').textContent = payLabel + '｜總計 ' + fmtMoney(order.total) +
      (order.paymentMethod === 'cash' ? '（投入 ' + fmtMoney(order.inserted) + '・找零 ' + fmtMoney(order.change) + '）' : '');

    const bd = order.changeBreakdown || {};
    const keys = Object.keys(bd).map(Number).sort((a, b) => b - a).filter((d) => bd[d] > 0);
    $('ticketChangeDetail').innerHTML = keys.length
      ? '<div class="dispense-tokens" style="justify-content:center;">' +
        keys.map((d) => '<span class="token-chip' + (d >= 100 ? ' bill' : '') + '">' + (d >= 100 ? '💵 $' : '🪙 $') + d + ' × ' + bd[d] + '</span>').join('') +
        '</div>'
      : '';

    try { localStorage.setItem('yzsu_cashpos_print_order', JSON.stringify(order)); } catch (e) {}

    // Auto-return countdown
    let left = state.shopConfig.autoReturnSec || 15;
    $('autoCountdown').textContent = String(left);
    clearInterval(state.autoReturnTimer);
    state.autoReturnTimer = setInterval(() => {
      left -= 1;
      if ($('autoCountdown')) $('autoCountdown').textContent = String(Math.max(0, left));
      if (left <= 0) {
        clearInterval(state.autoReturnTimer);
        closeModal('cashModal');
        setAI('AI 收銀員待命中，歡迎直接點餐', 'idle');
      }
    }, 1000);
    vibrate([12, 50, 18]);
  }

  function openPrintPage(order) {
    try { localStorage.setItem('yzsu_cashpos_print_order', JSON.stringify(order)); } catch (e) {}
    W.open('./print.html', '_blank', 'noopener');
  }

  /* --- Mobile Payment --- */
  function sampleQrSvg(label) {
    return '<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="範例收款 QR Code">' +
      '<rect width="200" height="200" fill="#fff"/>' +
      '<rect x="14" y="14" width="52" height="52" fill="none" stroke="#111" stroke-width="8"/>' +
      '<rect x="28" y="28" width="24" height="24" fill="#111"/>' +
      '<rect x="134" y="14" width="52" height="52" fill="none" stroke="#111" stroke-width="8"/>' +
      '<rect x="148" y="28" width="24" height="24" fill="#111"/>' +
      '<rect x="14" y="134" width="52" height="52" fill="none" stroke="#111" stroke-width="8"/>' +
      '<rect x="28" y="148" width="24" height="24" fill="#111"/>' +
      '<rect x="84" y="20" width="12" height="12" fill="#111"/><rect x="104" y="20" width="12" height="12" fill="#111"/>' +
      '<rect x="84" y="42" width="12" height="24" fill="#111"/><rect x="104" y="54" width="12" height="12" fill="#111"/>' +
      '<rect x="20" y="84" width="24" height="12" fill="#111"/><rect x="54" y="84" width="24" height="24" fill="#111"/>' +
      '<rect x="88" y="84" width="24" height="24" fill="#E0691F"/><rect x="122" y="84" width="24" height="12" fill="#111"/>' +
      '<rect x="156" y="84" width="28" height="24" fill="#111"/><rect x="88" y="120" width="16" height="16" fill="#111"/>' +
      '<rect x="114" y="116" width="24" height="24" fill="#111"/><rect x="148" y="122" width="26" height="16" fill="#111"/>' +
      '<rect x="84" y="150" width="28" height="28" fill="#111"/><rect x="124" y="154" width="18" height="24" fill="#111"/>' +
      '<rect x="154" y="150" width="28" height="28" fill="#111"/>' +
      '</svg>' +
      '<div style="font-weight:900;font-size:15px;margin-top:8px;">' + esc(label) + '（範例 QR Code）</div>' +
      '<div style="font-size:12px;color:#666;margin-top:2px;">請至「🔒 老闆後台 → 收款碼設定」上傳您的真實收款碼</div>';
  }

  function renderMobilePayQr() {
    const names = { linepay: 'LINE Pay 收款碼', jkopay: '街口支付收款碼', bank: '銀行轉帳收款碼' };
    const img = state.paymentQRs[state.activeQrTab];
    const frame = $('qrDisplayFrame');
    if (img) {
      frame.innerHTML = '<img src="' + esc(img) + '" alt="' + esc(names[state.activeQrTab]) + '">' +
        '<div style="font-weight:800;margin-top:8px;">請掃描 ' + esc(names[state.activeQrTab]) + '</div>';
    } else {
      frame.innerHTML = sampleQrSvg(names[state.activeQrTab]);
    }
    D.querySelectorAll('.qr-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.qr === state.activeQrTab);
    });
  }

  function startMobileCheckout() {
    if (!state.cart.length || state.busyLock) return;
    closeModal('mobileCartModal');
    $('mobilePayAmount').textContent = fmtMoney(cartTotal());
    renderMobilePayQr();
    openModal('mobilePayModal');
  }

  /* --- Owner PIN --- */
  function openPinModal() {
    state.pinBuffer = '';
    $('pinError').textContent = '';
    updatePinDots();
    openModal('pinModal');
  }

  function updatePinDots() {
    const dots = $('pinDots').querySelectorAll('.pin-dot');
    dots.forEach((d, i) => d.classList.toggle('filled', i < state.pinBuffer.length));
  }

  function renderPinKeypad() {
    const keys = ['1','2','3','4','5','6','7','8','9','清除','0','⌫'];
    $('pinGrid').innerHTML = keys.map((k) =>
      '<button class="pin-key" type="button" data-pinkey="' + k + '">' + k + '</button>'
    ).join('');
  }

  function handlePinKey(k) {
    if (k === '清除') { state.pinBuffer = ''; $('pinError').textContent = ''; updatePinDots(); return; }
    if (k === '⌫') { state.pinBuffer = state.pinBuffer.slice(0, -1); updatePinDots(); return; }
    if (state.pinBuffer.length >= 4) return;
    state.pinBuffer += k;
    updatePinDots();
    if (state.pinBuffer.length === 4) {
      if (state.pinBuffer === String(state.shopConfig.pin || '1234')) {
        closeModal('pinModal');
        setTimeout(() => {
          renderBackend();
          openModal('backendModal');
        }, 160);
      } else {
        audio.playError();
        $('pinError').textContent = '密碼錯誤，請再試一次（試用預設：1234）';
        state.pinBuffer = '';
        updatePinDots();
      }
    }
  }

  /* --- Owner Backend Rendering --- */
  function renderBackend() {
    D.querySelectorAll('.backend-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.btab === state.activeBackendTab);
    });
    const box = $('backendContent');
    if (state.activeBackendTab === 'dashboard') box.innerHTML = renderDashboardTab();
    else if (state.activeBackendTab === 'cashbox') box.innerHTML = renderCashboxTab();
    else if (state.activeBackendTab === 'menu') box.innerHTML = renderMenuTab();
    else if (state.activeBackendTab === 'qrs') box.innerHTML = renderQrsTab();
    else if (state.activeBackendTab === 'system') box.innerHTML = renderSystemTab();
  }

  function buildDailySummary() {
    const today = DB.todayStr();
    const todayOrders = state.orders.filter((o) => o.dateStr === today);
    const totalRev = todayOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const cashOrders = todayOrders.filter((o) => o.paymentMethod === 'cash');
    const qrOrders = todayOrders.filter((o) => o.paymentMethod !== 'cash');
    const cashRev = cashOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const qrRev = totalRev - cashRev;
    const cashIn = cashOrders.reduce((sum, o) => sum + (Number(o.inserted) || Number(o.total) || 0), 0);
    const changeOut = cashOrders.reduce((sum, o) => sum + (Number(o.change) || 0), 0);
    const changeByDenom = {};
    cashOrders.forEach((o) => {
      Object.keys(o.changeBreakdown || {}).forEach((d) => {
        changeByDenom[d] = (changeByDenom[d] || 0) + (Number(o.changeBreakdown[d]) || 0);
      });
    });
    const rank = {};
    todayOrders.forEach((o) => (o.items || []).forEach((it) => {
      const r = rank[it.name] || (rank[it.name] = { name: it.name, qty: 0, amount: 0 });
      r.qty += Number(it.qty) || 0;
      r.amount += (Number(it.price) || 0) * (Number(it.qty) || 0);
    }));
    const ranking = Object.values(rank).sort((x, y) => y.qty - x.qty || y.amount - x.amount);
    return {
      date: today,
      shopName: state.shopConfig.shopName,
      orderCount: todayOrders.length,
      totalRevenue: totalRev,
      avgOrder: todayOrders.length ? Math.round(totalRev / todayOrders.length) : 0,
      cash: { count: cashOrders.length, revenue: cashRev, inserted: cashIn, changeOut, net: cashIn - changeOut, changeByDenom },
      qr: { count: qrOrders.length, revenue: qrRev },
      ranking,
      cashboxInventory: Object.assign({}, state.cashboxInventory),
      orders: todayOrders
    };
  }

  function dailySummaryText(d) {
    const lines = [];
    lines.push('【' + d.shopName + '】' + d.date + ' 收攤日結');
    lines.push('總單數：' + d.orderCount + ' 單');
    lines.push('總營收：' + fmtMoney(d.totalRevenue));
    lines.push('平均客單價：' + fmtMoney(d.avgOrder));
    lines.push('現金單：' + d.cash.count + ' 單・' + fmtMoney(d.cash.revenue));
    lines.push('線上 QR 單：' + d.qr.count + ' 單・' + fmtMoney(d.qr.revenue));
    lines.push('—— 現金流對帳 ——');
    lines.push('收進現金：' + fmtMoney(d.cash.inserted));
    lines.push('自動找零吐出：' + fmtMoney(d.cash.changeOut));
    lines.push('櫃內淨增現金：' + fmtMoney(d.cash.net));
    const inv = d.cashboxInventory;
    lines.push('零錢庫存：100元 ' + (inv[100] || 0) + ' 張／50元 ' + (inv[50] || 0) + ' 枚／10元 ' + (inv[10] || 0) + ' 枚／5元 ' + (inv[5] || 0) + ' 枚／1元 ' + (inv[1] || 0) + ' 枚');
    lines.push('—— 熱賣排行 ——');
    if (!d.ranking.length) lines.push('（今日尚無銷售）');
    d.ranking.slice(0, 10).forEach((r, i) => lines.push((i + 1) + '. ' + shortName(r.name) + ' ×' + r.qty + '・' + fmtMoney(r.amount)));
    return lines.join('\n');
  }

  function renderDashboardTab() {
    const d = buildDailySummary();
    const todayOrders = d.orders;
    const inv = state.cashboxInventory;
    const tier = state.shopConfig.machineTier;
    const thresholds = { 100: 5, 50: 10, 10: 20, 5: 10, 1: 15 };
    const cashPct = d.totalRevenue ? Math.round(d.cash.revenue / d.totalRevenue * 100) : 0;

    const coinCells = [100, 50, 10].map((dn) => {
      const cnt = Number(inv[dn]) || 0;
      const na = dn === 100 && tier === 'standard';
      const low = !na && cnt < thresholds[dn];
      return '<div class="coin-cell' + (low ? ' low' : '') + '">' +
        '<div class="d">' + dn + ' 元' + (dn === 100 ? '鈔' : '硬幣') + '</div>' +
        '<div class="n">' + (na ? '—' : cnt) + '</div>' +
        '<div class="w">' + (na ? '<span style="color:var(--muted);">標準版不退百鈔</span>' : (low ? '⚠️ 應補 ' + (thresholds[dn] - cnt) + (dn === 100 ? ' 張' : ' 枚') : '')) + '</div>' +
      '</div>';
    }).join('');
    const smallLow = [5, 1].filter((dn) => (Number(inv[dn]) || 0) < thresholds[dn]).map((dn) => dn + ' 元剩 ' + (Number(inv[dn]) || 0) + ' 枚');

    const maxQty = d.ranking.length ? d.ranking[0].qty : 1;
    const rankHtml = d.ranking.length
      ? d.ranking.slice(0, 8).map((r, i) =>
        '<div class="rank-row' + (i === 0 ? ' top' : '') + '">' +
          '<span class="rank-no">' + (i + 1) + '</span>' +
          '<div><div class="rank-name"><span>' + esc(r.name) + '</span><span style="color:var(--muted);">×' + r.qty + '</span></div>' +
          '<div class="rank-bar"><div class="rank-fill" style="width:' + Math.max(6, Math.round(r.qty / maxQty * 100)) + '%;animation-delay:' + i * 60 + 'ms"></div></div></div>' +
          '<strong style="color:var(--brand);font-size:16px;">' + fmtMoney(r.amount) + '</strong>' +
        '</div>').join('')
      : '<div class="cart-empty" style="padding:18px;">今日尚無銷售紀錄</div>';

    const ordersHtml = todayOrders.length
      ? todayOrders.slice(0, 30).map((o) => {
          const itemsDesc = (o.items || []).map((it) => it.name + '×' + it.qty).join('、');
          const payTag = o.paymentMethod === 'cash' ? '💵 現金' : '📱 行動支付';
          return '<div class="order-row">' +
            '<div>' +
              '<strong>' + esc(o.ticketNo) + '</strong> <span class="badge badge-green">' + payTag + '</span> ' +
              '<span style="font-size:12px;color:var(--muted);">' + esc(o.timeStr) + '</span>' +
              '<div style="font-size:13px;color:var(--muted);margin-top:2px;">' + esc(itemsDesc) + '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
              '<strong style="font-size:17px;color:var(--brand);">' + fmtMoney(o.total) + '</strong>' +
              '<button class="btn-sm" type="button" data-reprint="' + esc(o.id) + '">🖨️ 補印 58mm</button>' +
            '</div>' +
          '</div>';
        }).join('')
      : '<div class="cart-empty">今日還沒有訂單，回到點餐主頁試試模擬投幣找零吧！</div>';

    return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">' +
        '<h4 style="margin:0;font-size:19px;">🧾 收攤日結與現金對帳 <span style="font-size:13px;color:var(--muted);font-weight:700;">' + esc(d.date) + '</span></h4>' +
      '</div>' +
      '<div class="kpi-grid five">' +
        '<div class="kpi-card"><div class="k">今日總單數</div><div class="v">' + d.orderCount + ' 單</div></div>' +
        '<div class="kpi-card accent"><div class="k">今日總營收</div><div class="v">' + fmtMoney(d.totalRevenue) + '</div></div>' +
        '<div class="kpi-card"><div class="k">平均客單價</div><div class="v">' + fmtMoney(d.avgOrder) + '</div></div>' +
        '<div class="kpi-card green"><div class="k">💵 現金單（' + d.cash.count + ' 單）</div><div class="v">' + fmtMoney(d.cash.revenue) + '</div></div>' +
        '<div class="kpi-card"><div class="k">📱 線上 QR 單（' + d.qr.count + ' 單）</div><div class="v" style="color:var(--cyan);">' + fmtMoney(d.qr.revenue) + '</div></div>' +
      '</div>' +
      '<div class="settle-grid">' +
        '<div class="settle-card">' +
          '<h4>💰 現金流對帳</h4>' +
          '<div class="settle-line"><span>今日收進現金總額</span><strong>' + fmtMoney(d.cash.inserted) + '</strong></div>' +
          '<div class="settle-line"><span>自動找零吐出總額</span><strong>−' + fmtMoney(d.cash.changeOut) + '</strong></div>' +
          '<div class="settle-line net"><span>櫃內淨增現金</span><strong>' + fmtMoney(d.cash.net) + '</strong></div>' +
          '<div class="split-bar" aria-hidden="true"><div class="cash" style="width:' + cashPct + '%"></div><div class="qr" style="width:' + (d.totalRevenue ? 100 - cashPct : 0) + '%"></div></div>' +
          '<div class="split-legend"><span><i class="dot" style="background:var(--green)"></i>現金 ' + cashPct + '%</span><span><i class="dot" style="background:var(--cyan)"></i>線上 QR ' + (d.totalRevenue ? 100 - cashPct : 0) + '%</span></div>' +
          '<h4 style="margin-top:14px;">🪙 目前零錢庫存</h4>' +
          '<div class="coin-grid">' + coinCells + '</div>' +
          (smallLow.length ? '<div style="font-size:13px;font-weight:800;color:var(--danger);margin-top:8px;">⚠️ ' + smallLow.join('、') + '，建議補幣</div>' : '') +
        '</div>' +
        '<div class="settle-card">' +
          '<h4>🏆 熱賣品項排行榜</h4>' +
          rankHtml +
        '</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">' +
        '<button id="btnExportDailyJson" class="btn-sm primary" type="button">📤 匯出今日日結摘要（JSON）</button>' +
        '<button id="btnCopyDailyText" class="btn-sm green" type="button">📋 複製純文字帳單（貼到 LINE）</button>' +
        '<button id="btnExportCsv" class="btn-sm" type="button">📥 匯出今日 CSV 帳目</button>' +
        '<button id="btnResetDay" class="btn-sm danger" type="button">🧹 日結歸零（清空訂單與取餐號）</button>' +
      '</div>' +
      '<textarea id="dailyTextPreview" readonly style="display:none;width:100%;min-height:160px;border-radius:12px;border:1.5px solid var(--border);background:var(--surface-2);padding:10px;font-size:14px;margin-bottom:14px;"></textarea>' +
      '<h4 style="margin:0 0 8px;">📜 今日訂單明細</h4>' +
      ordersHtml;
  }

  function renderCashboxTab() {
    const inv = state.cashboxInventory;
    const denoms = [100, 50, 10, 5, 1];
    const thresholds = { 100: 5, 50: 10, 10: 20, 5: 10, 1: 15 };
    const totalCashValue = denoms.reduce((s, d) => s + d * (Number(inv[d]) || 0), 0);
    const tier = state.shopConfig.machineTier;
    const drv = state.shopConfig.hardwareDriver;

    const rows = denoms.map((d) => {
      const cnt = Number(inv[d]) || 0;
      const low = cnt < thresholds[d];
      const disabledInStd = d === 100 && tier === 'standard';
      return '<div class="inv-row">' +
        '<div class="inv-left">' +
          '<span class="inv-badge' + (d >= 100 ? ' bill' : '') + '">NT$' + d + '</span>' +
          '<div>' +
            '<div style="font-weight:900;">剩餘 ' + cnt + (d >= 100 ? ' 張' : ' 枚') + '（' + fmtMoney(d * cnt) + '）</div>' +
            '<div style="font-size:12px;color:var(--muted);">' +
              (disabledInStd ? '目前為標準版（純硬幣模式，不退百鈔）' : (low ? '<span style="color:var(--danger);font-weight:800;">⚠️ 低庫存提醒，建議補幣</span>' : '庫存水位正常')) +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="inv-controls">' +
          '<button class="btn-sm" type="button" data-inv-add="' + d + '" data-delta="10">＋10</button>' +
          '<button class="btn-sm" type="button" data-inv-add="' + d + '" data-delta="50">＋50</button>' +
          '<input class="inv-input" type="number" min="0" max="9999" inputmode="numeric" data-inv-set="' + d + '" value="' + cnt + '">' +
        '</div>' +
      '</div>';
    }).join('');

    return '<div class="kpi-grid">' +
        '<div class="kpi-card green"><div class="k">機內找零總金額（範例水位）</div><div class="v">' + fmtMoney(totalCashValue) + '</div></div>' +
        '<div class="kpi-card"><div class="k">找零機型設定</div><div class="v" style="font-size:18px;">' + (tier === 'flagship' ? '旗艦版（百鈔＋硬幣）' : '標準版（純硬幣）') + '</div></div>' +
      '</div>' +
      '<div class="form-grid">' +
        '<div class="field"><label>機型找零模式</label>' +
          '<select id="selMachineTier">' +
            '<option value="standard"' + (tier === 'standard' ? ' selected' : '') + '>標準版：僅退硬幣（50 / 10 / 5 / 1）</option>' +
            '<option value="flagship"' + (tier === 'flagship' ? ' selected' : '') + '>旗艦版：含百鈔＋硬幣（100 / 50 / 10 / 5 / 1）</option>' +
          '</select>' +
        '</div>' +
        '<div class="field"><label>硬體驅動模式（CashboxHAL）</label>' +
          '<select id="selHardwareDriver">' +
            '<option value="simulation"' + (drv === 'simulation' ? ' selected' : '') + '>模擬試用模式（免費免硬體）</option>' +
            '<option value="usb_serial"' + (drv === 'usb_serial' ? ' selected' : '') + '>USB 硬體模式（微勤電機 ESP32 預留）</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">' +
        '<button id="btnRefillDefault" class="btn-sm primary" type="button">🪙 一鍵補滿標準水位</button>' +
        '<button id="btnTestUsb" class="btn-sm" type="button">🔌 測試 USB 硬體連線</button>' +
      '</div>' +
      rows;
  }

  function draftFromItem(item) {
    if (!item) {
      return [
        { group: '辣度', multi: false, required: true, choices: [{ label: '不辣', price: 0 }, { label: '小辣', price: 0 }, { label: '中辣', price: 0 }, { label: '大辣', price: 0 }], default: '小辣' },
        { group: '加料', multi: true, required: false, choices: [{ label: '加起司', price: 15 }, { label: '加蛋', price: 15 }, { label: '加蒜酥', price: 10 }] }
      ];
    }
    return normGroups(item).map((g) => ({ group: g.group, multi: g.multi, required: g.required, choices: g.choices.map((c) => ({ label: c.label, price: c.price })), default: g.default }));
  }

  function ensureDraft(editing) {
    const key = editing ? editing.id : '__new__';
    if (state.draftForId !== key || !state.draftOptions) {
      state.draftForId = key;
      state.draftOptions = draftFromItem(editing);
    }
    return state.draftOptions;
  }

  function renderModifierEditor(editing) {
    const draft = ensureDraft(editing);
    const groupsHtml = draft.map((g, gi) =>
      '<div class="mod-group">' +
        '<div class="mod-group-head">' +
          '<input type="text" maxlength="12" data-mg-name="' + gi + '" value="' + esc(g.group) + '" placeholder="群組名稱，例如：辣度" aria-label="群組名稱" style="flex:1;min-width:120px;">' +
          '<div class="mod-seg" role="group" aria-label="選擇方式">' +
            '<button type="button" class="' + (!g.multi ? 'active' : '') + '" data-mg-type="' + gi + '" data-val="single">擇 1</button>' +
            '<button type="button" class="' + (g.multi ? 'active' : '') + '" data-mg-type="' + gi + '" data-val="multi">可複選</button>' +
          '</div>' +
          (!g.multi ? '<label class="mod-check"><input type="checkbox" data-mg-req="' + gi + '"' + (g.required ? ' checked' : '') + '> 必選</label>' : '') +
          '<button class="btn-sm danger" type="button" data-mg-del="' + gi + '">刪除群組</button>' +
        '</div>' +
        g.choices.map((c, ci) =>
          '<div class="mod-choice">' +
            '<input type="text" maxlength="16" data-mc-label="' + gi + ':' + ci + '" value="' + esc(c.label) + '" placeholder="選項，例如：加起司" aria-label="選項名稱" style="flex:1;min-width:120px;">' +
            '<span style="font-weight:800;font-size:14px;color:var(--muted);">加價 NT$</span>' +
            '<input type="number" min="0" inputmode="numeric" data-mc-price="' + gi + ':' + ci + '" value="' + (c.price || 0) + '" aria-label="加價金額" style="width:84px;">' +
            (!g.multi ? '<label class="mod-check"><input type="radio" name="mgdef' + gi + '" data-mc-default="' + gi + ':' + ci + '"' + (g.default === c.label ? ' checked' : '') + '> 預設</label>' : '') +
            '<button class="btn-sm danger" type="button" data-mc-del="' + gi + ':' + ci + '">✕</button>' +
          '</div>').join('') +
        '<button class="btn-sm" type="button" data-mc-add="' + gi + '">＋ 新增選項</button>' +
      '</div>').join('');
    return '<div class="mod-editor">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">' +
        '<strong style="font-size:16px;">🌶️ 客製選項（加辣／加料／份量）' + (editing ? '：' + esc(editing.name) : '：新品項') + '</strong>' +
        '<button id="btnAddModGroup" class="btn-sm primary" type="button">＋ 新增客製群組</button>' +
      '</div>' +
      '<div style="font-size:13px;color:var(--muted);margin-bottom:10px;">「擇 1」適合辣度、甜度、份量；「可複選」適合加料。加價填 0 代表不加錢。修改後請按上方「' + (editing ? '💾 更新品項' : '➕ 加入菜單') + '」儲存。</div>' +
      (groupsHtml || '<div style="font-size:14px;color:var(--muted);padding:8px 0;">目前沒有客製選項，客人點這道菜會直接加入購物車。</div>') +
    '</div>';
  }

  function draftToOptions() {
    return (state.draftOptions || []).map((g) => {
      const choices = g.choices.filter((c) => String(c.label || '').trim()).map((c) => {
        const label = String(c.label).trim();
        const price = Math.max(0, Math.round(Number(c.price) || 0));
        return price > 0 ? { label, price } : label;
      });
      const out = { group: String(g.group || '').trim() || '客製', choices };
      if (g.multi) out.type = 'multi';
      else { out.type = 'single'; out.required = !!g.required; }
      if (!g.multi) {
        const labels = choices.map((c) => (typeof c === 'object' ? c.label : c));
        out.default = labels.includes(g.default) ? g.default : labels[0];
      }
      return out;
    }).filter((g) => g.choices.length);
  }

  function renderMenuTab() {
    const cfg = state.shopConfig;
    const editing = state.editingMenuId ? state.menuItems.find((m) => m.id === state.editingMenuId) : null;

    const soldCount = state.menuItems.filter((m) => m.soldOut).length;
    const menuRows = state.menuItems.map((m) => {
      const gc = normGroups(m).length;
      return '<div class="admin-menu-row' + (m.soldOut ? ' is-sold' : '') + '">' +
        '<div>' +
          '<strong>' + esc(m.emoji || '🍢') + ' ' + esc(m.name) + '</strong> ' +
          '<span class="badge badge-brand">$' + m.price + '</span> ' +
          '<span style="font-size:12px;color:var(--muted);">' + esc(m.category) + '</span> ' +
          '<span class="badge" style="background:var(--cyan-soft);color:var(--cyan);">客製 ' + gc + ' 組</span>' +
          (m.soldOut ? ' <span class="badge badge-danger">今日售完</span>' : '') +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">' +
          '<button class="sold-switch ' + (m.soldOut ? 'off' : 'on') + '" type="button" role="switch" aria-checked="' + (!m.soldOut) + '" data-toggle-sold="' + esc(m.id) + '" aria-label="' + esc(m.name) + '：' + (m.soldOut ? '今日售完，點擊恢復供應' : '供應中，點擊設為今日售完') + '">' +
            '<span class="knob-track" aria-hidden="true"></span><span>' + (m.soldOut ? '今日售完' : '供應中') + '</span>' +
          '</button>' +
          '<button class="btn-sm" type="button" data-edit-item="' + esc(m.id) + '">✏️ 編輯</button>' +
          '<button class="btn-sm danger" type="button" data-del-item="' + esc(m.id) + '">刪除</button>' +
        '</div>' +
      '</div>';
    }).join('');

    return '<h4 style="margin:0 0 10px;">🏪 店鋪基本設定</h4>' +
      '<div class="form-grid">' +
        '<div class="field"><label>店名</label><input id="inpShopName" type="text" value="' + esc(cfg.shopName) + '"></div>' +
        '<div class="field"><label>副標題</label><input id="inpShopSub" type="text" value="' + esc(cfg.subtitle) + '"></div>' +
        '<div class="field"><label>首頁公告（留白則隱藏）</label><input id="inpShopAnn" type="text" value="' + esc(cfg.announcement) + '"></div>' +
        '<div class="field"><label>老闆後台 PIN 碼（4 碼數字）</label><input id="inpShopPin" type="text" maxlength="4" inputmode="numeric" value="' + esc(cfg.pin) + '"></div>' +
      '</div>' +
      '<div class="switch-row">' +
        '<div><strong>🔥 爆單延後 +10 分鐘提示</strong><div style="font-size:12px;color:var(--muted);">開啟後首頁頂部顯示爆單等候提醒</div></div>' +
        '<button id="btnToggleBusy" class="toggle-btn' + (cfg.busyDelayMin > 0 ? ' on' : '') + '" type="button" aria-label="切換爆單延後10分鐘"></button>' +
      '</div>' +
      '<button id="btnSaveShop" class="btn-sm primary" type="button" style="margin-bottom:18px;">💾 儲存店鋪設定</button>' +

      '<h4 style="margin:0 0 10px;">' + (editing ? '✏️ 編輯品項：' + esc(editing.name) : '➕ 新增菜單品項') + '</h4>' +
      '<div class="form-grid">' +
        '<div class="field"><label>品項名稱</label><input id="inpItemName" type="text" placeholder="例如：手工黑輪" value="' + esc(editing ? editing.name : '') + '"></div>' +
        '<div class="field"><label>分類</label><input id="inpItemCat" type="text" placeholder="炸物招牌 / 人氣點心 / 清涼飲品" value="' + esc(editing ? editing.category : '炸物招牌') + '"></div>' +
        '<div class="field"><label>價格（NT$）</label><input id="inpItemPrice" type="number" min="1" inputmode="numeric" placeholder="50" value="' + (editing ? editing.price : '') + '"></div>' +
        '<div class="field"><label>圖示 Emoji</label><input id="inpItemEmoji" type="text" maxlength="4" value="' + esc(editing ? (editing.emoji || '🍢') : '🍢') + '"></div>' +
        '<div class="field"><label>簡短說明</label><input id="inpItemDesc" type="text" placeholder="現炸酥脆、香氣十足" value="' + esc(editing ? (editing.desc || '') : '') + '"></div>' +
        '<div class="field"><label>品項圖片（自動壓縮存本機）</label><input id="inpItemImg" type="file" accept="image/*"></div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-bottom:18px;">' +
        '<button id="btnSaveItem" class="btn-sm green" type="button">' + (editing ? '💾 更新品項' : '➕ 加入菜單') + '</button>' +
        (editing ? '<button id="btnCancelEditItem" class="btn-sm" type="button">取消編輯</button>' : '') +
      '</div>' +
      renderModifierEditor(editing) +
      '<div class="sold-toolbar">' +
        '<h4 style="margin:0;">📋 現有菜單（共 ' + state.menuItems.length + ' 項' + (soldCount ? '・今日售完 ' + soldCount + ' 項' : '') + '）</h4>' +
        '<button id="btnRestoreAllSold" class="btn-sm green" type="button"' + (soldCount ? '' : ' disabled') + '>🔄 全部恢復供應</button>' +
      '</div>' +
      '<div style="font-size:13px;color:var(--muted);margin-bottom:8px;">每道菜旁邊的開關按一下就能切換「供應中／今日售完」；售完的菜前台會變灰鎖住，資料與照片都保留，隔天開攤按「全部恢復供應」即可。</div>' +
      menuRows;
  }

  function renderQrsTab() {
    const slots = [
      { key: 'linepay', label: 'LINE Pay 收款 QR Code' },
      { key: 'jkopay', label: '街口支付收款 QR Code' },
      { key: 'bank', label: '銀行轉帳收款 QR Code' }
    ];
    return '<p style="font-size:14px;color:var(--muted);margin-top:0;">上傳的收款碼只會儲存在您這台平板／手機本機（IndexedDB），斷網也能顯示給客人掃碼。</p>' +
      '<div class="form-grid">' +
      slots.map((s) => {
        const img = state.paymentQRs[s.key];
        return '<div class="kpi-card" style="text-align:center;">' +
          '<div style="font-weight:900;margin-bottom:8px;">' + s.label + '</div>' +
          (img
            ? '<img src="' + esc(img) + '" alt="' + s.label + '" style="max-width:160px;border-radius:12px;margin-bottom:8px;">'
            : '<div style="padding:22px 8px;color:var(--muted);font-size:13px;">尚未上傳（目前顯示範例碼）</div>') +
          '<div class="field"><input type="file" accept="image/*" data-qr-upload="' + s.key + '"></div>' +
          (img ? '<button class="btn-sm danger" type="button" data-qr-clear="' + s.key + '" style="margin-top:8px;">移除圖片</button>' : '') +
        '</div>';
      }).join('') +
      '</div>';
  }

  function renderSystemTab() {
    const swStatus = ('serviceWorker' in navigator)
      ? (state.swRegistration ? '✅ 離線 Service Worker 已啟用（斷網可用）' : '⏳ Service Worker 初始化中')
      : '⚠️ 此瀏覽器不支援 Service Worker';

    return '<div class="kpi-grid">' +
        '<div class="kpi-card"><div class="k">目前系統版本</div><div class="v">v' + DB.APP_VERSION + '</div></div>' +
        '<div class="kpi-card green"><div class="k">離線引擎狀態</div><div class="v" style="font-size:15px;">' + swStatus + '</div></div>' +
      '</div>' +
      '<div class="switch-row">' +
        '<div><strong>🔄 Wi-Fi 檢查系統更新</strong><div style="font-size:12px;color:var(--muted);">有連 Wi-Fi 時可檢查新版並一鍵更新，絕不覆蓋您的菜單與帳目</div></div>' +
        '<button id="btnCheckUpdate" class="btn-sm primary" type="button">檢查更新</button>' +
      '</div>' +
      '<div id="updateStatusBox" style="font-size:14px;font-weight:700;margin-bottom:14px;color:var(--brand);"></div>' +
      '<h4 style="margin:14px 0 8px;">💾 換平板一秒搬家（JSON 完整備份）</h4>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
        '<button id="btnExportBackup" class="btn-sm green" type="button">📤 匯出設定與菜單 JSON</button>' +
        '<label class="btn-sm" style="display:inline-flex;align-items:center;cursor:pointer;">📥 匯入 JSON 備份<input id="inpImportBackup" type="file" accept="application/json" style="display:none;"></label>' +
      '</div>' +
      '<div style="margin-top:18px;font-size:13px;color:var(--muted);">宇智速免費開源試用版｜需要協助客製或接微勤電機自動找零硬體，請聯繫官方 LINE @551nbgfj。</div>';
  }

  /* --- Wi-Fi Update Check --- */
  async function checkWifiUpdate() {
    const out = $('updateStatusBox');
    if (out) out.textContent = '正在連線檢查最新 version.json…';
    try {
      const res = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const remote = await res.json();
      if (state.swRegistration) {
        await state.swRegistration.update().catch(() => {});
      }
      if (remote.version && remote.version !== DB.APP_VERSION) {
        if (out) {
          out.innerHTML = '🎉 發現新版本 v' + esc(remote.version) + '（' + esc(remote.notes || '') + '）' +
            ' <button id="btnApplyUpdate" class="btn-sm green" type="button" style="margin-left:8px;">一鍵更新（保留菜單與帳目）</button>';
        }
      } else {
        if (out) out.textContent = '✅ 目前已是最新版本 v' + DB.APP_VERSION + '（' + (remote.buildDate || '') + '），本機資料完整無異動。';
      }
    } catch (e) {
      if (out) out.textContent = '📡 目前沒有網路連線，請連上 Wi-Fi 後再檢查更新（離線期間系統照常使用）。';
    }
  }

  /* --- PWA Install Guide --- */
  function openInstallModal() {
    const body = $('installModalBody');
    const isStandalone = W.matchMedia('(display-mode: standalone)').matches || W.navigator.standalone === true;
    if (isStandalone) {
      body.innerHTML = '<div class="badge badge-green">✅ 您已經在使用獨立離線 App 模式！</div><p>平常在夜市斷網也能照常點餐與自動找零。</p>';
    } else if (state.deferredInstallPrompt) {
      body.innerHTML = '<p>點擊下方按鈕，直接把本系統安裝到平板／手機主畫面，免進商店、斷網也能開！</p>' +
        '<button id="btnTriggerNativeInstall" class="btn-cash" type="button" style="width:100%;">📲 一鍵安裝到主畫面</button>';
    } else {
      body.innerHTML =
        '<p><strong>Android 平板／手機（Chrome）：</strong><br>1. 點右上角「⋮」選單<br>2. 選「加到主畫面」或「安裝應用程式」<br>3. 點「安裝」，桌面就會出現圖示，斷網也能開！</p>' +
        '<p><strong>iPhone／iPad（Safari）：</strong><br>1. 點底部（或右上）的「分享 ⬆️」按鈕<br>2. 往下滑選「加入主畫面」<br>3. 點右上角「加入」即完成！</p>';
    }
    openModal('installModal');
  }

  /* --- Global Event Wiring --- */
  function wireEvents() {
    D.addEventListener('compositionstart', () => { state.isComposing = true; });
    D.addEventListener('compositionend', () => { state.isComposing = false; });

    W.addEventListener('online', renderHeader);
    W.addEventListener('offline', renderHeader);

    W.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
    });

    $('btnTheme').addEventListener('click', async () => {
      state.shopConfig.theme = state.shopConfig.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      await DB.saveShopConfig(state.shopConfig);
    });

    $('btnInstall').addEventListener('click', openInstallModal);
    $('btnOwner').addEventListener('click', openPinModal);
    $('btnClearCart').addEventListener('click', () => {
      state.cart = [];
      renderCart();
      showToast('已清空點餐明細');
    });

    $('btnPayCash').addEventListener('click', startCashCheckout);
    $('btnPayMobile').addEventListener('click', startMobileCheckout);
    $('btnOpenMobileCart').addEventListener('click', () => openModal('mobileCartModal'));
    $('btnMobilePayCash').addEventListener('click', startCashCheckout);
    $('btnMobilePayQr').addEventListener('click', startMobileCheckout);

    $('btnConfirmOpt').addEventListener('click', () => {
      const item = state.selectedItemForOpt;
      if (!item) return;
      const mods = collectOptSelection();
      const unit = optUnitPrice();
      const custom = ($('optCustomNote').value || '').trim();
      const parts = mods.map((m) => m.label + (m.price > 0 ? ' +NT$' + m.price : ''));
      if (custom) parts.push(custom);
      const before = state.cart.length;
      addToCart(item, parts.join('／'), unit, mods);
      const line = state.cart.find((c) => c.key === item.id + '::' + parts.join('／'));
      if (line && custom) line.customNote = custom;
      renderCart();
      closeModal('optModal');
    });

    $('btnRefundCash').addEventListener('click', async () => {
      if (state.cashSession && state.cashSession.inserted > 0) {
        await getDriver().refund(state.cashSession.inserted);
        showToast('已退回 ' + fmtMoney(state.cashSession.inserted));
      }
      clearInterval(state.autoReturnTimer);
      closeModal('cashModal');
    });
    $('btnCashCancelTop').addEventListener('click', () => {
      clearInterval(state.autoReturnTimer);
      closeModal('cashModal');
    });

    $('btnPrintTicket').addEventListener('click', () => {
      if (state.cashSession && state.cashSession.completedOrder) {
        clearInterval(state.autoReturnTimer);
        openPrintPage(state.cashSession.completedOrder);
      }
    });
    $('btnNextCustomer').addEventListener('click', () => {
      clearInterval(state.autoReturnTimer);
      closeModal('cashModal');
    });

    $('btnConfirmMobilePay').addEventListener('click', async () => {
      if (state.busyLock || !state.cart.length) return;
      state.busyLock = true;
      $('btnConfirmMobilePay').disabled = true;
      try {
        const order = await finalizeOrder(state.activeQrTab, cartTotal(), 0, {});
        audio.playSuccess();
        setAI('行動支付收款完成，取餐單 #' + order.ticketNo + ' 已產生', 'done');
        closeModal('mobilePayModal');
        state.cashSession = { total: order.total, inserted: order.total, dispensing: false, completedOrder: order };
        setTimeout(() => {
          openModal('cashModal');
          showTicketScreen(order);
        }, 180);
      } finally {
        state.busyLock = false;
        $('btnConfirmMobilePay').disabled = false;
      }
    });

    // Delegated clicks
    D.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target && e.target.classList && e.target.classList.contains('menu-card') ? e.target : null;
      if (card && card.dataset.add) {
        e.preventDefault();
        const item = state.menuItems.find((m) => m.id === card.dataset.add);
        if (item && !item.soldOut) openOptionModal(item);
      }
    });

    D.addEventListener('click', async (e) => {
      let t = e.target.closest('button');
      if (!t) {
        const card = e.target.closest('.menu-card[data-add]');
        if (card) t = card;
      }
      if (!t) return;

      if (t.dataset.close) { closeModal(t.dataset.close); return; }
      if (t.dataset.cat) { state.activeCategory = t.dataset.cat; renderCategories(); renderMenu(); return; }
      if (t.id === 'btnQuickReorder' && state.lastOrder && state.lastOrder.items) {
        state.lastOrder.items.forEach((it) => {
          const live = state.menuItems.find((m) => m.id === it.id && !m.soldOut);
          if (live) {
            for (let i = 0; i < (it.qty || 1); i++) addToCart(live, it.note || '', it.price, it.mods);
          }
        });
        showToast('⚡ 已為您帶入上次點餐內容！');
        return;
      }
      if (t.dataset.add) {
        const item = state.menuItems.find((m) => m.id === t.dataset.add);
        if (item && !item.soldOut) openOptionModal(item);
        else if (item && item.soldOut) { showToast(shortName(item.name) + ' 今日售完，請選其他品項'); setAI('「' + shortName(item.name) + '」今日售完了，幫您看看其他品項', 'warn', 4000); }
        return;
      }
      if (t.dataset.qtyMinus) { updateCartQty(t.dataset.qtyMinus, -1); return; }
      if (t.dataset.qtyPlus) { updateCartQty(t.dataset.qtyPlus, 1); return; }
      if (t.dataset.optgroup) {
        const g = t.dataset.optgroup;
        if (t.dataset.optmulti === '1') {
          const arr = Array.isArray(state.selectedOpts[g]) ? state.selectedOpts[g].slice() : [];
          const i = arr.indexOf(t.dataset.optval);
          if (i >= 0) arr.splice(i, 1); else arr.push(t.dataset.optval);
          state.selectedOpts[g] = arr;
        } else {
          state.selectedOpts[g] = t.dataset.optval;
        }
        renderOptGroups();
        return;
      }
      if (t.dataset.insert) {
        await handleInsertMoney(Number(t.dataset.insert));
        return;
      }
      if (t.dataset.qr) {
        state.activeQrTab = t.dataset.qr;
        renderMobilePayQr();
        return;
      }
      if (t.dataset.pinkey) { handlePinKey(t.dataset.pinkey); return; }
      if (t.dataset.btab) { state.activeBackendTab = t.dataset.btab; renderBackend(); return; }

      // Backend actions
      if (t.dataset.reprint) {
        const ord = state.orders.find((o) => o.id === t.dataset.reprint);
        if (ord) openPrintPage(ord);
        return;
      }
      if (t.id === 'btnExportCsv') {
        const today = DB.todayStr();
        const csv = DB.exportOrdersCSV(state.orders.filter((o) => o.dateStr === today));
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const a = D.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '夜市帳目_' + today + '.csv';
        a.click();
        showToast('已匯出今日 CSV 帳目');
        return;
      }
      if (t.id === 'btnResetDay') {
        if (!W.confirm('確定要執行日結歸零？將清空今日訂單紀錄並把取餐號重設回 A001。')) return;
        const today = DB.todayStr();
        state.orders = state.orders.filter((o) => o.dateStr !== today);
        state.shopConfig.ticketSeq = 0;
        await Promise.all([DB.saveOrders(state.orders), DB.saveShopConfig(state.shopConfig)]);
        renderBackend();
        showToast('已完成日結歸零');
        return;
      }
      if (t.dataset.invAdd) {
        const d = Number(t.dataset.invAdd);
        const delta = Number(t.dataset.delta);
        state.cashboxInventory[d] = Math.max(0, (Number(state.cashboxInventory[d]) || 0) + delta);
        await DB.saveCashboxInventory(state.cashboxInventory);
        renderBackend();
        showToast('已補幣 NT$' + d + ' ＋' + delta);
        return;
      }
      if (t.id === 'btnRefillDefault') {
        state.cashboxInventory = Object.assign({}, DB.DEFAULT_CASHBOX_INVENTORY);
        await DB.saveCashboxInventory(state.cashboxInventory);
        renderBackend();
        showToast('已補滿標準找零水位');
        return;
      }
      if (t.id === 'btnTestUsb') {
        const res = await usbDriver.connect();
        showToast(res.message);
        return;
      }
      if (t.id === 'btnToggleBusy') {
        state.shopConfig.busyDelayMin = state.shopConfig.busyDelayMin > 0 ? 0 : 10;
        await DB.saveShopConfig(state.shopConfig);
        renderHeader();
        renderBackend();
        showToast(state.shopConfig.busyDelayMin > 0 ? '已開啟爆單 +10 分鐘提示' : '已關閉爆單提示');
        return;
      }
      if (t.id === 'btnSaveShop') {
        const pin = ($('inpShopPin').value || '').trim();
        if (!/^d{4}$/.test(pin)) { showToast('PIN 碼需為 4 位數字'); return; }
        state.shopConfig.shopName = ($('inpShopName').value || '').trim() || state.shopConfig.shopName;
        state.shopConfig.subtitle = ($('inpShopSub').value || '').trim();
        state.shopConfig.announcement = ($('inpShopAnn').value || '').trim();
        state.shopConfig.pin = pin;
        await DB.saveShopConfig(state.shopConfig);
        renderHeader();
        showToast('已儲存店鋪設定');
        return;
      }
      if (t.dataset.toggleSold) {
        const item = state.menuItems.find((m) => m.id === t.dataset.toggleSold);
        if (item) {
          item.soldOut = !item.soldOut;
          await DB.saveMenuItems(state.menuItems);
          renderMenu();
          renderBackend();
          showToast(item.name + (item.soldOut ? ' 已設為今日售完' : ' 已恢復供應'));
          setAI('老闆已將「' + shortName(item.name) + '」' + (item.soldOut ? '設為今日售完' : '恢復供應'), item.soldOut ? 'warn' : 'done', 5000);
        }
        return;
      }
      if (t.dataset.editItem) {
        state.editingMenuId = t.dataset.editItem;
        state.draftForId = null;
        renderBackend();
        const ed = D.querySelector('.mod-editor');
        if (ed) ed.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        return;
      }
      if (t.id === 'btnCancelEditItem') {
        state.editingMenuId = null;
        state.draftForId = null;
        renderBackend();
        return;
      }
      if (t.id === 'btnRestoreAllSold') {
        let n = 0;
        state.menuItems.forEach((m) => { if (m.soldOut) { m.soldOut = false; n++; } });
        await DB.saveMenuItems(state.menuItems);
        renderMenu();
        renderBackend();
        showToast('已全部恢復供應（' + n + ' 項）');
        return;
      }

      // v2：客製群組編輯器
      if (t.id === 'btnAddModGroup') {
        ensureDraft(state.editingMenuId ? state.menuItems.find((m) => m.id === state.editingMenuId) : null);
        state.draftOptions.push({ group: '新群組', multi: false, required: false, choices: [{ label: '選項一', price: 0 }], default: '選項一' });
        renderBackend();
        return;
      }
      if (t.dataset.mgDel != null) {
        state.draftOptions.splice(Number(t.dataset.mgDel), 1);
        renderBackend();
        return;
      }
      if (t.dataset.mgType != null) {
        const g = state.draftOptions[Number(t.dataset.mgType)];
        if (g) { g.multi = t.dataset.val === 'multi'; if (g.multi) g.required = false; }
        renderBackend();
        return;
      }
      if (t.dataset.mcAdd != null) {
        const g = state.draftOptions[Number(t.dataset.mcAdd)];
        if (g) g.choices.push({ label: '', price: 0 });
        renderBackend();
        return;
      }
      if (t.dataset.mcDel != null) {
        const [gi, ci] = t.dataset.mcDel.split(':').map(Number);
        if (state.draftOptions[gi]) state.draftOptions[gi].choices.splice(ci, 1);
        renderBackend();
        return;
      }

      if (t.id === 'btnExportDailyJson') {
        const d = buildDailySummary();
        const payload = {
          exportedAt: nowTimeStr(),
          appVersion: DB.APP_VERSION,
          date: d.date,
          shopName: d.shopName,
          orderCount: d.orderCount,
          totalRevenue: d.totalRevenue,
          avgOrder: d.avgOrder,
          cash: d.cash,
          qr: d.qr,
          ranking: d.ranking,
          cashboxInventory: d.cashboxInventory,
          summaryText: dailySummaryText(d)
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = D.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '收攤日結_' + d.date + '.json';
        a.click();
        showToast('已匯出今日日結摘要 JSON');
        return;
      }
      if (t.id === 'btnCopyDailyText') {
        const text = dailySummaryText(buildDailySummary());
        let ok = false;
        try {
          if (navigator.clipboard && W.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
        } catch (e) { ok = false; }
        const ta = $('dailyTextPreview');
        if (!ok && ta) {
          ta.style.display = '';
          ta.value = text;
          ta.focus();
          ta.select();
          try { ok = D.execCommand('copy'); } catch (e) { ok = false; }
        }
        showToast(ok ? '📋 已複製今日日結帳單，可直接貼到 LINE' : '請長按下方文字框全選複製');
        return;
      }

      if (t.dataset.delItem) {
        const item = state.menuItems.find((m) => m.id === t.dataset.delItem);
        if (item && W.confirm('確定要刪除「' + item.name + '」嗎？')) {
          state.menuItems = state.menuItems.filter((m) => m.id !== item.id);
          await DB.saveMenuItems(state.menuItems);
          renderCategories();
          renderMenu();
          renderBackend();
          showToast('已刪除品項');
        }
        return;
      }
      if (t.id === 'btnSaveItem') {
        const name = ($('inpItemName').value || '').trim();
        const category = ($('inpItemCat').value || '').trim() || '炸物招牌';
        const price = Math.round(Number($('inpItemPrice').value) || 0);
        const emoji = ($('inpItemEmoji').value || '').trim() || '🍢';
        const desc = ($('inpItemDesc').value || '').trim();
        if (!name || price <= 0) { showToast('請填寫品項名稱與正確價格'); return; }

        let imageData = null;
        const fileInp = $('inpItemImg');
        if (fileInp && fileInp.files && fileInp.files[0]) {
          try { imageData = await DB.compressImageFile(fileInp.files[0], 420, 0.78); } catch (err) { showToast('圖片壓縮失敗'); }
        }

        if (state.editingMenuId) {
          const target = state.menuItems.find((m) => m.id === state.editingMenuId);
          if (target) {
            target.name = name; target.category = category; target.price = price; target.emoji = emoji; target.desc = desc;
            if (imageData) target.image = imageData;
            if (state.draftOptions) target.options = draftToOptions();
          }
          state.editingMenuId = null;
          state.draftForId = null;
          state.shopConfig.isSampleData = false;
          await DB.saveShopConfig(state.shopConfig);
          showToast('已更新品項：' + name);
        } else {
          state.menuItems.push({
            id: 'item_' + Date.now(),
            name, category, price, emoji, desc,
            options: state.draftOptions ? draftToOptions() : [{ group: '辣度', choices: ['不辣', '小辣', '中辣'], default: '不辣' }],
            soldOut: false,
            image: imageData || ''
          });
          showToast('已新增品項：' + name);
          state.draftForId = null;
        }
        await DB.saveMenuItems(state.menuItems);
        renderCategories();
        renderMenu();
        renderBackend();
        return;
      }
      if (t.dataset.qrClear) {
        state.paymentQRs[t.dataset.qrClear] = '';
        await DB.savePaymentQRs(state.paymentQRs);
        renderBackend();
        showToast('已移除收款碼圖片');
        return;
      }
      if (t.id === 'btnCheckUpdate') { await checkWifiUpdate(); return; }
      if (t.id === 'btnApplyUpdate') {
        if (state.swRegistration && state.swRegistration.waiting) {
          state.swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        W.location.reload();
        return;
      }
      if (t.id === 'btnExportBackup') {
        const payload = {
          exportedAt: nowTimeStr(),
          appVersion: DB.APP_VERSION,
          shopConfig: state.shopConfig,
          menuItems: state.menuItems,
          cashboxInventory: state.cashboxInventory,
          paymentQRs: state.paymentQRs
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = D.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '夜市找零POS備份_' + DB.todayStr() + '.json';
        a.click();
        showToast('已匯出本機設定與菜單備份');
        return;
      }
      if (t.id === 'btnTriggerNativeInstall' && state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
        closeModal('installModal');
        return;
      }
    });

    // v2：客製群組編輯器輸入同步到草稿（不重繪，避免注音選字中斷）
    D.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || !el.dataset || !state.draftOptions) return;
      if (el.dataset.mgName != null) {
        const g = state.draftOptions[Number(el.dataset.mgName)];
        if (g) g.group = el.value;
      } else if (el.dataset.mcLabel != null) {
        const [gi, ci] = el.dataset.mcLabel.split(':').map(Number);
        const g = state.draftOptions[gi];
        if (g && g.choices[ci]) {
          if (g.default === g.choices[ci].label) g.default = el.value;
          g.choices[ci].label = el.value;
        }
      } else if (el.dataset.mcPrice != null) {
        const [gi, ci] = el.dataset.mcPrice.split(':').map(Number);
        const g = state.draftOptions[gi];
        if (g && g.choices[ci]) g.choices[ci].price = Math.max(0, Math.round(Number(el.value) || 0));
      }
    });

    // Delegated change events (selects, file uploads, inventory inputs)
    D.addEventListener('change', async (e) => {
      const el = e.target;
      if (!el) return;
      if (el.dataset && state.draftOptions && el.dataset.mgReq != null) {
        const g = state.draftOptions[Number(el.dataset.mgReq)];
        if (g) g.required = el.checked;
        return;
      }
      if (el.dataset && state.draftOptions && el.dataset.mcDefault != null) {
        const [gi, ci] = el.dataset.mcDefault.split(':').map(Number);
        const g = state.draftOptions[gi];
        if (g && g.choices[ci]) g.default = g.choices[ci].label;
        return;
      }
      if (el.id === 'selMachineTier') {
        state.shopConfig.machineTier = el.value;
        await DB.saveShopConfig(state.shopConfig);
        renderHeader();
        renderBackend();
        showToast('已切換為' + (el.value === 'flagship' ? '旗艦版（含百鈔）' : '標準版（純硬幣）'));
      } else if (el.id === 'selHardwareDriver') {
        state.shopConfig.hardwareDriver = el.value;
        await DB.saveShopConfig(state.shopConfig);
        showToast('已切換驅動模式');
      } else if (el.dataset.invSet) {
        const d = Number(el.dataset.invSet);
        state.cashboxInventory[d] = Math.max(0, Math.floor(Number(el.value) || 0));
        await DB.saveCashboxInventory(state.cashboxInventory);
        renderBackend();
      } else if (el.dataset.qrUpload && el.files && el.files[0]) {
        try {
          const dataUrl = await DB.compressImageFile(el.files[0], 560, 0.85);
          state.paymentQRs[el.dataset.qrUpload] = dataUrl;
          await DB.savePaymentQRs(state.paymentQRs);
          renderBackend();
          showToast('已儲存收款 QR Code 到本機');
        } catch (err) {
          showToast('圖片處理失敗');
        }
      } else if (el.id === 'inpImportBackup' && el.files && el.files[0]) {
        try {
          const text = await el.files[0].text();
          const data = JSON.parse(text);
          if (data.shopConfig) { state.shopConfig = Object.assign({}, DB.DEFAULT_SHOP_CONFIG, data.shopConfig); await DB.saveShopConfig(state.shopConfig); }
          if (Array.isArray(data.menuItems) && data.menuItems.length) { state.menuItems = data.menuItems; await DB.saveMenuItems(state.menuItems); }
          if (data.cashboxInventory) { state.cashboxInventory = Object.assign({}, DB.DEFAULT_CASHBOX_INVENTORY, data.cashboxInventory); await DB.saveCashboxInventory(state.cashboxInventory); }
          if (data.paymentQRs) { state.paymentQRs = data.paymentQRs; await DB.savePaymentQRs(state.paymentQRs); }
          applyTheme(); renderHeader(); renderCategories(); renderMenu(); renderBackend();
          showToast('✅ 已成功匯入設定與菜單備份');
        } catch (err) {
          showToast('備份檔格式錯誤');
        }
      }
    });
  }

  /* --- Service Worker Registration --- */
  async function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    try {
      state.swRegistration = await navigator.serviceWorker.register('./sw.js');
    } catch (e) {}
  }

  /* --- Boot --- */
  async function init() {
    const loaded = await DB.loadAll();
    state.shopConfig = loaded.shopConfig;
    state.menuItems = loaded.menuItems;
    state.orders = loaded.orders;
    state.cashboxInventory = loaded.cashboxInventory;
    state.paymentQRs = loaded.paymentQRs;
    state.lastOrder = loaded.lastOrder;
    audio.enabled = state.shopConfig.soundEnabled !== false;

    $('footerVersion').textContent = DB.APP_VERSION;
    renderPinKeypad();
    applyTheme();
    renderHeader();
    renderCategories();
    renderMenu();
    renderCart();
    wireEvents();
    registerSW();
  }

  init();
})(window, document);
