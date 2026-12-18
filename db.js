/* 宇智速・夜市點餐自動找零系統｜離線優先資料庫（IndexedDB + localStorage 備援） */
(function (W) {
  'use strict';

  const DB_NAME = 'yzsu_cashpos_db';
  const DB_VERSION = 1;
  const STORE_KV = 'kv';
  const APP_VERSION = '2.0.0';

  const DEFAULT_SHOP_CONFIG = {
    shopName: '阿明夜市鹽酥雞（範例）',
    subtitle: '現點現炸・做餐不碰錢・自動找零最衛生',
    announcement: '【範例公告】現場自助點餐、投幣自動找零，取餐號叫號領餐！',
    pin: '1234',
    busyDelayMin: 0,           // 0 或 10（爆單延後 +10 分鐘）
    machineTier: 'standard',   // 'standard' (僅退硬幣 50/10/5/1) | 'flagship' (含百鈔 100＋硬幣)
    hardwareDriver: 'simulation', // 'simulation' | 'usb_serial'
    theme: 'dark',             // 預設夜市深色玻璃；'light' 為日間明亮模式
    themeV2: false,            // v2.0.0 首次升級時切到深色一次（之後尊重使用者選擇）
    ticketPrefix: 'A',
    ticketSeq: 0,
    ticketDate: '',
    isSampleData: true,
    soundEnabled: true,
    autoReturnSec: 15
  };

  const DEFAULT_CASHBOX_INVENTORY = {
    100: 20,  // 旗艦版百鈔找零箱（範例初始水位）
    50: 40,   // 50 元硬幣（範例初始水位）
    10: 80,   // 10 元硬幣
    5: 40,    // 5 元硬幣
    1: 50     // 1 元硬幣
  };

  const DEFAULT_MENU_ITEMS = [
    {
      id: 'item_chicken',
      name: '招牌鹽酥雞（範例）',
      category: '炸物招牌',
      price: 65,
      emoji: '🍗',
      desc: '去骨雞腿肉現炸酥脆、九層塔香氣十足',
      options: [
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣', '中辣', '大辣'], default: '小辣' },
        { group: '蒜頭', choices: ['要蒜', '不要蒜'], default: '要蒜' },
        { group: '九層塔', choices: ['要九層塔', '不要九層塔'], default: '要九層塔' },
        { group: '加料', type: 'multi', choices: [{ label: '加起司', price: 15 }, { label: '加蛋', price: 15 }, { label: '加蒜酥', price: 10 }] },
        { group: '份量', type: 'single', required: true, choices: ['一般', { label: '大份', price: 20 }], default: '一般' }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_tempura',
      name: '香脆甜不辣（範例）',
      category: '炸物招牌',
      price: 45,
      emoji: '🍢',
      desc: '手工魚漿外酥內 Q，夜市必點',
      options: [
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣', '中辣'], default: '不辣' },
        { group: '蒜頭', choices: ['要蒜', '不要蒜'], default: '要蒜' },
        { group: '加料', type: 'multi', choices: [{ label: '加起司', price: 15 }, { label: '加蛋', price: 15 }, { label: '加蒜酥', price: 10 }] }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_squid',
      name: '黃金炸魷魚（範例）',
      category: '炸物招牌',
      price: 80,
      emoji: '🦑',
      desc: '整尾深海魷魚鮮甜彈牙',
      options: [
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣', '中辣', '大辣'], default: '小辣' },
        { group: '切法', choices: ['切小塊', '不切'], default: '切小塊' },
        { group: '加料', type: 'multi', choices: [{ label: '加起司', price: 15 }, { label: '加蛋', price: 15 }, { label: '加蒜酥', price: 10 }] }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_steak',
      name: '炭烤厚切雞排（範例）',
      category: '炸物招牌',
      price: 85,
      emoji: '🥩',
      desc: '先炸後刷獨門蜜汁醬炭烤',
      options: [
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣', '中辣', '大辣'], default: '小辣' },
        { group: '切法', choices: ['不切（鎖住肉汁）', '要切'], default: '不切（鎖住肉汁）' },
        { group: '加料', type: 'multi', choices: [{ label: '加起司', price: 15 }, { label: '加蛋', price: 15 }, { label: '加蒜酥', price: 10 }] },
        { group: '份量', type: 'single', required: true, choices: ['一般', { label: '大份', price: 20 }], default: '一般' }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_sausage',
      name: '大腸包小腸（範例）',
      category: '人氣點心',
      price: 70,
      emoji: '🌭',
      desc: '炭烤糯米腸夾現烤香腸，配酸菜與蒜片',
      options: [
        { group: '口味', choices: ['原味', '蒜味', '黑胡椒', '芥末'], default: '原味' },
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣', '中辣'], default: '不辣' },
        { group: '加料', type: 'multi', choices: [{ label: '加蛋', price: 15 }, { label: '加起司', price: 15 }] }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_bloodcake',
      name: '手工米血糕（範例）',
      category: '人氣點心',
      price: 35,
      emoji: '🍡',
      desc: '軟糯扎實，撒胡椒鹽或刷醬都好吃',
      options: [
        { group: '辣度', type: 'single', required: true, choices: ['不辣', '小辣'], default: '不辣' },
        { group: '調味', choices: ['胡椒鹽', '甜辣醬', '醬油膏'], default: '胡椒鹽' },
        { group: '加料', type: 'multi', choices: [{ label: '加蒜酥', price: 10 }, { label: '加花生粉', price: 10 }] }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_boba',
      name: '珍珠鮮奶茶（範例）',
      category: '清涼飲品',
      price: 55,
      emoji: '🧋',
      desc: '手炒黑糖珍珠配濃醇鮮奶',
      options: [
        { group: '甜度', type: 'single', required: true, choices: ['無糖', '微糖', '半糖', '正常甜'], default: '微糖' },
        { group: '冰塊', type: 'single', required: true, choices: ['去冰', '微冰', '正常冰'], default: '微冰' },
        { group: '加料', type: 'multi', choices: [{ label: '加珍珠', price: 10 }, { label: '加椰果', price: 10 }, { label: '加布丁', price: 15 }] },
        { group: '份量', type: 'single', required: true, choices: ['一般', { label: '大杯', price: 15 }], default: '一般' }
      ],
      soldOut: false,
      image: ''
    },
    {
      id: 'item_lemon',
      name: '古早味冬瓜檸檬（範例）',
      category: '清涼飲品',
      price: 40,
      emoji: '🍋',
      desc: '屏東新鮮檸檬搭古法熬煮冬瓜茶，解膩首選',
      options: [
        { group: '冰塊', type: 'single', required: true, choices: ['去冰', '微冰', '正常冰'], default: '微冰' },
        { group: '甜度', choices: ['正常甜', '少糖'], default: '正常甜' },
        { group: '加料', type: 'multi', choices: [{ label: '加愛玉', price: 10 }, { label: '加寒天', price: 10 }] },
        { group: '份量', type: 'single', required: true, choices: ['一般', { label: '大杯', price: 15 }], default: '一般' }
      ],
      soldOut: false,
      image: ''
    }
  ];

  const DEFAULT_PAYMENT_QRS = {
    linepay: '',
    jkopay: '',
    bank: ''
  };

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (!('indexedDB' in W)) {
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_KV)) {
            db.createObjectStore(STORE_KV);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function kvGet(key) {
    const db = await openDB();
    if (db) {
      try {
        const val = await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_KV, 'readonly');
          const req = tx.objectStore(STORE_KV).get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        if (val !== undefined) return val;
      } catch (e) {}
    }
    try {
      const raw = localStorage.getItem('yzsu_cashpos_' + key);
      return raw ? JSON.parse(raw) : undefined;
    } catch (e) {
      return undefined;
    }
  }

  async function kvSet(key, value) {
    const db = await openDB();
    if (db) {
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_KV, 'readwrite');
          tx.objectStore(STORE_KV).put(value, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (e) {}
    }
    try {
      // Keep lightweight keys mirrored in localStorage; skip huge image blobs if quota exceeded
      localStorage.setItem('yzsu_cashpos_' + key, JSON.stringify(value));
    } catch (e) {}
  }

  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  async function loadAll() {
    const [shopConfig, menuItems, orders, cashboxInventory, paymentQRs, lastOrder] = await Promise.all([
      kvGet('shopConfig'),
      kvGet('menuItems'),
      kvGet('orders'),
      kvGet('cashboxInventory'),
      kvGet('paymentQRs'),
      kvGet('lastOrder')
    ]);
    const result = {
      shopConfig: Object.assign({}, DEFAULT_SHOP_CONFIG, shopConfig || {}),
      menuItems: Array.isArray(menuItems) && menuItems.length ? menuItems : JSON.parse(JSON.stringify(DEFAULT_MENU_ITEMS)),
      orders: Array.isArray(orders) ? orders : [],
      cashboxInventory: Object.assign({}, DEFAULT_CASHBOX_INVENTORY, cashboxInventory || {}),
      paymentQRs: Object.assign({}, DEFAULT_PAYMENT_QRS, paymentQRs || {}),
      lastOrder: lastOrder || null
    };
    try { await migrateV2(result, shopConfig); } catch (e) {}
    return result;
  }

  async function saveShopConfig(cfg) { await kvSet('shopConfig', cfg); }
  async function saveMenuItems(items) { await kvSet('menuItems', items); }
  async function saveOrders(orders) { await kvSet('orders', orders); }
  async function saveCashboxInventory(inv) { await kvSet('cashboxInventory', inv); }
  async function savePaymentQRs(qrs) { await kvSet('paymentQRs', qrs); }
  async function saveLastOrder(order) { await kvSet('lastOrder', order); }

  function compressImageFile(file, maxSize, quality) {
    maxSize = maxSize || 480;
    quality = quality || 0.78;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('讀取圖片失敗'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('圖片格式不支援'));
        img.onload = () => {
          let w = img.width;
          let h = img.height;
          if (w > maxSize || h > maxSize) {
            if (w >= h) { h = Math.round(h * maxSize / w); w = maxSize; }
            else { w = Math.round(w * maxSize / h); h = maxSize; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function exportOrdersCSV(orders) {
    const header = ['取餐號', '時間', '付款方式', '總金額', '投入金額', '找零金額', '品項明細'];
    const rows = orders.map((o) => {
      const itemsText = (o.items || []).map((it) => {
        const opt = it.note ? '(' + it.note + ')' : '';
        return it.name + opt + 'x' + it.qty;
      }).join(' / ');
      const payLabel = o.paymentMethod === 'cash' ? '現金自動找零'
        : o.paymentMethod === 'linepay' ? 'LINE Pay'
        : o.paymentMethod === 'jkopay' ? '街口支付' : '銀行轉帳';
      return [
        o.ticketNo,
        o.timeStr || o.createdAt,
        payLabel,
        o.total,
        o.inserted || o.total,
        o.change || 0,
        itemsText
      ].map((v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(',');
    });
    return '﻿' + [header.join(','), ...rows].join('\n');
  }


  /* v2.0.0：舊版範例菜單（仍是範例資料）自動補上「加料／份量」客製群組，不覆蓋老闆自訂內容 */
  async function migrateV2(result, rawShop) {
    const cfg = result.shopConfig;
    let cfgChanged = false;
    if (!cfg.themeV2) {
      cfg.themeV2 = true;
      if (!rawShop || rawShop.theme === undefined || rawShop.theme === 'light') cfg.theme = 'dark';
      cfgChanged = true;
    }
    let menuChanged = false;
    if (cfg.isSampleData !== false) {
      result.menuItems.forEach((m) => {
        const def = DEFAULT_MENU_ITEMS.find((d) => d.id === m.id);
        if (!def || !Array.isArray(m.options)) return;
        const names = m.options.map((g) => g && g.group);
        def.options.forEach((g) => {
          if ((g.group === '加料' || g.group === '份量' || g.group === '調味') && !names.includes(g.group)) {
            m.options.push(JSON.parse(JSON.stringify(g)));
            menuChanged = true;
          }
        });
        const spice = m.options.find((g) => g && g.group === '辣度');
        const dspice = def.options.find((g) => g.group === '辣度');
        if (spice && dspice && spice.type === undefined && dspice.required) {
          spice.type = 'single';
          spice.required = true;
        }
      });
    }
    if (menuChanged) await kvSet('menuItems', result.menuItems);
    if (cfgChanged) await kvSet('shopConfig', cfg);
    return result;
  }

  W.CashPosDB = {
    APP_VERSION,
    DEFAULT_SHOP_CONFIG,
    DEFAULT_CASHBOX_INVENTORY,
    DEFAULT_MENU_ITEMS,
    todayStr,
    loadAll,
    migrateV2,
    saveShopConfig,
    saveMenuItems,
    saveOrders,
    saveCashboxInventory,
    savePaymentQRs,
    saveLastOrder,
    compressImageFile,
    exportOrdersCSV
  };
})(window);
