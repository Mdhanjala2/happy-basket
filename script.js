const SHOP_WHATSAPP = "918800896928";
const GOOGLE_SHEET_URL = "https://script.google.com/macros/s/AKfycbwubXq4ER5hsiZW3WiE7BgI6OkHM0zC3ehGOsxCFHXjWyc2OBnnA6uuQbB80bfQjp12gg/exec";
const MIN_BILL_FOR_POINTS = 100;   // Minimum ₹100 spend to earn points
const POINTS_PER_100_RUPEES = 20;  // Earn 20 points for every ₹100 spent
const POINTS_PER_RUPEE = 5;        // 5 points = ₹1 discount (redeem in whole rupees)

const DEFAULT_CATALOG = [
  {
    id: 1,
    name: 'Spiral A4 Ruled Notebook',
    desc: '200 Pages, Single Line, Thick Smooth Paper with Hardcover',
    price: 120,
    category: 'notebooks',
    images: [],
    outOfStock: false,
    reviews: [
      { name: 'Riya Sharma', rating: 5, comment: 'Paper quality is super smooth and ink does not bleed!' }
    ]
  },
  {
    id: 2,
    name: 'Smooth Flow Gel Pens',
    desc: 'Pack of 5, Waterproof Blue Ink, 0.5mm Fine Tip',
    price: 75,
    category: 'pens',
    images: [],
    outOfStock: false,
    reviews: [
      { name: 'Aarav Verma', rating: 5, comment: 'Best pens for school exams, very comfortable grip.' }
    ]
  }
];

let isAdmin = false;
let sessionAdminKey = "";
let currentCategory = 'all';
let products = JSON.parse(localStorage.getItem('happyBasketProducts')) || DEFAULT_CATALOG;
let orderHistory = JSON.parse(localStorage.getItem('happyBasketOrders')) || [];
let customerPointsMap = JSON.parse(localStorage.getItem('happyBasketPoints')) || {};
let storeSettings = JSON.parse(localStorage.getItem('happyBasketSettings')) || {
  openTime: '10:00',
  closeTime: '21:30',
  forceClosed: 'auto'
};

let cart = [];
let posItems = [];
let activeModalProductId = null;
let currentModalImages = [];
let currentModalIndex = 0;
let modalQty = 1;
let hoverTimers = {};
let logoTapCount = 0;
let logoTapTimer = null;
let pendingDeleteBillNos = JSON.parse(localStorage.getItem('happyBasketPendingDeletes')) || [];
let lastSyncAt = 0;
let lastSyncWasAdmin = false;
const SYNC_MIN_INTERVAL_MS = 3000;
let syncInFlight = null;
let adminSyncTimer = null;
let productSaveSeq = 0;
let productSavesPending = 0;
let productsDirty = false;
const UNSENT_ORDERS_KEY = 'happyBasketUnsentOrders';
let unsentOrders = JSON.parse(localStorage.getItem(UNSENT_ORDERS_KEY)) || [];
let flushingOrdersPromise = null;

function purgeCachedCustomerRecords() {
  orderHistory = [];
  customerPointsMap = {};
  pendingDeleteBillNos = [];
  lastSyncAt = 0;
  lastSyncWasAdmin = false;
  localStorage.removeItem('happyBasketOrders');
  localStorage.removeItem('happyBasketPoints');
  localStorage.removeItem('happyBasketPendingDeletes');
}

function showToast(message) {
  let el = document.getElementById('hb-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'hb-toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#0f172a;color:#fff;padding:0.7rem 1.1rem;border-radius:12px;z-index:400;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,.25);transition:opacity .3s;opacity:0;pointer-events:none;';
    document.body.appendChild(el);
  }
  el.innerText = message;
  el.style.opacity = '1';
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => { el.style.opacity = '0'; }, 2200);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function secureRandomDigits(length) {
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, v => String(v % 10)).join('');
}

function secureRandomToken(length) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, v => chars[v % chars.length]).join('');
}

function addPendingDelete(billNos) {
  pendingDeleteBillNos = Array.from(new Set(pendingDeleteBillNos.concat(billNos)));
  localStorage.setItem('happyBasketPendingDeletes', JSON.stringify(pendingDeleteBillNos));
}

function addToCartById(productId) {
  const product = products.find(p => p.id === productId);
  if (!product || product.outOfStock) return;
  addToCart(product.name, product.price, 1);
}
async function syncFromGoogleSheets(onComplete, options = {}) {
  if (!GOOGLE_SHEET_URL) return;
  const adminNow = Boolean(isAdmin && sessionAdminKey);
  const now = Date.now();

  if (syncInFlight) {
    await syncInFlight;
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  if (!options.force && adminNow === lastSyncWasAdmin && now - lastSyncAt < SYNC_MIN_INTERVAL_MS) {
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  lastSyncAt = now;
  lastSyncWasAdmin = adminNow;

  syncInFlight = (async () => {
    try {
      const publicReq = fetch(GOOGLE_SHEET_URL + '?t=' + now).then(r => r.json());
      const adminReq = adminNow
        ? fetch(GOOGLE_SHEET_URL, {
            method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'getAdminData', adminKey: sessionAdminKey })
          }).then(r => r.json()).catch(() => null)
        : Promise.resolve(null);
      const [data, adminData] = await Promise.all([publicReq, adminReq]);

      if (data && data.status === 'ok') {
        if (Array.isArray(data.products) && data.productsInitialized === true) {
          if (productsDirty && adminNow) {
            await persistProductsToGoogleSheets({ silent: true });
          } else if (productSavesPending === 0 && !productsDirty) {
            products = data.products;
            localStorage.setItem('happyBasketProducts', JSON.stringify(products));
            renderProducts(currentCategory);
            if (document.getElementById('admin-pos-page')?.style.display === 'block') populatePosCatalogDropdown();
          }
        } else if (Array.isArray(data.products) && data.productsInitialized !== true && adminNow && products.length > 0) {
          await persistProductsToGoogleSheets({ silent: true });
        }

        if (data.settings && typeof data.settings === 'object') {
          const validOpen = /^\d{2}:\d{2}$/.test(String(data.settings.openTime || '')) ? data.settings.openTime : '10:00';
          const validClose = /^\d{2}:\d{2}$/.test(String(data.settings.closeTime || '')) ? data.settings.closeTime : '21:30';
          storeSettings = { openTime: validOpen, closeTime: validClose, forceClosed: data.settings.forceClosed || 'auto' };
          localStorage.setItem('happyBasketSettings', JSON.stringify(storeSettings));
          applyStoreTimings();
        }
      }

      if (adminNow && adminData && adminData.status === 'ok') {
        let needsLegacyMigration = false;
        if (Array.isArray(adminData.orders)) {
          const pendingSet = new Set(pendingDeleteBillNos);
          const cloudMap = new Map(adminData.orders.map(o => [o.billNo, o]));
          const localOnly = orderHistory.filter(o => !cloudMap.has(o.billNo));
          orderHistory = [...localOnly, ...adminData.orders.filter(o => !pendingSet.has(o.billNo))];
          localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
          if (localOnly.length) needsLegacyMigration = true;
        }
        if (adminData.points && typeof adminData.points === 'object') {
          const cloudPoints = adminData.points;
          if (Object.keys(customerPointsMap).some(phone => !Object.prototype.hasOwnProperty.call(cloudPoints, phone))) needsLegacyMigration = true;
          customerPointsMap = { ...customerPointsMap, ...cloudPoints };
          localStorage.setItem('happyBasketPoints', JSON.stringify(customerPointsMap));
        }
        if (needsLegacyMigration) syncAdminStateToGoogleSheets();
        if (document.getElementById('order-history-page')?.style.display === 'block') renderOrderHistory();
        if (document.getElementById('print-photos-page')?.style.display === 'block') renderPrintPhotosGallery();
        if (document.getElementById('admin-pos-page')?.style.display === 'block') checkPosCustomerPoints();
      }

      flushUnsentOrders();
    } catch (err) {
      lastSyncAt = 0;
      console.warn('Offline or Google Sheet sync delayed:', err);
    } finally {
      syncInFlight = null;
    }
  })();

  await syncInFlight;
  if (typeof onComplete === 'function') onComplete();
}
async function persistProductsToGoogleSheets(options = {}) {
  if (!GOOGLE_SHEET_URL || !isAdmin || !sessionAdminKey) {
    if (!options.silent) alert('Please log in as admin before syncing products.');
    return false;
  }
  const seq = ++productSaveSeq;
  productSavesPending++;
  try {
    const payload = {
      action: 'saveProducts', adminKey: sessionAdminKey,
      products: products.map(p => ({
        id: p.id, name: p.name, desc: p.desc, price: Number(p.price), category: p.category,
        images: getProductImages(p), outOfStock: Boolean(p.outOfStock),
        reviews: Array.isArray(p.reviews) ? p.reviews : []
      }))
    };
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data || data.status !== 'saved' || !Array.isArray(data.products)) {
      throw new Error((data && data.message) || 'The cloud did not confirm the save.');
    }
    productsDirty = false;
    if (seq === productSaveSeq) {
      products = data.products;
      localStorage.setItem('happyBasketProducts', JSON.stringify(products));
      renderProducts(currentCategory);
      if (document.getElementById('admin-pos-page')?.style.display === 'block') populatePosCatalogDropdown();
    }
    if (!options.silent) showToast('✅ Saved to the cloud');
    return true;
  } catch (err) {
    productsDirty = true;
    console.error('Product cloud sync failed:', err);
    if (!options.silent) alert('Could not save to the cloud (' + err.message + '). Your change is kept on this device and will be retried. Check your connection.');
    return false;
  } finally {
    productSavesPending--;
  }
}

function pushNewCustomerOrderToSheet(orderObj) {
  if (!GOOGLE_SHEET_URL) return;
    unsentOrders = unsentOrders.filter(o => o.type !== 'Printout' && o.billNo !== orderObj.billNo);
  unsentOrders.push(orderObj);
  localStorage.setItem(UNSENT_ORDERS_KEY, JSON.stringify(unsentOrders));
  flushUnsentOrders();
}

let lastUploadError = '';

async function flushUnsentOrders() {
  if (!GOOGLE_SHEET_URL || unsentOrders.length === 0) return;
  if (flushingOrdersPromise) return flushingOrdersPromise;

  lastUploadError = '';
  flushingOrdersPromise = (async () => {
    try {
      for (const order of unsentOrders.slice()) {
        let data;
        try {
          const res = await fetch(GOOGLE_SHEET_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'newOrder',
              order,
              printFiles: order._printFiles || []
            })
          });
          data = await res.json();
        } catch (err) {
          lastUploadError = 'Network/CORS error reaching Google Apps Script: ' + (err.message || err);
          break;
        }

        if (!data || data.retry) {
          lastUploadError = (data && data.message) || 'Rate limited — please wait a moment and try again.';
          break;
        }
        if (data.status !== 'saved' && data.status !== 'duplicate') {
          lastUploadError = (data && data.message) || ('Server returned status: ' + (data && data.status));
          break;
        }

        unsentOrders = unsentOrders.filter(o => o.billNo !== order.billNo);
        localStorage.setItem(UNSENT_ORDERS_KEY, JSON.stringify(unsentOrders));

        if (Array.isArray(data.printFiles)) {
          const localOrder = orderHistory.find(o => o.billNo === order.billNo);
          if (localOrder) {
            localOrder.printFiles = data.printFiles;
            localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
            if (document.getElementById('print-photos-page')?.style.display === 'block') {
              renderPrintPhotosGallery();
            }
          }
        }
      }
    } finally {
      flushingOrdersPromise = null;
    }
  })();

  return flushingOrdersPromise;
}
async function syncAdminStateToGoogleSheets() {
  if (!GOOGLE_SHEET_URL || !isAdmin || !sessionAdminKey) return;
  const sentDeletes = pendingDeleteBillNos.slice();
  try {
    const response = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'saveAdminData', adminKey: sessionAdminKey,
        orders: orderHistory, points: customerPointsMap, settings: storeSettings,
        deletedBillNos: sentDeletes
      })
    });
    const result = await response.json();
    if (!result || result.status !== 'saved') throw new Error('Admin data was not saved.');
    pendingDeleteBillNos = pendingDeleteBillNos.filter(b => !sentDeletes.includes(b));
    localStorage.setItem('happyBasketPendingDeletes', JSON.stringify(pendingDeleteBillNos));
  } catch (err) {
    console.warn('Could not push admin state to Google Sheet:', err);
  }
}
function secretLogoTap() {
  logoTapCount++;
  clearTimeout(logoTapTimer);
  logoTapTimer = setTimeout(() => { logoTapCount = 0; }, 1500);
  if (logoTapCount >= 5) {
    logoTapCount = 0;
    adminLogin();
  }
}

document.addEventListener('keydown', function(e) {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    adminLogin();
  }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    openPageView('printing');
  }
});

function showOnlyShop() {
  document.getElementById('shop-main-view').style.display = 'block';
  document.getElementById('printing').style.display = 'none';
  document.getElementById('customer-dashboard').style.display = 'none';
  document.getElementById('admin-pos-page').style.display = 'none';
  document.getElementById('order-history-page').style.display = 'none';
  const photosPage = document.getElementById('print-photos-page');
  if (photosPage) photosPage.style.display = 'none';
  document.getElementById('nav-print-btn')?.classList.remove('active-page');
  document.getElementById('nav-rewards-btn')?.classList.remove('active-page');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openPageView(pageId) {
  if ((pageId === 'admin-pos-page' || pageId === 'order-history-page' || pageId === 'print-photos-page') && !isAdmin) return;

  if (isAdmin && (pageId === 'admin-pos-page' || pageId === 'order-history-page' || pageId === 'print-photos-page')) {
    document.getElementById('owner-panel').style.display = 'none';
  }

  document.getElementById('shop-main-view').style.display = 'none';
  document.getElementById('printing').style.display = 'none';
  document.getElementById('customer-dashboard').style.display = 'none';
  document.getElementById('admin-pos-page').style.display = 'none';
  document.getElementById('order-history-page').style.display = 'none';
  const photosPage = document.getElementById('print-photos-page');
  if (photosPage) photosPage.style.display = 'none';

  document.getElementById('nav-print-btn')?.classList.remove('active-page');
  document.getElementById('nav-rewards-btn')?.classList.remove('active-page');

  const target = document.getElementById(pageId);
  if (target) {
    target.style.display = 'block';
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (pageId === 'printing') document.getElementById('nav-print-btn')?.classList.add('active-page');
  if (pageId === 'customer-dashboard') {
    document.getElementById('nav-rewards-btn')?.classList.add('active-page');
    syncFromGoogleSheets();
  }
  if (pageId === 'order-history-page') {
    renderOrderHistory();
    syncFromGoogleSheets();
  }
    if (pageId === 'print-photos-page') {
    renderPrintPhotosGallery();
    syncFromGoogleSheets(() => renderPrintPhotosGallery(), { force: true });
  }

  if (pageId === 'admin-pos-page') {
    populatePosCatalogDropdown();
    syncFromGoogleSheets();
  }
}
async function adminLogin() {
  if (isAdmin) {
    isAdmin = false;
    sessionAdminKey = "";
    sessionStorage.removeItem('hbAdminKey');
    document.getElementById('owner-panel').style.display = 'none';
    document.getElementById('header-add-btn').style.display = 'none';
    document.getElementById('header-pos-btn').style.display = 'none';
    document.getElementById('header-history-btn').style.display = 'none';
    document.getElementById('header-photos-btn').style.display = 'none';
    purgeCachedCustomerRecords();
    showOnlyShop();
    alert('Logged out of Admin Mode.');
    renderProducts(currentCategory);
    return;
  }

  const savedKey = sessionStorage.getItem('hbAdminKey');
  const entered = savedKey || prompt("Enter Happy Basket Admin Password:");
  if (!entered) return;

  try {
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'verifyAdmin', adminKey: entered })
    });
    const result = await res.json();
    if (result && result.status === 'authorized') {
      isAdmin = true;
      sessionAdminKey = entered;
      sessionStorage.setItem('hbAdminKey', entered);
      document.getElementById('owner-panel').style.display = 'block';
      document.getElementById('header-add-btn').style.display = 'inline-block';
      document.getElementById('header-pos-btn').style.display = 'inline-block';
      document.getElementById('header-history-btn').style.display = 'inline-block';
      document.getElementById('header-photos-btn').style.display = 'inline-block';
      applyStoreTimings();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      renderProducts(currentCategory);
      syncFromGoogleSheets();
    } else {
      sessionStorage.removeItem('hbAdminKey');
      alert("Incorrect admin password.");
    }
  } catch (err) {
    alert("Could not verify admin password. Check your internet connection.");
  }
}

function toggleOwnerForm() {
  const panel = document.getElementById('owner-panel');
  const isHidden = panel.style.display === 'none';
  panel.style.display = isHidden ? 'block' : 'none';
  if (isHidden) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function saveNewProduct() {
  if (!isAdmin) return;
  const name = document.getElementById('prod-name').value.trim();
  const desc = document.getElementById('prod-desc').value.trim();
  const price = document.getElementById('prod-price').value.trim();
  const category = document.getElementById('prod-category').value;
  const imageInput = document.getElementById('prod-image');

  if (!name || !price) {
    alert('Please enter both a product name and price.');
    return;
  }

  const files = Array.from(imageInput.files);
  if (files.length > 0) {
    Promise.all(files.map(file => compressImage(file))).then(imagesArray => {
      addProductToStore(name, desc, price, category, imagesArray);
    });
  } else {
    addProductToStore(name, desc, price, category, []);
  }
}

function compressImage(file) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = function(e) {
      const img = new Image();
      img.onload = function() {
        const canvas = document.createElement('canvas');
        const maxWidth = 600;
        const scale = Math.min(1, maxWidth / img.width);
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.75));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function addProductToStore(name, desc, price, category, imagesArray) {
  products.unshift({
    id: Date.now(),
    name: name,
    desc: desc,
    price: Number(price),
    category: category,
    images: imagesArray,
    outOfStock: false,
    reviews: []
  });

  localStorage.setItem('happyBasketProducts', JSON.stringify(products));
  persistProductsToGoogleSheets({ silent: false });
  document.getElementById('prod-name').value = '';
  document.getElementById('prod-desc').value = '';
  document.getElementById('prod-price').value = '';
  document.getElementById('prod-image').value = '';
  updateAdminPhotoPreview();
  alert('Product added to Happy Basket!');
  renderProducts(currentCategory);
}

function formatTime12Hour(time24) {
  if (!time24 || !time24.includes(':')) return time24;
  let [h, m] = time24.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + String(m).padStart(2, '0') + ' ' + ampm;
}

function saveStoreTimings() {
  if (!isAdmin) return;
  const openVal = document.getElementById('admin-open-time').value || '10:00';
  const closeVal = document.getElementById('admin-close-time').value || '21:30';
  const forceVal = document.getElementById('admin-force-closed').value || 'auto';

  storeSettings = { openTime: openVal, closeTime: closeVal, forceClosed: forceVal };
  localStorage.setItem('happyBasketSettings', JSON.stringify(storeSettings));
  applyStoreTimings();
  syncAdminStateToGoogleSheets();
  alert('Store timings updated & synced to cloud!');
}
function applyStoreTimings() {
  const safeOpen = /^\d{2}:\d{2}$/.test(String(storeSettings.openTime || '')) ? storeSettings.openTime : '10:00';
  const safeClose = /^\d{2}:\d{2}$/.test(String(storeSettings.closeTime || '')) ? storeSettings.closeTime : '21:30';

  const openInput = document.getElementById('admin-open-time');
  const closeInput = document.getElementById('admin-close-time');
  const forceSelect = document.getElementById('admin-force-closed');
  if (openInput) openInput.value = safeOpen;
  if (closeInput) closeInput.value = safeClose;
  if (forceSelect) forceSelect.value = storeSettings.forceClosed || 'auto';

  const openText = formatTime12Hour(safeOpen);
  const closeText = formatTime12Hour(safeClose);

  const footerEl = document.getElementById('footer-store-hours');
  if (footerEl) footerEl.innerText = '🕒 Open Daily: ' + openText + ' – ' + closeText;

  const statusEl = document.getElementById('live-store-status');
  if (!statusEl) return;

  const now = new Date();
  const currentMins = now.getHours() * 60 + now.getMinutes();
  const [oh, om] = safeOpen.split(':').map(Number);
  const [ch, cm] = safeClose.split(':').map(Number);
  const openMins = oh * 60 + om;
  const closeMins = ch * 60 + cm;

  const isWithinHours = currentMins >= openMins && currentMins < closeMins;
  const isOpen = storeSettings.forceClosed !== 'closed' && isWithinHours;

  if (isOpen) {
    statusEl.classList.remove('closed');
    statusEl.innerText = '🟢 OPEN NOW • Closes at ' + closeText;
  } else {
    statusEl.classList.add('closed');
    statusEl.innerText = storeSettings.forceClosed === 'closed'
      ? '🔴 TEMPORARILY CLOSED • Opens at ' + openText
      : '🔴 CLOSED NOW • Opens at ' + openText;
  }
}

function editProductPrice(id) {
  if (!isAdmin) return;
  const item = products.find(p => p.id === id);
  if (!item) return;
  const newPrice = prompt('Enter new price in ₹ for "' + item.name + '":', item.price);
  if (newPrice !== null && !isNaN(newPrice) && Number(newPrice) > 0) {
    item.price = Number(newPrice);
    localStorage.setItem('happyBasketProducts', JSON.stringify(products));
    renderProducts(currentCategory);
    persistProductsToGoogleSheets({ silent: false });
  }
}

function toggleStock(id) {
  if (!isAdmin) return;
  const item = products.find(p => p.id === id);
  if (item) {
    item.outOfStock = !item.outOfStock;
    localStorage.setItem('happyBasketProducts', JSON.stringify(products));
    renderProducts(currentCategory);
    persistProductsToGoogleSheets({ silent: false });
  }
}

function deleteProduct(id) {
  if (!isAdmin) return;
  if (confirm("Remove this item from your shop?")) {
    products = products.filter(p => p.id !== id);
    localStorage.setItem('happyBasketProducts', JSON.stringify(products));
    renderProducts(currentCategory);
    persistProductsToGoogleSheets({ silent: false });
  }
}

async function resetAllPoints() {
  if (!isAdmin || !sessionAdminKey) return;
  if (!confirm('Reset EVERY customer points balance to zero? Order history is kept. This cannot be undone.')) return;
  try {
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'resetPoints', adminKey: sessionAdminKey })
    });
    const data = await res.json();
    if (!data || data.status !== 'saved') { alert('Reset failed. Please try again.'); return; }
  } catch (err) {
    alert('Could not reach the server. Check your connection and try again.');
    return;
  }
  customerPointsMap = {};
  localStorage.setItem('happyBasketPoints', JSON.stringify(customerPointsMap));
  if (document.getElementById('admin-pos-page')?.style.display === 'block') checkPosCustomerPoints();
  showToast('All customer points have been reset.');
}

function pickupReminderButton(order) {
  if (order.verified || !isValidIndianMobile(order.phone)) return '';
  const safeBill = String(order.billNo || '').replace(/[^A-Za-z0-9#-]/g, '');
  return '<button type="button" class="receipt-btn" style="padding:0.35rem 0.7rem; font-size:0.8rem; margin-top:5px; margin-left:4px;" onclick="sendPickupReminder(\'' + safeBill + '\')">📲 ' + (order.verified ? 'Pickup Reminder' : 'Pay & Pickup Reminder') + '</button>';
}

function sendPickupReminder(billNo) {
  if (!isAdmin) return;
  const order = orderHistory.find(o => o.billNo === billNo);
  if (!order || !isValidIndianMobile(order.phone)) {
    alert('This order has no valid mobile number.');
    return;
  }
  const items = (order.items || []).map(i => i.name + ' (' + i.qty + 'x)').join(', ');
  let msg;
  if (order.verified) {
    msg = 'Hello ' + order.customer + ' 🧺\n' +
      'Your Happy Basket order *' + order.billNo + '* is ready for pickup at Nyay Khand I, Indirapuram.\n' +
      'Items: ' + items + '\n' +
      'Total paid: ₹' + order.total + '\n\n' +
      'Please show your order reference at the counter. Thank you!';
  } else {
    msg = 'Hello ' + order.customer + ' 🧺\n' +
      'Your Happy Basket order *' + order.billNo + '* is waiting for you at Nyay Khand I, Indirapuram.\n' +
      'Items: ' + items + '\n' +
      'Amount to pay: ₹' + order.total + '\n\n' +
      'Please pick up your order and complete the payment at the counter. Thank you!';
  }
  window.open('https://wa.me/91' + order.phone + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
}

function exportCatalog() {
  if (!isAdmin) return;
  const fullCode = "const DEFAULT_CATALOG = " + JSON.stringify(products, null, 2) + ";\n\n// Replace DEFAULT_CATALOG at the top of script.js before hosting online.";
  const blob = new Blob([fullCode], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'updated-catalog.txt';
  a.click();
  alert('updated-catalog.txt downloaded!');
}

function getProductImages(item) {
  if (Array.isArray(item.images) && item.images.length > 0) return item.images;
  if (item.image) return [item.image];
  return [];
}

function getRatingInfo(item) {
  const revs = Array.isArray(item.reviews) ? item.reviews : [];
  if (revs.length === 0) return { avg: 'New', count: 0 };
  const sum = revs.reduce((acc, r) => acc + Number(r.rating), 0);
  return { avg: (sum / revs.length).toFixed(1), count: revs.length };
}

function startHoverPreview(productId) {
  const product = products.find(p => p.id === productId);
  if (!product) return;
  const imgs = getProductImages(product);
  if (imgs.length <= 1) return;

  let index = 0;
  stopHoverPreview(productId);
  hoverTimers[productId] = setInterval(() => {
    index = (index + 1) % imgs.length;
    const imgEl = document.getElementById('card-img-' + productId);
    const badgeEl = document.getElementById('card-badge-' + productId);
    if (imgEl) imgEl.src = imgs[index];
    if (badgeEl) badgeEl.innerText = (index + 1) + '/' + imgs.length + ' Photos';
  }, 1100);
}

function stopHoverPreview(productId) {
  if (hoverTimers[productId]) {
    clearInterval(hoverTimers[productId]);
    delete hoverTimers[productId];
  }
  const product = products.find(p => p.id === productId);
  if (!product) return;
  const imgs = getProductImages(product);
  if (imgs.length > 1) {
    const imgEl = document.getElementById('card-img-' + productId);
    const badgeEl = document.getElementById('card-badge-' + productId);
    if (imgEl) imgEl.src = imgs[0];
    if (badgeEl) badgeEl.innerText = '1/' + imgs.length + ' Photos';
  }
}

function searchProducts() {
  renderProducts(currentCategory);
}

function renderProducts(filterCategory) {
  currentCategory = filterCategory;
  const grid = document.getElementById('product-grid');
  if (!grid) return;

  const query = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  let filtered = filterCategory === 'all' ? products : products.filter(p => p.category === filterCategory);
  if (query) {
    filtered = filtered.filter(p =>
      String(p.name || '').toLowerCase().includes(query) ||
      String(p.desc || '').toLowerCase().includes(query)
    );
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<p style="text-align:center; grid-column: 1/-1; color:#64748b;">No matching items found.</p>';
    return;
  }

  grid.innerHTML = filtered.map(item => {
    const imgs = getProductImages(item);
    const isSoldOut = Boolean(item.outOfStock);
    const ratingInfo = getRatingInfo(item);

    const stockBadge = isSoldOut ? '<span class="out-of-stock-badge">OUT OF STOCK</span>' : '';
    const badge = imgs.length > 1 ? '<span id="card-badge-' + item.id + '" class="photo-badge">1/' + imgs.length + ' Photos</span>' : '';

    const imgSection = imgs.length > 0
      ? '<div class="img-wrapper">' + stockBadge + '<img id="card-img-' + item.id + '" src="' + escapeHtml(imgs[0]) + '" alt="' + escapeHtml(item.name) + '">' + badge + '</div>'
      : '<div style="position:relative; height:190px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; border-radius:16px; margin-bottom:0.9rem; color:#64748b;">' + stockBadge + 'No Photo</div>';

    const ratingHtml = ratingInfo.count > 0
      ? '<div class="card-rating">⭐ ' + ratingInfo.avg + ' (' + ratingInfo.count + ')</div>'
      : '<div class="card-rating" style="color:#94a3b8;">☆ No reviews yet</div>';

    const descHtml = item.desc ? '<p class="prod-desc-text">' + escapeHtml(item.desc) + '</p>' : '';

    const actionBtn = isSoldOut
      ? '<button class="disabled-btn" disabled onclick="event.stopPropagation()">Out of Stock</button>'
      : '<button onclick="event.stopPropagation(); addToCartById(' + item.id + ')">Add to Basket</button>';

    const adminControls = isAdmin
      ? '<button class="stock-toggle-btn" style="background:#0284c7;" onclick="event.stopPropagation(); editProductPrice(' + item.id + ')">✏️ Edit Price (₹' + Number(item.price) + ')</button>' +
        '<button class="stock-toggle-btn" onclick="event.stopPropagation(); toggleStock(' + item.id + ')">' + (isSoldOut ? '✅ Mark In Stock' : '🚫 Mark Out of Stock') + '</button>' +
        '<button class="delete-btn" onclick="event.stopPropagation(); deleteProduct(' + item.id + ')">Remove Item</button>'
      : '';

    return '<div class="card ' + (isSoldOut ? 'sold-out' : '') + '" onclick="openProductModal(' + item.id + ')" onmouseenter="startHoverPreview(' + item.id + ')" onmouseleave="stopHoverPreview(' + item.id + ')">' +
        imgSection + ratingHtml + '<h3>' + escapeHtml(item.name) + '</h3>' + descHtml +
        '<p class="price">₹' + Number(item.price) + '</p>' + actionBtn + adminControls +
      '</div>';
  }).join('');
}

function filterProducts(category, btnElement) {
  document.querySelectorAll('.cat-btn').forEach(btn => btn.classList.remove('active'));
  if (btnElement) btnElement.classList.add('active');
  renderProducts(category);
}

function openProductModal(productId) {
  const product = products.find(p => p.id === productId);
  if (!product) return;

  activeModalProductId = productId;
  modalQty = 1;
  document.getElementById('modal-qty-val').innerText = '1';

  currentModalImages = getProductImages(product);
  currentModalIndex = 0;

  const mainImg = document.getElementById('modal-main-img');
  const noImg = document.getElementById('modal-no-img');
  const controls = document.getElementById('modal-img-controls');

  if (currentModalImages.length > 0) {
    mainImg.style.display = 'block';
    noImg.style.display = 'none';
    mainImg.src = currentModalImages[0];
    controls.style.display = currentModalImages.length > 1 ? 'flex' : 'none';
    document.getElementById('modal-img-counter').innerText = '1 / ' + currentModalImages.length;
  } else {
    mainImg.style.display = 'none';
    noImg.style.display = 'block';
    controls.style.display = 'none';
  }

  document.getElementById('modal-cat-tag').innerText = product.category;
  document.getElementById('modal-prod-title').innerText = product.name;
  document.getElementById('modal-prod-price').innerText = '₹' + product.price;
  document.getElementById('modal-prod-desc').innerText = product.desc || 'Quality stationery & gift item available at Happy Basket, Indirapuram.';

  const addBtn = document.getElementById('modal-add-cart-btn');
  if (product.outOfStock) {
    addBtn.disabled = true;
    addBtn.innerText = 'Out of Stock';
    addBtn.classList.add('disabled-btn');
  } else {
    addBtn.disabled = false;
    addBtn.innerText = '🛒 Add to Basket to Order';
    addBtn.classList.remove('disabled-btn');
  }

  renderModalReviews(product);
  document.getElementById('product-modal').style.display = 'flex';
}
function changeModalImage(step) {
  if (currentModalImages.length <= 1) return;
  currentModalIndex = (currentModalIndex + step + currentModalImages.length) % currentModalImages.length;
  document.getElementById('modal-main-img').src = currentModalImages[currentModalIndex];
  document.getElementById('modal-img-counter').innerText = (currentModalIndex + 1) + ' / ' + currentModalImages.length;
}
function openImageLightbox() {
  if (!currentModalImages || currentModalImages.length === 0) return;
  const lb = document.getElementById('image-lightbox');
  const fullImg = document.getElementById('lightbox-full-img');
  const prevBtn = document.getElementById('lb-prev-btn');
  const nextBtn = document.getElementById('lb-next-btn');
  const counter = document.getElementById('lightbox-counter');
  if (!lb || !fullImg) return;

  fullImg.src = currentModalImages[currentModalIndex];
  const hasMultiple = currentModalImages.length > 1;
  if (prevBtn) prevBtn.style.display = hasMultiple ? 'flex' : 'none';
  if (nextBtn) nextBtn.style.display = hasMultiple ? 'flex' : 'none';
  if (counter) {
    counter.style.display = hasMultiple ? 'block' : 'none';
    counter.innerText = (currentModalIndex + 1) + ' / ' + currentModalImages.length;
  }
  lb.style.display = 'flex';
}

function changeLightboxImage(step) {
  if (!currentModalImages || currentModalImages.length <= 1) return;
  changeModalImage(step);
  document.getElementById('lightbox-full-img').src = currentModalImages[currentModalIndex];
  const counter = document.getElementById('lightbox-counter');
  if (counter) counter.innerText = (currentModalIndex + 1) + ' / ' + currentModalImages.length;
}

function closeImageLightbox(event, forceClose) {
  if (forceClose || event.target.id === 'image-lightbox') {
    const lb = document.getElementById('image-lightbox');
    if (lb) lb.style.display = 'none';
  }
}

document.addEventListener('keydown', function(e) {
  const lb = document.getElementById('image-lightbox');
  if (!lb || lb.style.display !== 'flex') return;
  if (e.key === 'Escape') closeImageLightbox(e, true);
  if (e.key === 'ArrowLeft') changeLightboxImage(-1);
  if (e.key === 'ArrowRight') changeLightboxImage(1);
});


function changeModalQty(step) {
  modalQty = Math.max(1, modalQty + step);
  document.getElementById('modal-qty-val').innerText = modalQty;
}

function addFromModal() {
  const product = products.find(p => p.id === activeModalProductId);
  if (!product || product.outOfStock) return;
  document.getElementById('product-modal').style.display = 'none';
  addToCart(product.name, product.price, modalQty);
}

function isValidIndianMobile(phone) {
  return /^[6-9]\d{9}$/.test(phone);
}

function renderModalReviews(product) {
  const ratingInfo = getRatingInfo(product);
  document.getElementById('modal-rating-summary').innerText = ratingInfo.count > 0
    ? '⭐ ' + ratingInfo.avg + ' out of 5 (' + ratingInfo.count + ' Customer Reviews)'
    : '☆ No reviews yet — be the first to review!';

  const list = document.getElementById('modal-reviews-list');
  list.innerHTML = '';

  const revs = Array.isArray(product.reviews) ? product.reviews : [];
  if (revs.length === 0) {
    list.innerHTML = '<p style="color:#64748b; font-size:0.88rem;">No reviews yet for this product.</p>';
    return;
  }

  revs.forEach((r, idx) => {
    const rating = Math.min(5, Math.max(1, Math.round(Number(r.rating)) || 5));
    const stars = '⭐'.repeat(rating);
    const deleteRevBtn = isAdmin
      ? '<button type="button" onclick="deleteReview(' + product.id + ', ' + idx + ')" style="background:none; border:none; color:#ef4444; cursor:pointer; font-size:0.75rem; margin-left:8px;">[Delete]</button>'
      : '';

    const itemDiv = document.createElement('div');
    itemDiv.className = 'review-item';
    itemDiv.innerHTML =
      '<div class="review-item-header">' +
        '<span>' + escapeHtml(r.name) + deleteRevBtn + '</span>' +
        '<span>' + stars + '</span>' +
      '</div>' +
      '<p style="color:#475569;">' + escapeHtml(r.comment) + '</p>';
    list.appendChild(itemDiv);
  });
}

async function submitProductReview() {
  const product = products.find(p => p.id === activeModalProductId);
  if (!product) return;

  const revName = document.getElementById('rev-name').value.trim();
  const revRating = Number(document.getElementById('rev-rating').value);
  const revComment = document.getElementById('rev-comment').value.trim();

  if (!revName || !revComment) {
    alert('Please enter your name and a short review.');
    return;
  }
  if (!GOOGLE_SHEET_URL) {
    alert('Reviews are unavailable right now. Please try again later.');
    return;
  }

  const button = document.querySelector('.submit-rev-btn');
  if (button) button.disabled = true;
  try {
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'addReview', productId: product.id, name: revName, rating: revRating, comment: revComment })
    });
    const data = await res.json();
    if (!data || data.status !== 'saved') {
      alert(data && data.message ? data.message : 'Your review could not be saved. Please try again.');
      return;
    }
  } catch (err) {
    console.error('Review submit failed:', err);
    alert('Could not post your review. Please check your internet connection and try again.');
    return;
  } finally {
    if (button) button.disabled = false;
  }

  product.reviews = [{ name: revName, rating: revRating, comment: revComment, date: '' }].concat(product.reviews || []);
  localStorage.setItem('happyBasketProducts', JSON.stringify(products));
  document.getElementById('rev-name').value = '';
  document.getElementById('rev-comment').value = '';
  renderModalReviews(product);
  renderProducts(currentCategory);
  showToast('✅ Thank you! Your review has been posted.');
  syncFromGoogleSheets(() => {
    const fresh = products.find(p => p.id === activeModalProductId);
    if (fresh) renderModalReviews(fresh);
    renderProducts(currentCategory);
  }, { force: true });
}

async function deleteReview(productId, reviewIndex) {
  if (!isAdmin) return;
  const product = products.find(p => p.id === productId);
  if (!product || !Array.isArray(product.reviews)) return;
  const review = product.reviews[reviewIndex];
  if (!review || !confirm('Delete this review?')) return;

  try {
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'deleteReview', adminKey: sessionAdminKey, productId: productId, review: review })
    });
    const data = await res.json();
    if (!data || data.status !== 'saved') {
      alert('Could not delete the review. Please try again.');
      return;
    }
  } catch (err) {
    alert('Could not delete the review. Check your internet connection and try again.');
    return;
  }

  product.reviews.splice(reviewIndex, 1);
  localStorage.setItem('happyBasketProducts', JSON.stringify(products));
  renderModalReviews(product);
  renderProducts(currentCategory);
}

function closeProductModal(event, forceClose) {
  if (forceClose || event.target.id === 'product-modal') {
    document.getElementById('product-modal').style.display = 'none';
  }
}

function calculateEarnedPoints(paidAmount) {
  const amt = Number(paidAmount) || 0;
  if (amt < MIN_BILL_FOR_POINTS) return 0;
  return Math.floor(amt / 100) * POINTS_PER_100_RUPEES;
}

function pointsToRupees(points) {
  return Math.floor((Number(points) || 0) / POINTS_PER_RUPEE);
}

function redeemablePointsFor(available, subtotal) {
  const balance = Math.max(0, Number(available) || 0);
  const cap = Math.floor(Math.max(0, Number(subtotal) || 0) * POINTS_PER_RUPEE);
  const usable = Math.min(balance, cap);
  return usable - (usable % POINTS_PER_RUPEE);
}

function getCustomerAccount(phone) {
  if (!customerPointsMap[phone]) {
    customerPointsMap[phone] = { available: 0, earned: 0, redeemed: 0 };
  }
  return customerPointsMap[phone];
}

function awardAndRedeemPoints(phone, earnedPts, redeemedPts) {
  if (!isValidIndianMobile(phone)) return;
  const acct = getCustomerAccount(phone);
  acct.available = Math.max(0, acct.available - redeemedPts) + earnedPts;
  acct.earned += earnedPts;
  acct.redeemed += redeemedPts;
  localStorage.setItem('happyBasketPoints', JSON.stringify(customerPointsMap));
}

let customerDashboardOrders = [];
let customerDashboardPoints = { available: 0, earned: 0, redeemed: 0 };

function renderCustomerDashboardData() {
  const acct = customerDashboardPoints;
  const myBills = customerDashboardOrders.filter(o => o.verified);
  const rupeeVal = pointsToRupees(acct.available);

  document.getElementById('cd-avail-points').innerText = acct.available + ' Pts (₹' + rupeeVal + ')';
  document.getElementById('cd-earned-points').innerText = acct.earned + ' Pts';
  document.getElementById('cd-total-bills').innerText = myBills.length;

  const list = document.getElementById('cd-bills-list');
  list.innerHTML = '';
  if (myBills.length === 0) {
    list.innerHTML = '<p style="text-align:center; color:#64748b; padding:1rem;">No verified paid bills found for this number yet.</p>';
  } else {
    myBills.forEach(order => {
      const safeBill = String(order.billNo || '').replace(/[^A-Za-z0-9#-]/g, '');
      const itemsSummary = (order.items || []).map(i => escapeHtml(i.name) + ' (' + Number(i.qty) + 'x)').join(', ');
      const ptsNote = 'Earned: +' + (Number(order.pointsEarned) || 0) + ' Pts' + (order.pointsRedeemed ? ' | Redeemed: -' + Number(order.pointsRedeemed) + ' Pts' : '');
      const card = document.createElement('div');
      card.className = 'history-card';
      card.innerHTML = '<div><strong>' + escapeHtml(order.billNo) + ' — ' + escapeHtml(order.customer) + '</strong>' +
        '<span class="history-badge" style="background:#dcfce7; color:#15803d;">✅ PAID</span>' +
        '<div style="font-size:0.8rem; color:#64748b; margin-top:3px;">🕒 ' + escapeHtml(order.date) + ' (' + escapeHtml(order.type) + ')</div>' +
        '<div style="font-size:0.88rem; color:#334155; margin-top:4px;">' + itemsSummary + '</div>' +
        '<div style="font-size:0.8rem; color:#15803d; font-weight:700; margin-top:3px;">🎁 ' + ptsNote + '</div></div>' +
        '<div style="text-align:right;"><div style="font-size:1.15rem; font-weight:800; color:#0284c7;">₹' + (Number(order.total) || 0) + '</div>' +
        '<button type="button" class="receipt-btn" style="padding:0.35rem 0.75rem; font-size:0.8rem; margin-top:5px;" onclick="viewReceiptByBillNo(\'' + safeBill + '\')">🧾 View Receipt</button></div>';
      list.appendChild(card);
    });
  }
  document.getElementById('cust-dash-results').style.display = 'block';
}

async function lookupCustomerDashboard() {
  const phone = document.getElementById('cust-dash-phone').value.trim();
  const pin = document.getElementById('cust-dash-pin').value.trim();
  if (!isValidIndianMobile(phone)) {
    alert('Please enter a valid 10-digit mobile number.');
    return;
  }
  if (!/^\d{4,6}$/.test(pin)) {
    alert('Please enter the pickup PIN (4 to 6 digits) from a previous order.');
    return;
  }
  const button = document.querySelector('#customer-dashboard .pos-lookup-row button');
  if (button) button.disabled = true;
  try {
    const response = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'lookupCustomer', phone: phone, pin: pin })
    });
    const data = await response.json();
    if (!data || data.status !== 'ok') {
      document.getElementById('cust-dash-results').style.display = 'none';
      alert(data && data.message ? data.message : 'The mobile number and pickup PIN could not be verified.');
      return;
    }
    customerDashboardOrders = Array.isArray(data.orders) ? data.orders : [];
    customerDashboardPoints = data.points || { available: 0, earned: 0, redeemed: 0 };
    renderCustomerDashboardData();
  } catch (err) {
    console.error('Customer dashboard lookup failed:', err);
    alert('Could not verify your details. Please check your internet connection and try again.');
  } finally {
    if (button) button.disabled = false;
  }
}
let posSelectedCategory = 'all';
let posPriceManuallyEdited = false;
let posSuggestionIndex = -1;
let currentPosMatches = [];

function setPosCategoryFilter(category, btnEl) {
  posSelectedCategory = category;
  document.querySelectorAll('.pos-cat-pill').forEach(b => b.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');
  posSuggestionIndex = -1;
  onPosItemInput();
  openPosSuggestions();
  document.getElementById('pos-item-name')?.focus();
}

function normalizeSearchStr(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePosSearchInput(rawText) {
  let text = String(rawText || '').trim();
  let parsedQty = null;

  const trailingMatch = text.match(/^(.*?)\s*(?:x|\*)\s*(\d+)$/i);
  if (trailingMatch && trailingMatch[1].trim()) {
    text = trailingMatch[1].trim();
    parsedQty = Math.max(1, parseInt(trailingMatch[2], 10));
  } else {
    const leadingMatch = text.match(/^(\d+)\s*(?:x|\*)\s*(.+)$/i);
    if (leadingMatch && leadingMatch[2].trim()) {
      parsedQty = Math.max(1, parseInt(leadingMatch[1], 10));
      text = leadingMatch[2].trim();
    }
  }
  return { query: text, qty: parsedQty };
}

function getFilteredPosCatalog(query) {
  const pool = posSelectedCategory === 'all'
    ? products
    : products.filter(p => String(p.category || '').toLowerCase() === posSelectedCategory);

  const q = normalizeSearchStr(query);
  if (!q) {
    return pool.slice().sort((a, b) => Number(Boolean(a.outOfStock)) - Number(Boolean(b.outOfStock)) || a.name.localeCompare(b.name));
  }

  const scored = [];
  pool.forEach(p => {
    const nameNorm = normalizeSearchStr(p.name);
    const descNorm = normalizeSearchStr(p.desc);
    const priceStr = String(p.price || '');
    let score = 0;

    if (nameNorm === q) score = 100;
    else if (nameNorm.startsWith(q)) score = 85;
    else if (nameNorm.split(' ').some(w => w.startsWith(q))) score = 70;
    else if (nameNorm.includes(q)) score = 55;
    else if (descNorm.includes(q)) score = 35;
    else if (priceStr === q) score = 25;

    if (score > 0) {
      if (!p.outOfStock) score += 5;
      scored.push({ product: p, score: score });
    }
  });

  scored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));
  return scored.map(s => s.product);
}

function populatePosCatalogDropdown() {
  checkPosCustomerPoints();
  renderPosItems();
}

function openPosSuggestions() {
  const box = document.getElementById('pos-suggestions-box');
  const nameInput = document.getElementById('pos-item-name');
  if (!box || !nameInput) return;

  const { query } = parsePosSearchInput(nameInput.value);
  currentPosMatches = getFilteredPosCatalog(query);

  if (currentPosMatches.length === 0) {
    box.style.display = 'none';
    return;
  }

  box.innerHTML = currentPosMatches.slice(0, 12).map((p, idx) => {
    const isSelected = idx === posSuggestionIndex;
    const bg = isSelected ? '#e0f2fe' : '#ffffff';
    const stockTag = p.outOfStock
      ? '<span style="font-size:0.72rem; background:#fee2e2; color:#b91c1c; padding:1px 6px; border-radius:999px; margin-left:6px;">Out of stock</span>'
      : '';
    return '<div onmousedown="selectPosSuggestion(' + idx + ')" style="padding:0.6rem 0.85rem; cursor:pointer; background:' + bg + '; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center;">' +
      '<div><strong style="color:#0f172a; font-size:0.9rem;">' + escapeHtml(p.name) + '</strong>' + stockTag +
      '<div style="font-size:0.75rem; color:#64748b; text-transform:capitalize;">' + escapeHtml(p.category) + '</div></div>' +
      '<strong style="color:#0284c7; font-size:0.95rem;">₹' + Number(p.price) + '</strong>' +
    '</div>';
  }).join('');

  box.style.display = 'block';
}
function closePosSuggestions() {
  const box = document.getElementById('pos-suggestions-box');
  if (box) box.style.display = 'none';
  posSuggestionIndex = -1;
}

function selectPosSuggestion(idx) {
  const item = currentPosMatches[idx];
  if (!item) return;

  const nameInput = document.getElementById('pos-item-name');
  const priceInput = document.getElementById('pos-item-price');
  const qtyInput = document.getElementById('pos-item-qty');

  const { qty } = parsePosSearchInput(nameInput.value);
  if (qty !== null && qtyInput) qtyInput.value = qty;

  nameInput.value = item.name;
  if (!posPriceManuallyEdited && priceInput) {
    priceInput.value = item.price;
  }

  closePosSuggestions();
  updatePosMatchHint([item], item.name);
  priceInput.focus();
  priceInput.select();
}

function markPosPriceManual() {
  const priceInput = document.getElementById('pos-item-price');
  posPriceManuallyEdited = Boolean(priceInput && priceInput.value.trim() !== '');
  updatePosMatchHint();
}

function onPosItemInput() {
  const nameInput = document.getElementById('pos-item-name');
  const priceInput = document.getElementById('pos-item-price');
  const qtyInput = document.getElementById('pos-item-qty');
  if (!nameInput) return;

  posSuggestionIndex = -1;
  const { query, qty } = parsePosSearchInput(nameInput.value);
  if (qty !== null && qtyInput) qtyInput.value = qty;

  const matches = query ? getFilteredPosCatalog(query) : [];
  if (matches.length > 0 && !posPriceManuallyEdited && priceInput) {
    priceInput.value = matches[0].price;
  } else if (matches.length === 0 && !posPriceManuallyEdited && priceInput) {
    priceInput.value = '';
  }

  openPosSuggestions();
  updatePosMatchHint(matches, query);
}

function updatePosMatchHint(precomputedMatches, precomputedQuery) {
  const hintEl = document.getElementById('pos-match-hint');
  const nameInput = document.getElementById('pos-item-name');
  const priceInput = document.getElementById('pos-item-price');
  if (!hintEl || !nameInput) return;

  const parsed = precomputedQuery !== undefined
    ? { query: precomputedQuery }
    : parsePosSearchInput(nameInput.value);

  if (!parsed.query) {
    hintEl.innerText = '';
    return;
  }

  const matches = precomputedMatches || getFilteredPosCatalog(parsed.query);
  const typedPrice = Number(priceInput?.value);

  if (matches.length === 0) {
    hintEl.style.color = '#64748b';
    hintEl.innerText = typedPrice > 0
      ? 'Custom item: "' + parsed.query + '" @ ₹' + typedPrice + ' (this bill only)'
      : 'No catalog match — enter a Rate (₹) to add as a custom line.';
    return;
  }

  const top = matches[0];
  const isOverridden = posPriceManuallyEdited && typedPrice > 0 && typedPrice !== Number(top.price);

  if (isOverridden) {
    hintEl.style.color = '#d97706';
    hintEl.innerText = '✏️ Match: ' + top.name + ' (Catalog ₹' + top.price + ' → Overridden to ₹' + typedPrice + ' for this bill only)';
  } else {
    hintEl.style.color = '#0284c7';
    hintEl.innerText = '✓ Match: ' + top.name + ' — ₹' + top.price + ' (Change Rate box to override for this customer)';
  }
}

function handlePosKey(event, field) {
  const box = document.getElementById('pos-suggestions-box');
  const isDropdownOpen = box && box.style.display === 'block' && currentPosMatches.length > 0;

  if (field === 'name' && isDropdownOpen) {
    const visibleCount = Math.min(12, currentPosMatches.length);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      posSuggestionIndex = (posSuggestionIndex + 1) % visibleCount;
      openPosSuggestions();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      posSuggestionIndex = (posSuggestionIndex - 1 + visibleCount) % visibleCount;
      openPosSuggestions();
      return;
    }
    if (event.key === 'Escape') {
      closePosSuggestions();
      return;
    }
    if (event.key === 'Enter' && posSuggestionIndex >= 0) {
      event.preventDefault();
      selectPosSuggestion(posSuggestionIndex);
      return;
    }
  }

  if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  closePosSuggestions();
  addPosItem();
}

document.addEventListener('click', function(e) {
  if (!e.target.closest('#pos-item-name') && !e.target.closest('#pos-suggestions-box')) {
    closePosSuggestions();
  }
});

document.addEventListener('keydown', function(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    const posPage = document.getElementById('admin-pos-page');
    if (isAdmin && posPage && posPage.style.display === 'block') {
      e.preventDefault();
      generateManualPosBill();
    }
  }
});

function quickAddPosChip(itemName, itemPrice) {
  const existing = posItems.find(i => i.name === itemName && i.price === itemPrice);
  if (existing) {
    existing.qty += 1;
  } else {
    posItems.push({ name: itemName, price: itemPrice, qty: 1 });
  }
  renderPosItems();
}

function checkPosCustomerPoints() {
  const phone = document.getElementById('pos-cust-phone').value.trim();
  const infoEl = document.getElementById('pos-points-info');
  if (!isValidIndianMobile(phone)) {
    infoEl.innerText = 'Enter 10-digit mobile to check available points.';
    renderPosItems();
    return;
  }
  const acct = getCustomerAccount(phone);
  const rupeeVal = pointsToRupees(acct.available);
  infoEl.innerText = '🎁 Customer has ' + acct.available + ' Happy Points (₹' + rupeeVal + ' redeemable).';
  renderPosItems();
}

function addPosItem() {
  const nameInput = document.getElementById('pos-item-name');
  const priceInput = document.getElementById('pos-item-price');
  const qtyInput = document.getElementById('pos-item-qty');

  const rawText = nameInput.value.trim();
  const { query, qty: parsedQty } = parsePosSearchInput(rawText);
  const matches = getFilteredPosCatalog(query);
  const finalName = matches.length > 0 ? matches[0].name : query;
  const typedPrice = Number(priceInput.value);
  const finalPrice = (priceInput.value.trim() !== '' && typedPrice > 0)
    ? typedPrice
    : (matches.length > 0 ? Number(matches[0].price) : 0);

  const finalQty = parsedQty !== null
    ? parsedQty
    : (Math.max(1, Math.floor(Number(qtyInput.value))) || 1);

  if (!finalName || finalPrice <= 0) {
    const suggestions = products.slice(0, 3).map(p => p.name + ' (₹' + p.price + ')').join(', ');
    alert('Please enter a valid item name and rate (₹).' + (suggestions ? '\nCatalog examples: ' + suggestions : ''));
    return;
  }

  const existing = posItems.find(i => i.name.toLowerCase() === finalName.toLowerCase() && i.price === finalPrice);
  if (existing) {
    existing.qty += finalQty;
  } else {
    posItems.push({ name: finalName, price: finalPrice, qty: finalQty });
  }

  posPriceManuallyEdited = false;
  nameInput.value = '';
  priceInput.value = '';
  qtyInput.value = 1;
  const hintEl = document.getElementById('pos-match-hint');
  if (hintEl) hintEl.innerText = '';
  closePosSuggestions();
  nameInput.focus();
  renderPosItems();
}

function removePosItem(idx) {
  posItems.splice(idx, 1);
  renderPosItems();
}
function renderPosItems() {
  const list = document.getElementById('pos-items-list');
  if (!list) return;
  list.innerHTML = '';

  let subtotal = 0;
  posItems.forEach((item, idx) => {
    const sub = item.price * item.qty;
    subtotal += sub;

    const catalogItem = products.find(p => p.name.toLowerCase() === item.name.toLowerCase());
    const overrideTag = (catalogItem && Number(catalogItem.price) !== Number(item.price))
      ? ' <span style="font-size:0.75rem; background:#fef3c7; color:#b45309; padding:1px 6px; border-radius:6px; font-weight:700;">Special Rate (Catalog ₹' + catalogItem.price + ')</span>'
      : '';

    const row = document.createElement('div');
    row.className = 'cart-item';
    row.innerHTML =
      '<div><strong>' + escapeHtml(item.name) + '</strong>' + overrideTag +
      ' <small style="color:#64748b;">(₹' + item.price + ' x ' + item.qty + ')</small></div>' +
      '<div><strong>₹' + sub + '</strong> <button type="button" class="logout-btn" style="padding:2px 8px; margin-left:6px;" onclick="removePosItem(' + idx + ')">✕</button></div>';
    list.appendChild(row);
  });

  const discountPct = Math.max(0, Number(document.getElementById('pos-discount-percent')?.value) || 0);
  const pctDiscountRupees = discountPct > 0 ? Math.round((subtotal * discountPct) / 100) : 0;
  const pctRow = document.getElementById('pos-percent-discount-row');
  if (pctRow) {
    if (discountPct > 0 && pctDiscountRupees > 0) {
      pctRow.style.display = 'flex';
      document.getElementById('pos-percent-discount-label').innerText = 'Discount (' + discountPct + '% Off):';
      document.getElementById('pos-percent-discount-val').innerText = '- ₹' + pctDiscountRupees;
    } else {
      pctRow.style.display = 'none';
    }
  }

  const afterPctSubtotal = Math.max(0, subtotal - pctDiscountRupees);

  const phone = document.getElementById('pos-cust-phone').value.trim();
  const availPts = isValidIndianMobile(phone) ? getCustomerAccount(phone).available : 0;
  const redeemablePts = redeemablePointsFor(availPts, afterPctSubtotal);
  const redeemableRupees = pointsToRupees(redeemablePts);

  document.getElementById('pos-redeemable-pts').innerText = redeemablePts;
  document.getElementById('pos-redeemable-val').innerText = redeemableRupees;

  const redeemChecked = document.getElementById('pos-redeem-toggle').checked;
  const pointsDiscount = redeemChecked ? redeemableRupees : 0;
  const netTotal = Math.max(0, afterPctSubtotal - pointsDiscount);
  const newPoints = calculateEarnedPoints(netTotal);

  document.getElementById('pos-subtotal').innerText = '₹' + subtotal;
  document.getElementById('pos-discount-val').innerText = '- ₹' + pointsDiscount;
  document.getElementById('pos-net-total').innerText = '₹' + netTotal;
  document.getElementById('pos-points-earned').innerText = netTotal >= MIN_BILL_FOR_POINTS
    ? '+' + newPoints + ' Pts'
    : '0 Pts (Add ₹' + (MIN_BILL_FOR_POINTS - netTotal) + ' more for ' + POINTS_PER_100_RUPEES + ' Pts)';
}

function generateManualPosBill() {
  if (!isAdmin) return;
  const name = document.getElementById('pos-cust-name').value.trim() || 'Walk-in Customer';
  const phone = document.getElementById('pos-cust-phone').value.trim();

  if (posItems.length === 0) {
    alert('Add at least one item to the counter bill first.');
    return;
  }
  if (phone && !isValidIndianMobile(phone)) {
    alert('Enter a valid 10-digit mobile number (or leave blank for anonymous walk-in).');
    return;
  }

  const subtotal = posItems.reduce((s, i) => s + i.price * i.qty, 0);
  const discountPct = Math.max(0, Number(document.getElementById('pos-discount-percent')?.value) || 0);
  const pctDiscountRupees = discountPct > 0 ? Math.round((subtotal * discountPct) / 100) : 0;
  const afterPctSubtotal = Math.max(0, subtotal - pctDiscountRupees);

  const availPts = isValidIndianMobile(phone) ? getCustomerAccount(phone).available : 0;
  const redeemChecked = document.getElementById('pos-redeem-toggle').checked;
  const pointsRedeemed = redeemChecked ? redeemablePointsFor(availPts, afterPctSubtotal) : 0;
  const discountRupees = pointsToRupees(pointsRedeemed);
  const netTotal = Math.max(0, afterPctSubtotal - discountRupees);
  const pointsEarned = isValidIndianMobile(phone) ? calculateEarnedPoints(netTotal) : 0;

  if (isValidIndianMobile(phone)) {
    awardAndRedeemPoints(phone, pointsEarned, pointsRedeemed);
  }

  const saved = saveOrderToHistory('Counter POS Bill', name, phone || 'Walk-in', posItems, netTotal, true, pointsEarned, pointsRedeemed);
  if (discountPct > 0 && pctDiscountRupees > 0) {
    saved.discountPercent = discountPct;
    saved.discountAmount = pctDiscountRupees;
    saved.subtotal = subtotal;
    localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
  }

  posItems = [];
  posPriceManuallyEdited = false;
  document.getElementById('pos-cust-name').value = '';
  document.getElementById('pos-cust-phone').value = '';
  document.getElementById('pos-redeem-toggle').checked = false;
  const discSelect = document.getElementById('pos-discount-percent');
  if (discSelect) discSelect.value = '0';
  const hintEl = document.getElementById('pos-match-hint');
  if (hintEl) hintEl.innerText = '';
  checkPosCustomerPoints();
  renderPosItems();

  populateReceiptModal(saved);
}

function saveOrderToHistory(
  type,
  customerName,
  customerPhone,
  itemsArray,
  totalAmount,
  isVerifiedPaid,
  ptsEarned,
  ptsRedeemed,
  printFiles = []
) {
  const billNo = '#HB-' + secureRandomToken(8);
  const pickupPin = secureRandomDigits(6);
  const now = new Date();
  const dateStr =
    now.toLocaleDateString('en-IN') +
    ' ' +
    now.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit'
    });

  const record = {
    billNo,
    pin: pickupPin,
    date: dateStr,
    type,
    customer: customerName,
    phone: customerPhone,
    verified: Boolean(isVerifiedPaid),
    pointsEarned: Number(ptsEarned) || 0,
    pointsRedeemed: Number(ptsRedeemed) || 0,
    items: itemsArray.map(i => ({
      name: i.name,
      qty: i.qty,
      price: i.price
    })),
    total: Number(totalAmount) || 0,
    printFiles: []
  };

  orderHistory.unshift(record);
  localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));

  if (Array.isArray(printFiles) && printFiles.length > 0) {
    pushNewCustomerOrderToSheet({
      ...record,
      _printFiles: printFiles
    });
  } else if (isAdmin && sessionAdminKey) {
    syncAdminStateToGoogleSheets();
  } else {
    pushNewCustomerOrderToSheet(record);
  }

  return record;
}
function verifyAndMarkPaid(billNo) {
  if (!isAdmin) return;
  const order = orderHistory.find(o => o.billNo === billNo);
  if (!order || order.verified) return;

  if (Number(order.total) <= 0) {
    const enteredAmt = prompt('Enter final bill amount in ₹ for ' + order.customer + ' (' + order.type + '):');
    if (enteredAmt === null) return;
    const finalRupees = Number(enteredAmt);
    if (isNaN(finalRupees) || finalRupees <= 0) {
      alert('Please enter a valid amount greater than ₹0.');
      return;
    }
    order.total = finalRupees;
    if (order.items && order.items.length > 0) {
      order.items[0].price = Math.round(finalRupees / (order.items[0].qty || 1));
    }
  }

  order.verified = true;
  const earned = calculateEarnedPoints(order.total);
  order.pointsEarned = earned;
  if (isValidIndianMobile(order.phone)) {
    awardAndRedeemPoints(order.phone, earned, 0);
  }
  localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
  syncAdminStateToGoogleSheets();
  renderOrderHistory();
}

function deleteSingleOrder(billNo) {
  if (!isAdmin) return;
  const idx = orderHistory.findIndex(o => o.billNo === billNo);
  if (idx === -1) return;
  if (confirm('Delete ' + billNo + ' from order history?')) {
    orderHistory.splice(idx, 1);
    localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
    addPendingDelete([billNo]);
    syncAdminStateToGoogleSheets();
    renderOrderHistory();
  }
}

function renderOrderHistory() {
  const list = document.getElementById('order-history-list');
  if (!list) return;

  const query = (document.getElementById('history-search')?.value || '').trim().toLowerCase();
  const verifiedOrders = orderHistory.filter(o => o.verified);
  const pendingOrders = orderHistory.filter(o => !o.verified);
  const totalRevenue = verifiedOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);

  const elVer = document.getElementById('stat-verified-orders');
  const elRev = document.getElementById('stat-total-revenue');
  const elPen = document.getElementById('stat-pending-orders');
  if (elVer) elVer.innerText = verifiedOrders.length;
  if (elRev) elRev.innerText = '₹' + totalRevenue;
  if (elPen) elPen.innerText = pendingOrders.length;

  const filtered = query
    ? orderHistory.filter(o =>
        String(o.billNo || '').toLowerCase().includes(query) ||
        String(o.pin || '').includes(query) ||
        String(o.phone || '').includes(query) ||
        String(o.customer || '').toLowerCase().includes(query)
      )
    : orderHistory;

  if (filtered.length === 0) {
    list.innerHTML = '<p style="text-align:center; color:#64748b; padding:1.5rem;">No recorded orders found.</p>';
    return;
  }

  list.innerHTML = '';
  filtered.forEach(order => {
    const safeBill = String(order.billNo || '').replace(/[^A-Za-z0-9#-]/g, '');
    const itemsSummary = (order.items || []).map(i => escapeHtml(i.name) + ' (' + Number(i.qty) + 'x)').join(', ');
    const statusHtml = order.verified
      ? '<span class="history-badge" style="background:#dcfce7; color:#15803d;">✅ VERIFIED PAID (+' + (Number(order.pointsEarned) || 0) + ' Pts)</span>'
      : '<span class="history-badge" style="background:#fef3c7; color:#b45309;">⏳ PENDING WHATSAPP CHECK</span>';

    const verifyBtn = !order.verified
      ? '<button type="button" class="verify-btn" onclick="verifyAndMarkPaid(\'' + safeBill + '\')">✅ Verify &amp; Mark Paid</button>'
      : '';

    const card = document.createElement('div');
    card.className = 'history-card';
    card.innerHTML =
      '<div>' +
        '<strong>' + escapeHtml(order.billNo) + ' — ' + escapeHtml(order.customer) + '</strong>' + statusHtml +
        '<div style="font-size:0.84rem; color:#0284c7; font-weight:700; margin-top:3px;">📞 ' + escapeHtml(order.phone || 'Counter') + ' | 🔑 Pickup PIN: ' + escapeHtml(order.pin || '----') + '</div>' +
        '<div style="font-size:0.8rem; color:#64748b;">🕒 ' + escapeHtml(order.date) + ' (' + escapeHtml(order.type) + ')</div>' +
        '<div style="font-size:0.88rem; color:#334155; margin-top:4px;">' + itemsSummary + '</div>' +
      '</div>' +
      '<div style="text-align:right;">' +
        '<div style="font-size:1.15rem; font-weight:800; color:#0284c7;">₹' + (Number(order.total) || 0) + '</div>' +
        verifyBtn + pickupReminderButton(order) +
        '<button type="button" class="receipt-btn" style="padding:0.35rem 0.7rem; font-size:0.8rem; margin-top:5px;" onclick="viewReceiptByBillNo(\'' + safeBill + '\')">🧾 Bill</button>' +
        '<button type="button" class="logout-btn" style="padding:0.35rem 0.65rem; font-size:0.8rem; margin-top:5px; margin-left:4px;" onclick="deleteSingleOrder(\'' + safeBill + '\')">✕</button>' +
      '</div>';
    list.appendChild(card);
  });
}

function viewReceiptByBillNo(billNo) {
  const order = (!isAdmin ? customerDashboardOrders.find(o => o.billNo === billNo) : null) || orderHistory.find(o => o.billNo === billNo) || customerDashboardOrders.find(o => o.billNo === billNo);
  if (order) populateReceiptModal(order);
}

function exportOrdersCSV() {
  if (!isAdmin || orderHistory.length === 0) {
    alert('No orders to export yet.');
    return;
  }
  const header = ['Bill No', 'PIN', 'Status', 'Date', 'Type', 'Customer', 'Phone', 'Points Earned', 'Points Redeemed', 'Items', 'Total (INR)'];
  const rows = orderHistory.map(o => [
    o.billNo, o.pin || '', o.verified ? 'PAID' : 'PENDING', o.date, o.type, o.customer, o.phone || '',
    o.pointsEarned || 0, o.pointsRedeemed || 0,
    (o.items || []).map(i => i.name + ' x' + i.qty).join(' | '),
    o.total
  ].map(csvCell).join(','));
  const csv = [header.map(csvCell).join(',')].concat(rows).join('\n') + '\n';
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'happy-basket-orders.csv';
  a.click();
}

function clearOrderHistory() {
  if (!isAdmin) return;
  if (confirm('Permanently erase all saved order history?')) {
    addPendingDelete(orderHistory.map(o => o.billNo));
    orderHistory = [];
    localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
    syncAdminStateToGoogleSheets();
    renderOrderHistory();
  }
}

function populateReceiptModal(order) {
  document.getElementById('rec-bill-no').innerText = order.billNo;
  document.getElementById('rec-date').innerText = order.date;
  document.getElementById('rec-cust-name').innerText = order.customer;
  document.getElementById('rec-cust-phone').innerText = order.phone || '-';

  const banner = document.getElementById('rec-status-banner');
  const footNote = document.getElementById('rec-foot-note');
  const ptsBox = document.getElementById('rec-points-summary');

  if (order.verified) {
    banner.innerText = 'OFFICIAL PAID RECEIPT';
    banner.classList.add('paid');
    footNote.innerText = 'Thank you for shopping at Happy Basket! Visit again 😊';
    if (isValidIndianMobile(order.phone)) {
      const isCustomerDashboardReceipt = !isAdmin && customerDashboardOrders.some(o => o.billNo === order.billNo);
      const acct = isCustomerDashboardReceipt ? customerDashboardPoints : getCustomerAccount(order.phone);
      const rupeeVal = pointsToRupees(acct.available);
      ptsBox.style.display = 'block';
      ptsBox.innerText = '🎁 Points Earned: +' + (order.pointsEarned || 0) + ' Pts' +
        (order.pointsRedeemed ? ' | Redeemed: -' + order.pointsRedeemed + ' Pts' : '') +
        ' | Balance: ' + acct.available + ' Pts (₹' + rupeeVal + ')';
    } else {
      ptsBox.style.display = 'none';
    }
  } else {
    banner.innerText = 'ESTIMATE SLIP (UNPAID)';
    banner.classList.remove('paid');
    ptsBox.style.display = 'none';
    footNote.innerText = 'Unpaid estimate only. Valid only after WhatsApp confirmation & counter payment.';
  }

  const tbody = document.getElementById('rec-items-body');
  tbody.innerHTML = '';
  order.items.forEach(item => {
    const sub = item.price * item.qty;
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + escapeHtml(item.name) + '</td><td>' + item.qty + '</td><td>₹' + item.price + '</td><td>₹' + sub + '</td>';
    tbody.appendChild(tr);
  });
  if (Number(order.discountPercent) > 0 && Number(order.discountAmount) > 0) {
    const discTr = document.createElement('tr');
    discTr.innerHTML =
      '<td colspan="3" style="text-align:right; color:#15803d; font-weight:700;">Discount (' + Number(order.discountPercent) + '% Off)</td>' +
      '<td style="color:#15803d; font-weight:700;">- ₹' + Number(order.discountAmount) + '</td>';
    tbody.appendChild(discTr);
  }

  document.getElementById('rec-grand-total').innerText = '₹' + order.total;
  document.getElementById('receipt-modal').style.display = 'flex';
}

function openEstimateSlip() {
  if (cart.length === 0) {
    alert('Add at least one item to your basket first.');
    return;
  }
  const custName = document.getElementById('cust-name').value.trim() || 'Guest';
  const custPhone = document.getElementById('cust-phone').value.trim() || 'Not provided';
  const total = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN') + ' ' + now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  populateReceiptModal({ billNo: '#ESTIMATE', date: dateStr, customer: custName, phone: custPhone, items: cart, total: total, verified: false });
}

function closeReceiptModal(event, forceClose) {
  if (forceClose || event.target.id === 'receipt-modal') {
    document.getElementById('receipt-modal').style.display = 'none';
  }
}

function toggleBasket() {
  const drawer = document.getElementById('cart-drawer');
  const overlay = document.getElementById('cart-overlay');
  drawer.classList.toggle('open');
  overlay.style.display = drawer.classList.contains('open') ? 'block' : 'none';
  renderBasket();
}

function toggleAddressField() {
  updateWhatsAppLink();
}

function addToCart(name, price, quantity) {
  const qtyToAdd = quantity || 1;
  const existing = cart.find(item => item.name === name);
  if (existing) {
    existing.qty += qtyToAdd;
  } else {
    cart.push({ name: name, price: price, qty: qtyToAdd });
  }
  updateBasketCount();
  toggleBasket();
}

function changeQty(index, amount) {
  cart[index].qty += amount;
  if (cart[index].qty <= 0) cart.splice(index, 1);
  updateBasketCount();
  renderBasket();
}

function updateBasketCount() {
  document.getElementById('cart-count').innerText = cart.reduce((sum, item) => sum + item.qty, 0);
}

function renderBasket() {
  const container = document.getElementById('cart-items');
  const totalEl = document.getElementById('cart-total-price');
  container.innerHTML = '';

  if (cart.length === 0) {
    container.innerHTML = '<p style="text-align:center; color:#64748b; margin-top:2rem;">Your Happy Basket is empty.</p>';
    totalEl.innerText = '₹0';
    updateWhatsAppLink();
    return;
  }

  let total = 0;
  cart.forEach((item, index) => {
    const itemTotal = item.price * item.qty;
    total += itemTotal;
    const row = document.createElement('div');
    row.className = 'cart-item';
    row.innerHTML =
      '<div><strong>' + escapeHtml(item.name) + '</strong><br><small style="color:#64748b;">₹' + item.price + ' x ' + item.qty + ' = ₹' + itemTotal + '</small></div>' +
      '<div class="qty-controls"><button onclick="changeQty(' + index + ', -1)">-</button><span>' + item.qty + '</span><button onclick="changeQty(' + index + ', 1)">+</button></div>';
    container.appendChild(row);
  });

  totalEl.innerText = '₹' + total;
  updateWhatsAppLink();
}
function buildWhatsAppOrderMessage(custName, custPhone, billNo, pin) {
  let message = "Hello Happy Basket! 🧺\n";
  if (billNo && pin) message += "*Order Ref:* " + billNo + " | *Pickup PIN:* " + pin + "\n";
  message += "*Name:* " + (custName || "Customer") + "\n*Mobile:* " + (custPhone || "-") + "\n*Order Type:* Store Pickup\n\n*Order Details:*\n";

  let total = 0;
  cart.forEach((item, i) => {
    const sub = item.price * item.qty;
    message += (i + 1) + ". " + item.name + " (" + item.qty + "x) - ₹" + sub + "\n";
    total += sub;
  });

  message += "\n*Total Payable: ₹" + total + "*";
  return message;
}

function updateWhatsAppLink() {
  const link = document.getElementById('whatsapp-link');
  if (!link) return;
  const msg = buildWhatsAppOrderMessage(document.getElementById('cust-name').value.trim(), document.getElementById('cust-phone').value.trim(), null, null);
  link.href = 'https://wa.me/' + SHOP_WHATSAPP + '?text=' + encodeURIComponent(msg);
}

function validateOrder() {
  if (cart.length === 0) {
    alert("Your basket is empty!");
    return false;
  }
  const custName = document.getElementById('cust-name').value.trim();
  const custPhone = document.getElementById('cust-phone').value.trim();

  if (custName.length < 2) {
    alert("Please enter your full name before ordering.");
    return false;
  }
  if (!isValidIndianMobile(custPhone)) {
    alert("Please enter a valid 10-digit Indian mobile number so we can credit your Happy Points.");
    return false;
  }

  const total = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const saved = saveOrderToHistory('WhatsApp Pickup', custName, custPhone, cart, total, false, 0, 0);
  const msg = buildWhatsAppOrderMessage(custName, custPhone, saved.billNo, saved.pin);
  const waUrl = 'https://wa.me/' + SHOP_WHATSAPP + '?text=' + encodeURIComponent(msg);

  cart = [];
  updateBasketCount();
  renderBasket();
  toggleBasket();

  window.location.href = waUrl;
  return false;
}

function updatePrintFileList() {
  const input = document.getElementById('print-files');
  const summary = document.getElementById('print-file-summary');
  if (!input || !summary) return;
  const files = Array.from(input.files);
  summary.innerText = files.length === 0 ? 'No files selected yet.' : '✅ ' + files.length + ' file(s) ready: ' + files.map(f => f.name).join(', ');
}

function handleCameraCapture(cameraInputId, targetInputId, onUpdateFn) {
  const camInput = document.getElementById(cameraInputId);
  const targetInput = document.getElementById(targetInputId);
  if (!camInput || !targetInput || !camInput.files || camInput.files.length === 0) return;

  const dt = new DataTransfer();
  Array.from(targetInput.files || []).forEach(f => dt.items.add(f));
  Array.from(camInput.files).forEach(f => {
    const stampedName = f.name === 'image.jpg'
      ? 'photo-' + Date.now() + '.jpg'
      : f.name;
    dt.items.add(new File([f], stampedName, { type: f.type || 'image/jpeg' }));
  });

  targetInput.files = dt.files;
  camInput.value = '';
  if (typeof onUpdateFn === 'function') onUpdateFn();
}

function updateAdminPhotoPreview() {
  const input = document.getElementById('prod-image');
  const summary = document.getElementById('prod-photo-summary');
  if (!input || !summary) return;
  const count = input.files ? input.files.length : 0;
  summary.innerText = count === 0
    ? 'No photos selected yet.'
    : '✅ ' + count + ' photo(s) ready to upload.';
}
let isSubmittingPrintOrder = false;

function fileToBase64Obj(file) {
  if (file.type && file.type.startsWith('image/')) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
          const canvas = document.createElement('canvas');
          const maxDim = 1400;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve({
            name: file.name.replace(/\.[^.]+$/, '') + '.jpg',
            dataUrl: canvas.toDataURL('image/jpeg', 0.82)
          });
        };
        img.onerror = () => reject(new Error('Could not process image ' + file.name));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('Could not read ' + file.name));
      reader.readAsDataURL(file);
    });
  }

  return new Promise((resolve, reject) => {
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error('PDF "' + file.name + '" is over 5MB. Please send large PDFs directly inside WhatsApp.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, dataUrl: reader.result });
    reader.onerror = () => reject(new Error('Could not read ' + file.name));
    reader.readAsDataURL(file);
  });
}

function setPrintButtonProgress(btn, pct, labelText) {
  if (!btn) return;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  btn.innerHTML =
    '<span class="wa-progress-wrap">' +
      '<span class="wa-ring" style="--pct:' + clamped + ';"></span>' +
      '<span class="wa-ring-pct">' + escapeHtml(labelText) + ' (' + clamped + '%)</span>' +
    '</span>';
}

async function sendPrintOrder() {
  if (isSubmittingPrintOrder) return;

  const name = document.getElementById('print-cust-name').value.trim();
  const phone = document.getElementById('print-cust-phone').value.trim();
  if (name.length < 2 || !isValidIndianMobile(phone)) {
    alert('Please enter your full name and a valid 10-digit Indian mobile number.');
    return;
  }

  const files = Array.from(document.getElementById('print-files')?.files || []);
  const color = document.getElementById('print-color').value;
  const size = document.getElementById('print-size').value;
  const sides = document.getElementById('print-sides').value;
  const copies = Number(document.getElementById('print-copies').value) || 1;
  const notes = document.getElementById('print-notes').value.trim();

  const submitBtn = document.querySelector('#printing .whatsapp-order-btn');
  isSubmittingPrintOrder = true;
  let progressTimer = null;
  let currentPct = 5;

  if (submitBtn) {
    submitBtn.disabled = true;
    setPrintButtonProgress(submitBtn, currentPct, files.length > 0 ? 'Preparing photo' : 'Creating order');
  }

  try {
    let encodedFiles = [];
    if (files.length > 0) {
      const slice = files.slice(0, 5);
      for (let i = 0; i < slice.length; i++) {
        currentPct = Math.round(((i + 0.5) / slice.length) * 35);
        setPrintButtonProgress(submitBtn, currentPct, 'Compressing photo ' + (i + 1) + '/' + slice.length);
        const encoded = await fileToBase64Obj(slice[i]);
        encodedFiles.push(encoded);
      }
    }

    currentPct = 40;
    setPrintButtonProgress(submitBtn, currentPct, files.length > 0 ? 'Uploading to shop' : 'Saving order');

    progressTimer = setInterval(() => {
      if (currentPct < 92) {
        currentPct += currentPct < 70 ? 4 : 1.5;
        setPrintButtonProgress(submitBtn, currentPct, files.length > 0 ? 'Uploading photo' : 'Saving order');
      }
    }, 250);

    const saved = saveOrderToHistory(
      'Printout',
      name,
      phone,
      [{ name: color + ' ' + size + ' (' + sides + ')', qty: copies, price: 0 }],
      0,
      false,
      0,
      0,
      encodedFiles
    );

    await flushUnsentOrders();
    clearInterval(progressTimer);
    progressTimer = null;

    if (encodedFiles.length > 0 && unsentOrders.some(o => o.billNo === saved.billNo)) {
     throw new Error(lastUploadError || 'Photo upload did not complete. Please check your internet connection and try again.');
    }

    setPrintButtonProgress(submitBtn, 100, 'Uploaded ✓ Opening WhatsApp');

    if (isAdmin && sessionAdminKey) {
      await syncFromGoogleSheets(null, { force: true });
    }

    let msg = "Hello Happy Basket!\n*NEW PRINT REQUEST*\n*Order Ref:* " + saved.billNo + " | *Pickup PIN:* " + saved.pin + "\n*Name:* " + name + "\n*Mobile:* " + phone + "\n*Color:* " + color + "\n*Size:* " + size + "\n*Sides:* " + sides + "\n*Copies:* " + copies + "\n";
    msg += files.length > 0 ? "*Files (" + files.length + "):* " + files.map(f => f.name).join(', ') + "\n" : "*Files:* Sending in chat\n";
    if (notes) msg += "*Notes:* " + notes + "\n";

    const waUrl = 'https://' + 'wa.me/' + SHOP_WHATSAPP + '?text=' + encodeURIComponent(msg);
    alert("Order Confirmed! Pickup PIN: " + saved.pin + "\nTap OK to open WhatsApp.");
    window.location.assign(waUrl);
  } catch (err) {
    if (progressTimer) clearInterval(progressTimer);
    alert(err.message || 'Could not process your printout request. Please try again.');
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    isSubmittingPrintOrder = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerText = '📲 Verify & Send Print Request on WhatsApp';
    }
  }
}
renderProducts('all');
applyStoreTimings();
syncFromGoogleSheets();

if (adminSyncTimer) clearInterval(adminSyncTimer);
adminSyncTimer = setInterval(() => {
  if (isAdmin && sessionAdminKey) {
    syncFromGoogleSheets(null, { force: true });
  }
}, 5000);

let selectedPrintPhotoKeys = new Set();

function getAllCustomerPrintPhotos() {
  const list = [];

  orderHistory.forEach(order => {
    if (!Array.isArray(order.printFiles)) return;

    order.printFiles.forEach((file, idx) => {
      if (!file) return;

      const fileId = String(file.id || '');
      const fileUrl = String(file.url || '');

      if (!fileId && !fileUrl) return;

      list.push({
        key: order.billNo + '::' + (fileId || idx),
        billNo: order.billNo,
        customer: order.customer,
        date: order.date,
        fileId,
        name: file.name || ('File ' + (idx + 1)),
        url: fileUrl || (
          'https://' + 'drive.google' + '.com/uc?export=view&id=' +
          encodeURIComponent(fileId)
        )
      });
    });
  });

  return list;
}
function renderPrintPhotosGallery() {
  const grid = document.getElementById('print-photos-grid');
  if (!grid) return;

  const photos = getAllCustomerPrintPhotos();
  updateSelectedPhotosCount();

  if (photos.length === 0) {
    grid.innerHTML = '<p style="text-align:center; grid-column:1/-1; color:#64748b; padding:1.5rem;">No pending customer printout photos or files. Drive storage is clear!</p>';
    return;
  }

  grid.innerHTML = photos.map(item => {
    const isChecked = selectedPrintPhotoKeys.has(item.key);
    const isPdf = /\.pdf$/i.test(item.name);
    const safeKey = escapeHtml(item.key);
    const thumbUrl = item.fileId
      ? 'https://' + 'drive.google' + '.com/thumbnail?id=' + encodeURIComponent(item.fileId) + '&sz=w1000&t=' + Date.now()
      : item.url;

    const previewHtml = isPdf
      ? '<div style="height:150px; background:#f1f5f9; border-radius:12px; display:flex; align-items:center; justify-content:center; font-weight:800; color:#0284c7; margin-bottom:0.6rem;">📄 PDF DOCUMENT</div>'
      : '<img src="' + escapeHtml(thumbUrl) + '" alt="' + escapeHtml(item.name) + '" referrerpolicy="no-referrer" onclick="openPrintPhotoPreview(\'' + escapeHtml(thumbUrl) + '\', \'' + escapeHtml(item.name) + '\')" style="width:100%; height:150px; object-fit:cover; border-radius:12px; margin-bottom:0.6rem; background:#f1f5f9; cursor:pointer;" />';

    const openBtnHtml = isPdf
      ? '<a href="' + escapeHtml(item.url) + '" target="_blank" rel="noopener" class="receipt-btn" style="text-align:center; text-decoration:none; padding:0.4rem; font-size:0.82rem;">🔍 Open / Print PDF</a>'
      : '<button type="button" class="receipt-btn" style="width:100%; padding:0.4rem; font-size:0.82rem; cursor:pointer;" onclick="openPrintPhotoPreview(\'' + escapeHtml(thumbUrl) + '\', \'' + escapeHtml(item.name) + '\')">🔍 View / Print Photo</button>';

    return '<div class="card" style="padding:0.85rem; border:' + (isChecked ? '2px solid #db2777' : '1px solid rgba(15,23,42,0.08)') + ';">' +
      '<label style="display:flex; align-items:center; gap:0.45rem; font-weight:700; font-size:0.85rem; color:#0f172a; margin-bottom:0.5rem; cursor:pointer;">' +
        '<input type="checkbox" ' + (isChecked ? 'checked' : '') + ' onchange="toggleSinglePrintPhoto(\'' + safeKey + '\', this.checked)" /> Select to Delete' +
      '</label>' +
      previewHtml +
      '<div style="font-size:0.85rem; font-weight:700; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + escapeHtml(item.name) + '</div>' +
      '<div style="font-size:0.78rem; color:#0284c7; font-weight:700;">' + escapeHtml(item.billNo) + ' • ' + escapeHtml(item.customer) + '</div>' +
      '<div style="font-size:0.74rem; color:#64748b; margin-bottom:0.6rem;">' + escapeHtml(item.date) + '</div>' +
      openBtnHtml +
    '</div>';
  }).join('');
}

function printSinglePhotoOnly(imgUrl, title) {
  const win = window.open('', '_blank', 'width=850,height=950');
  if (!win) {
    alert('Please allow popups for this site to print photos.');
    return;
  }
  const safeSrc = escapeHtml(imgUrl);
  const safeTitle = escapeHtml(title || 'Print Photo');
  win.document.open();
  win.document.write(
    '<!DOCTYPE html><html><head><title>' + safeTitle + '</title>' +
    '<style>@page{margin:10mm;}body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff;}img{max-width:100%;max-height:96vh;object-fit:contain;}</style>' +
    '</head><body>' +
    '<img src="' + safeSrc + '" referrerpolicy="no-referrer" onload="setTimeout(function(){window.print();window.close();},150);" />' +
    '</body></html>'
  );
  win.document.close();
}

function openPrintPhotoPreview(imgUrl, title) {
  let modal = document.getElementById('print-photo-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'print-photo-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.85);z-index:99999;display:flex;align-items:center;justify-content:center;padding:1rem;';
    modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };
    document.body.appendChild(modal);
  }
  modal.innerHTML =
    '<div style="background:#ffffff;border-radius:16px;max-width:680px;width:100%;padding:1.25rem;box-shadow:0 20px 50px rgba(0,0,0,0.4);text-align:center;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">' +
        '<strong style="color:#0f172a;font-size:0.95rem;">' + escapeHtml(title) + '</strong>' +
        '<button type="button" onclick="document.getElementById(\'print-photo-modal\').style.display=\'none\'" style="background:#e2e8f0;border:none;border-radius:8px;padding:0.3rem 0.7rem;font-weight:700;cursor:pointer;">✕ Close</button>' +
      '</div>' +
      '<div style="background:#f8fafc;border-radius:12px;padding:0.75rem;margin-bottom:0.9rem;max-height:70vh;overflow:auto;">' +
        '<img src="' + escapeHtml(imgUrl) + '" referrerpolicy="no-referrer" style="max-width:100%;max-height:64vh;object-fit:contain;border-radius:8px;" />' +
      '</div>' +
      '<button type="button" onclick="printSinglePhotoOnly(\'' + escapeHtml(imgUrl) + '\', \'' + escapeHtml(title) + '\')" class="whatsapp-order-btn" style="width:100%;padding:0.65rem;font-size:0.95rem;">🖨 Print Photo Now</button>' +
    '</div>';
  modal.style.display = 'flex';
}
function toggleSinglePrintPhoto(key, checked) {
  if (checked) selectedPrintPhotoKeys.add(key);
  else selectedPrintPhotoKeys.delete(key);
  renderPrintPhotosGallery();
}

function toggleSelectAllPrintPhotos() {
  const photos = getAllCustomerPrintPhotos();
  if (photos.length === 0) return;
  if (selectedPrintPhotoKeys.size === photos.length) {
    selectedPrintPhotoKeys.clear();
  } else {
    photos.forEach(p => selectedPrintPhotoKeys.add(p.key));
  }
  renderPrintPhotosGallery();
}

function updateSelectedPhotosCount() {
  const btn = document.getElementById('delete-selected-photos-btn');
  if (btn) btn.innerText = '🗑 Delete Selected (' + selectedPrintPhotoKeys.size + ')';
}

async function deleteSelectedPrintPhotos() {
  if (!isAdmin || !sessionAdminKey) return;
  if (selectedPrintPhotoKeys.size === 0) {
    alert('Please tick at least one photo or file to delete.');
    return;
  }
  if (!confirm('Permanently delete ' + selectedPrintPhotoKeys.size + ' selected file(s) from Drive? (Customer receipts will remain saved.)')) return;

  const photos = getAllCustomerPrintPhotos().filter(p => selectedPrintPhotoKeys.has(p.key));
  const fileIds = photos.map(p => p.fileId).filter(Boolean);

  try {
    const res = await fetch(GOOGLE_SHEET_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'deletePrintFiles', adminKey: sessionAdminKey, fileIds: fileIds })
    });
    const data = await res.json();
    if (!data || data.status !== 'deleted') throw new Error('Delete failed');

    const deletedIds = new Set(fileIds);
    orderHistory.forEach(order => {
      if (Array.isArray(order.printFiles)) {
        order.printFiles = order.printFiles.filter(f => !deletedIds.has(f.id));
      }
    });
    selectedPrintPhotoKeys.clear();
    localStorage.setItem('happyBasketOrders', JSON.stringify(orderHistory));
    syncAdminStateToGoogleSheets();
    renderPrintPhotosGallery();
    showToast('🗑 Selected photos deleted (Receipts kept)');
  } catch (err) {
    alert('Could not delete selected files. Check your connection.');
  }
}
