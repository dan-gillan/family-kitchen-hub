/* ==========================================================================
   Family Kitchen Hub — Enhanced Offline-First PWA Application
   ========================================================================== */
(function () {
  'use strict';

  const STORAGE_KEY = 'gillanFamilyMealState_v9';
  const LEGACY_KEYS = ['gillanFamilyMealState_v8', 'gillanFamilyMealState_v7', 'gillanFamilyMealState_v6'];
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const MS_PER_DAY = 86400000;

  const DEFAULT_STAPLES = [
    { name: 'Salt', active: true },
    { name: 'Black Pepper', active: true },
    { name: 'Olive Oil', active: true },
    { name: 'Vegetable Oil', active: true },
    { name: 'Garlic Granules', active: true },
    { name: 'Smoked Paprika', active: true },
    { name: 'Dried Mixed Herbs', active: true },
    { name: 'Chicken Stock Cubes', active: true },
    { name: 'Beef Stock Cubes', active: true },
    { name: 'Soy Sauce', active: true },
    { name: 'Tomato Purée', active: true },
    { name: 'Plain Flour', active: true }
  ];

  const HARDWARE_PROFILE_PROMPT =
    'MANDATORY KITCHEN APPLIANCE RULES FOR COOKING STEPS: ' +
    'Never mention full model numbers (never write BLIXTSNABB or HB150UK). ' +
    '1) Call the air fryer "the CRISPi" or "CRISPi air fryer": reference the glass container, inserting the crisper plate, and modes (Max Crisp, Air Fry, Bake, Recrisp). ' +
    '2) Call the soup maker/food processor "the blender": for soups, sauces, or purees, specify using its built-in heating element (Sauté onions/garlic in the jug first, add stock/ingredients, and run the Smooth Soup or Chunky Soup setting). ' +
    '3) Call the induction stove "the hob": never refer to zones by numbers. Reference practical induction features naturally (power levels 1-9, using Boost for rapid boiling or searing, Bridge mode for large pans/griddles, or Pre-Set Cooking mode where the front of the flexible area is high heat, middle is medium, and sliding the pan to the rear drops it to a simmer). Never mention a slow cooker.';

  let state = {
    inventoryChips: [],
    weeklyPlan: {},
    regularRecipes: [],
    pantryStaples: [],
    aisleOrder: ['Produce & Bakery', 'Meat & Fish', 'Chilled & Dairy', 'Pantry & Tins', 'Frozen', 'Household & Extras'],
    extraItems: [],
    checkedGroceryKeys: [],
    pendingSync: false,
    geminiApiKey: '',
    cloudSyncUrl: '',
    lastUpdated: 0
  };

  // Runtime UI state
  let selectedZone = 'Auto';
  let activeDayModalTarget = null;
  let pendingRecipeToPlan = null;
  let activeRecipeFilter = 'ALL';
  let recipeSearchQuery = '';
  let pickMealSearchQuery = '';
  let swapSourceDay = null;
  let batchContext = null;
  let moveZoneChipIdx = null;
  let currentCookingRecipe = null; // { rec, scale, customSteps, isPreviewIdx, completedSteps: Set }
  let wakeLockSentinel = null;
  let recognition = null;
  let lastAiInventedRecipes = [];
  let cloudPushTimer = null;
  let isPullingCloud = false;
  let activeDiscoveredModel = null;
  let toastTimer = null;

  // PWA & Timers state
  let deferredInstallPrompt = null;
  let swRegistration = null;
  let activeTimers = []; // { id, label, remainingSec, totalSec, running, finished }
  let timerIntervalId = null;

  /* ========================================================================
     Helpers & Security
     ======================================================================== */
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeWord(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  }

  function zoneContainerId(zone) {
    return zone === 'Out of Stock' ? 'OutOfStock' : zone;
  }

  function formatAmount(val) {
    const num = Number(val);
    if (!isFinite(num)) return '';
    return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
  }

  function getTodayName() {
    const jsDay = new Date().getDay(); // 0=Sun, 1=Mon
    return DAYS[jsDay === 0 ? 6 : jsDay - 1];
  }

  function showToast(msg, isError) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.toggle('toast-error', !!isError);
    t.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.add('hidden');
    }, 3400);
  }

  function inferAisleLocal(itemText, zone) {
    const low = String(itemText || '').toLowerCase();
    if (zone === 'Freezer' || /frozen|wedges|fish finger|peas|ice /.test(low)) return 'Frozen';
    if (/chicken|beef|mince|pork|sausage|salmon|steak|bacon|lamb|turkey|prawns|cod/.test(low)) return 'Meat & Fish';
    if (/milk|cheese|cheddar|halloumi|cream|yoghurt|yogurt|butter|chorizo|egg|mozzarella|parmesan/.test(low)) return 'Chilled & Dairy';
    if (/pepper|onion|potato|carrot|broccoli|spinach|lettuce|banana|apple|bread|wrap|roll|naan|garlic|tomato|courgette|mushroom|berry|berries|lemon|lime/.test(low)) {
      if (!/tin|chopped|passata|puree|purée/.test(low)) return 'Produce & Bakery';
    }
    if (/foil|bin|bag|toilet|soap|calpol|spray|pull-up|napp|kitchen roll|washing/.test(low)) return 'Household & Extras';
    return 'Pantry & Tins';
  }

  function detectZoneLocal(itemText) {
    if (selectedZone !== 'Auto') return selectedZone;
    const low = String(itemText || '').toLowerCase();
    if (/frozen|freezer|ice |wedges|fish finger|peas/.test(low)) return 'Freezer';
    if (/pasta|pastor|spaghetti|macaroni|penne|tin|rice|jar|beans|wrap|noodle|pesto|coconut|puree|purée|cereal|coffee|flour|passata|oats|bread|oil|sauce|stock/.test(low)) return 'Cupboard';
    return 'Fridge';
  }

  function fixVoiceTyposLocal(str) {
    return String(str || '')
      .replace(/\bpastor\b/gi, 'Pasta')
      .replace(/\bpaster\b/gi, 'Pasta')
      .replace(/\bmints\b/gi, 'Mince');
  }

  function migrateInventoryChips(chips) {
    if (!Array.isArray(chips)) return [];
    const ts = Date.now();
    return chips.map(function (c) {
      if (typeof c === 'string') {
        const cleaned = fixVoiceTyposLocal(c);
        const z = detectZoneLocal(cleaned);
        return { name: cleaned, qty: 1, zone: z, aisle: inferAisleLocal(cleaned, z), addedAt: ts };
      }
      const cleanedName = fixVoiceTyposLocal(c.name || 'Item');
      const z = c.zone || 'Fridge';
      return {
        name: cleanedName,
        qty: typeof c.qty === 'number' && c.qty > 0 ? c.qty : 1,
        zone: z,
        aisle: c.aisle || inferAisleLocal(cleanedName, z),
        addedAt: c.addedAt || ts
      };
    });
  }

  function cleanRecipes(recipes) {
    if (!Array.isArray(recipes)) return [];
    return recipes.map(function (r) {
      const copy = Object.assign({}, r);
      delete copy.kidNote;
      if (copy.appliance === 'Slow Cooker' || copy.appliance === 'Ninja Soup Maker') copy.appliance = 'Blender';
      if (Array.isArray(copy.steps)) {
        copy.steps = copy.steps.map(function (s) {
          return String(s)
            .replace(/BLIXTSNABB\s*induction\s*hob/gi, 'hob')
            .replace(/BLIXTSNABB\s*hob/gi, 'hob')
            .replace(/BLIXTSNABB/gi, 'hob')
            .replace(/Ninja\s*Foodi\s*HB150UK/gi, 'blender')
            .replace(/HB150UK/gi, 'blender');
        });
      }
      if (!Array.isArray(copy.ingredients)) copy.ingredients = [];
      if (!Array.isArray(copy.transformers)) copy.transformers = [];
      return copy;
    });
  }

  function inferZoneFromAisle(aisle, name) {
    if (aisle === 'Frozen') return 'Freezer';
    if (aisle === 'Pantry & Tins' || aisle === 'Household & Extras') return 'Cupboard';
    if (aisle === 'Meat & Fish' || aisle === 'Chilled & Dairy') return 'Fridge';
    const low = String(name || '').toLowerCase();
    if (/bread|wrap|roll|naan|potato|onion|garlic|banana/.test(low)) return 'Cupboard';
    return 'Fridge';
  }

  /* ========================================================================
     PWA: Service Worker, Install Prompt, Offline Status, Mobile Tabs
     ======================================================================== */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        swRegistration = reg;

        if (reg.waiting) showUpdateBanner();

        reg.addEventListener('updatefound', function () {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', function () {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdateBanner();
            }
          });
        });
      }).catch(function () {
        // Silently ignore if opened via file:// protocol
      });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });
    });

    const reloadBtn = document.getElementById('swReloadBtn');
    if (reloadBtn) {
      reloadBtn.addEventListener('click', function () {
        if (swRegistration && swRegistration.waiting) {
          swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        } else {
          window.location.reload();
        }
      });
    }
  }

  function showUpdateBanner() {
    const banner = document.getElementById('swUpdateBanner');
    if (banner) banner.classList.remove('hidden');
  }

  function setupInstallPrompt() {
    const headerInstallBtn = document.getElementById('installAppBtn');
    const modalInstallBtn = document.getElementById('modalInstallBtn');
    const guideText = document.getElementById('installGuideText');

    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isStandalone && guideText) {
      guideText.innerHTML = '✅ <b>Already installed!</b> You are running Family Kitchen Hub in standalone app mode.';
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (headerInstallBtn) headerInstallBtn.classList.remove('hidden');
      if (modalInstallBtn) modalInstallBtn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', function () {
      deferredInstallPrompt = null;
      if (headerInstallBtn) headerInstallBtn.classList.add('hidden');
      if (modalInstallBtn) modalInstallBtn.classList.add('hidden');
      if (guideText) guideText.innerHTML = '✅ <b>Installed!</b> Launch Family Kitchen Hub anytime from your Home Screen.';
      showToast('Family Kitchen Hub installed as an app!');
    });

    if (headerInstallBtn) {
      headerInstallBtn.addEventListener('click', triggerInstallPrompt);
    }
  }

  async function triggerInstallPrompt() {
    if (!deferredInstallPrompt) {
      openModal('syncModal');
      showToast('Use your browser menu → Add to Home Screen to install.');
      return;
    }
    deferredInstallPrompt.prompt();
    try {
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        showToast('Installing Family Kitchen Hub...');
      }
    } catch (e) {}
    deferredInstallPrompt = null;
    const headerInstallBtn = document.getElementById('installAppBtn');
    const modalInstallBtn = document.getElementById('modalInstallBtn');
    if (headerInstallBtn) headerInstallBtn.classList.add('hidden');
    if (modalInstallBtn) modalInstallBtn.classList.add('hidden');
  }

  function setupNetworkStatus() {
    function updateOnlineUI() {
      const offlineBanner = document.getElementById('offlineBanner');
      const online = navigator.onLine;
      if (offlineBanner) offlineBanner.classList.toggle('hidden', online);

      if (!online) {
        if (state.cloudSyncUrl) {
          updateCloudBadge('error', state.pendingSync ? 'Offline (Queued)' : 'Offline Mode');
        }
      } else if (state.cloudSyncUrl && state.pendingSync) {
        showToast('Back online! Syncing saved changes to Google Sheet...');
        pushToCloud();
      } else if (state.cloudSyncUrl) {
        updateCloudBadge('synced', 'Sheet Synced');
      }
    }

    window.addEventListener('online', updateOnlineUI);
    window.addEventListener('offline', updateOnlineUI);
    updateOnlineUI();
  }

  function setMobileTab(tab) {
    const valid = ['stock', 'week', 'shop', 'recipes'];
    const target = valid.indexOf(tab) !== -1 ? tab : 'stock';
    document.body.setAttribute('data-mobile-tab', target);
    document.querySelectorAll('#mobileNav .nav-tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === target);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function updateMobileBadges() {
    const now = Date.now();
    const expiringCount = state.inventoryChips.filter(function (c) {
      return c.zone === 'Fridge' && c.addedAt && Math.floor((now - c.addedAt) / MS_PER_DAY) >= 3;
    }).length;

    const plannedDaysCount = DAYS.filter(function (d) { return !!state.weeklyPlan[d]; }).length;
    const groceryItems = buildCompiledGroceryList().items;
    const uncheckedShop = groceryItems.filter(function (item) {
      return state.checkedGroceryKeys.indexOf(item.key) === -1;
    }).length;
    const recipeCount = state.regularRecipes.length;

    setBadge('navBadgeStock', expiringCount);
    setBadge('navBadgeWeek', plannedDaysCount);
    setBadge('navBadgeShop', uncheckedShop);
    setBadge('navBadgeRecipes', recipeCount);
  }

  function setBadge(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    if (count > 0) {
      el.textContent = count > 99 ? '99+' : String(count);
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  /* ========================================================================
     Gemini AI Client (with Dynamic Model Discovery & Fallback)
     ======================================================================== */
  function updateAiKeyBadge() {
    const dot = document.getElementById('aiKeyDot');
    if (dot) {
      dot.className = 'status-dot ' + (state.geminiApiKey ? 'dot-emerald' : 'dot-amber');
    }
  }

  async function resolveActiveGeminiModel(key) {
    if (activeDiscoveredModel) return activeDiscoveredModel;
    try {
      const listRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(key));
      if (listRes.ok) {
        const listData = await listRes.json();
        if (Array.isArray(listData.models) && listData.models.length > 0) {
          const valid = listData.models.filter(function (m) {
            return Array.isArray(m.supportedGenerationMethods) &&
              m.supportedGenerationMethods.indexOf('generateContent') !== -1;
          });
          if (valid.length > 0) {
            const flashModel = valid.find(function (m) {
              const n = m.name.toLowerCase();
              return n.indexOf('flash') !== -1 && (n.indexOf('3.') !== -1 || n.indexOf('2.5') !== -1);
            }) || valid.find(function (m) { return m.name.toLowerCase().indexOf('flash') !== -1; });
            activeDiscoveredModel = (flashModel || valid[0]).name.replace(/^models\//, '');
            return activeDiscoveredModel;
          }
        }
      }
    } catch (e) {}
    return 'gemini-3.6-flash';
  }

  async function callGeminiAPI(promptText, expectJson) {
    if (!navigator.onLine) {
      throw new Error('You are currently offline. AI features need an internet connection.');
    }
    if (!state.geminiApiKey) {
      openModal('syncModal');
      throw new Error('Please paste your Gemini API key in Sync & AI first!');
    }

    const key = state.geminiApiKey.trim();
    const discovered = await resolveActiveGeminiModel(key);
    const candidatePool = [
      discovered,
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash'
    ];
    const modelsToTry = candidatePool.filter(function (item, pos) {
      return item && candidatePool.indexOf(item) === pos;
    });

    let lastErr = null;
    for (let i = 0; i < modelsToTry.length; i++) {
      const currentModel = modelsToTry[i];
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(currentModel) + ':generateContent?key=' + encodeURIComponent(key);
      const body = { contents: [{ parts: [{ text: promptText }] }] };
      if (expectJson) body.generationConfig = { responseMimeType: 'application/json' };

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          if (res.status === 404) {
            lastErr = new Error('Model ' + currentModel + ' not available');
            break;
          }
          if (res.status === 400 || res.status === 403) {
            let errMsg = 'API Key or request error (' + res.status + ')';
            try {
              const errBody = await res.json();
              if (errBody.error && errBody.error.message) errMsg = errBody.error.message;
            } catch (e) {}
            throw new Error(errMsg);
          }
          if (res.status === 503 || res.status === 429) {
            await new Promise(function (resolve) { setTimeout(resolve, 900); });
            continue;
          }
          if (!res.ok) throw new Error('API Error ' + res.status);

          const data = await res.json();
          const replyText = data.candidates && data.candidates[0] &&
            data.candidates[0].content && data.candidates[0].content.parts &&
            data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
          if (!replyText) throw new Error('Empty AI response');

          activeDiscoveredModel = currentModel;
          if (expectJson) {
            return JSON.parse(replyText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim());
          }
          return replyText.trim();
        } catch (e) {
          lastErr = e;
          if (e.message && /API key|permission|invalid/i.test(e.message)) throw e;
        }
      }
    }
    throw lastErr || new Error('Google servers could not process the request.');
  }

  /* ========================================================================
     Inventory Logic
     ======================================================================== */
  function setZone(zone) {
    selectedZone = zone;
    ['Auto', 'Fridge', 'Freezer', 'Cupboard', 'Out of Stock'].forEach(function (z) {
      const btn = document.getElementById(z === 'Out of Stock' ? 'zoneBtn-OutOfStock' : 'zoneBtn-' + z);
      if (btn) btn.classList.toggle('active', z === zone);
    });
  }

  function isIngredientInHouse(ingName) {
    const target = normalizeWord(ingName);
    if (!target) return { matched: false };
    const targetWords = target.split(' ').filter(function (w) { return w.length > 2; });

    for (let i = 0; i < state.pantryStaples.length; i++) {
      const st = state.pantryStaples[i];
      if (!st.active) continue;
      const stNorm = normalizeWord(st.name);
      if (stNorm && (stNorm.indexOf(target) !== -1 || target.indexOf(stNorm) !== -1)) {
        return { matched: true, source: 'Staple', zone: 'Cupboard' };
      }
    }

    for (let j = 0; j < state.inventoryChips.length; j++) {
      const chipObj = state.inventoryChips[j];
      if (chipObj.zone === 'Out of Stock' || chipObj.qty <= 0) continue;
      const chipNorm = normalizeWord(chipObj.name);
      if (!chipNorm) continue;
      if (chipNorm.indexOf(target) !== -1 || target.indexOf(chipNorm) !== -1) {
        return { matched: true, source: chipObj.name, zone: chipObj.zone };
      }
      for (let k = 0; k < targetWords.length; k++) {
        const w = targetWords[k];
        if (w !== 'fresh' && w !== 'frozen' && w !== 'pack' && w !== 'whole' && w !== 'tin' && w !== 'tins' && chipNorm.indexOf(w) !== -1) {
          return { matched: true, source: chipObj.name, zone: chipObj.zone };
        }
      }
    }
    return { matched: false };
  }

  function upsertChipObject(name, qty, zone, aisle) {
    const trimmed = String(name || 'Item').trim();
    const cleanName = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    const existing = state.inventoryChips.find(function (c) {
      return normalizeWord(c.name) === normalizeWord(cleanName);
    });
    if (existing) {
      if (existing.zone === 'Out of Stock' && zone !== 'Out of Stock') {
        existing.qty = qty;
        existing.addedAt = Date.now();
      } else {
        existing.qty += qty;
      }
      existing.zone = zone;
      existing.aisle = aisle || existing.aisle || inferAisleLocal(cleanName, zone);
      if (zone !== 'Out of Stock' && !existing.addedAt) existing.addedAt = Date.now();
    } else {
      state.inventoryChips.push({
        name: cleanName,
        qty: qty,
        zone: zone,
        aisle: aisle || inferAisleLocal(cleanName, zone),
        addedAt: Date.now()
      });
    }
  }

  async function addChipsFromInput() {
    const input = document.getElementById('chipInput');
    const btn = document.getElementById('addChipBtn');
    if (!input) return;
    const rawText = input.value.trim();
    if (!rawText) {
      showToast('Type or speak an item first!');
      return;
    }
    input.value = '';

    if (selectedZone === 'Auto' && state.geminiApiKey && navigator.onLine) {
      if (btn) { btn.textContent = '🤖 Sorting...'; btn.disabled = true; }
      try {
        const prompt =
          'You are a UK kitchen inventory sorter. The user dictated or typed: "' + rawText + '". ' +
          'Extract the quantity if stated (e.g. "3 tins of beans" -> qty: 3, "milk" -> qty: 1). Fix typos ("pastor" -> "Pasta", "mints" -> "Beef Mince"). ' +
          'Split multiple items and classify each into its proper storage zone ("Fridge", "Freezer", "Cupboard") and Aldi/Lidl aisle ("Produce & Bakery", "Meat & Fish", "Chilled & Dairy", "Pantry & Tins", "Frozen", "Household & Extras"). ' +
          'Return ONLY a JSON array: [{"name": "Clean Item Name", "qty": 1, "zone": "Cupboard", "aisle": "Pantry & Tins"}]';
        const sortedItems = await callGeminiAPI(prompt, true);
        if (Array.isArray(sortedItems) && sortedItems.length) {
          sortedItems.forEach(function (item) {
            const z = ['Fridge', 'Freezer', 'Cupboard', 'Out of Stock'].indexOf(item.zone) !== -1
              ? item.zone
              : detectZoneLocal(item.name);
            upsertChipObject(item.name || 'Item', Number(item.qty) || 1, z, item.aisle);
          });
          saveState();
          showToast('AI sorted ' + sortedItems.length + ' item(s) into inventory!');
          return;
        }
      } catch (e) {
        // Gracefully fall back to local parsing
      } finally {
        if (btn) { btn.textContent = '+ Add'; btn.disabled = false; }
      }
    }

    const items = rawText
      .split(/,|\band\b|\bplus\b|\bwith\b/i)
      .map(function (s) { return fixVoiceTyposLocal(s).trim(); })
      .filter(function (s) { return s.length > 1; });

    items.forEach(function (itemText) {
      let qty = 1;
      let name = itemText;
      const match = itemText.match(/^(\d+)\s+(.*)/);
      if (match) {
        qty = parseInt(match[1], 10) || 1;
        name = match[2];
      }
      const z = detectZoneLocal(name);
      upsertChipObject(name, qty, z, inferAisleLocal(name, z));
    });
    saveState();
    showToast('Added ' + items.length + ' item(s) to inventory!');
  }

  function removeChip(idx) {
    const chip = state.inventoryChips[idx];
    if (!chip) return;
    if (chip.zone !== 'Out of Stock') {
      chip.zone = 'Out of Stock';
      saveState();
      showToast('Moved "' + chip.name + '" to Out of Stock');
    } else {
      state.inventoryChips.splice(idx, 1);
      saveState();
      showToast('Deleted "' + chip.name + '"');
    }
  }

  function incrementQty(idx) {
    if (state.inventoryChips[idx]) {
      state.inventoryChips[idx].qty = (state.inventoryChips[idx].qty || 1) + 1;
      saveState();
    }
  }

  function decrementQty(idx) {
    const chip = state.inventoryChips[idx];
    if (!chip) return;
    chip.qty = (chip.qty || 1) - 1;
    if (chip.qty <= 0) {
      chip.qty = 1;
      chip.zone = 'Out of Stock';
      showToast('Finished "' + chip.name + '" — moved to Out of Stock');
    }
    saveState();
  }

  function moveChipToZone(idx, zoneName) {
    const chip = state.inventoryChips[idx];
    if (!chip) return;
    if (chip.zone === 'Out of Stock' && zoneName !== 'Out of Stock') {
      chip.addedAt = Date.now();
    }
    chip.zone = zoneName;
    saveState();
    showToast('Moved "' + chip.name + '" to ' + zoneName);
  }

  function openMoveZoneModal(idx) {
    const chip = state.inventoryChips[idx];
    if (!chip) return;
    moveZoneChipIdx = idx;
    const nameEl = document.getElementById('moveZoneItemName');
    if (nameEl) nameEl.textContent = chip.name;
    openModal('moveZoneModal');
  }

  function renderChips() {
    const now = Date.now();

    ['Fridge', 'Freezer', 'Cupboard', 'Out of Stock'].forEach(function (zone) {
      const domSuffix = zoneContainerId(zone);
      const container = document.getElementById('chips-' + domSuffix);
      const countEl = document.getElementById('count-' + domSuffix);
      if (!container) return;

      const zoneItems = [];
      state.inventoryChips.forEach(function (chip, idx) {
        if ((chip.zone || 'Fridge') === zone) zoneItems.push({ chip: chip, idx: idx });
      });

      if (countEl) countEl.textContent = zoneItems.length + (zoneItems.length === 1 ? ' item' : ' items');
      if (!zoneItems.length) {
        container.innerHTML = '<span class="empty-placeholder">' +
          (zone === 'Out of Stock' ? 'Nothing out of stock — nice!' : 'Add or move items here...') +
        '</span>';
        return;
      }

      container.innerHTML = zoneItems.map(function (entry) {
        const name = entry.chip.name;
        const isLeftover = name.toLowerCase().indexOf('leftover:') === 0;
        let extraClass = '';
        let freshnessBadge = '';

        if (zone === 'Fridge' && entry.chip.addedAt) {
          const daysOld = Math.floor((now - entry.chip.addedAt) / MS_PER_DAY);
          if (daysOld >= 5) {
            extraClass = ' fresh-red';
            freshnessBadge = '<span class="fresh-pill fresh-pill-red">' + daysOld + 'd</span>';
          } else if (daysOld >= 3) {
            extraClass = ' fresh-amber';
            freshnessBadge = '<span class="fresh-pill fresh-pill-amber">' + daysOld + 'd</span>';
          }
        }

        if (isLeftover) extraClass = ' chip-leftover';
        if (zone === 'Out of Stock') extraClass = ' chip-oos';

        const qtyHtml = (zone !== 'Out of Stock')
          ? '<div class="qty-stepper">' +
              '<button type="button" data-action="dec-qty" data-idx="' + entry.idx + '" aria-label="Decrease quantity">−</button>' +
              '<span class="qty-val">×' + (entry.chip.qty || 1) + '</span>' +
              '<button type="button" data-action="inc-qty" data-idx="' + entry.idx + '" aria-label="Increase quantity">+</button>' +
            '</div>'
          : '';

        const removeTitle = zone === 'Out of Stock' ? 'Delete permanently' : 'Move to Out of Stock';

        return '<div draggable="true" data-chip-idx="' + entry.idx + '" class="chip' + extraClass + '">' +
          '<div class="chip-main">' +
            freshnessBadge +
            '<span class="chip-name">' + escapeHtml(name) + '</span>' +
            qtyHtml +
          '</div>' +
          '<div class="chip-actions">' +
            '<button type="button" class="chip-icon-btn" data-action="open-move-zone" data-idx="' + entry.idx + '" title="Move zone" aria-label="Move zone">⇄</button>' +
            '<button type="button" class="chip-icon-btn danger" data-action="remove-chip" data-idx="' + entry.idx + '" title="' + removeTitle + '" aria-label="' + removeTitle + '">✕</button>' +
          '</div>' +
        '</div>';
      }).join('');
    });
  }

  function toggleVoiceInput() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('Voice dictation requires Chrome on Android or Desktop.', true);
      return;
    }
    const btn = document.getElementById('micBtn');
    if (!recognition) {
      recognition = new SpeechRec();
      recognition.lang = 'en-GB';
      recognition.continuous = false;
      recognition.onstart = function () { if (btn) btn.classList.add('pulse-mic'); };
      recognition.onend = function () { if (btn) btn.classList.remove('pulse-mic'); };
      recognition.onerror = function () { if (btn) btn.classList.remove('pulse-mic'); };
      recognition.onresult = function (e) {
        const input = document.getElementById('chipInput');
        if (input && e.results && e.results[0] && e.results[0][0]) {
          input.value = e.results[0][0].transcript;
          addChipsFromInput();
        }
      };
    }
    try { recognition.start(); } catch (err) { recognition.stop(); }
  }

  /* ========================================================================
     Unallocated Stock & AI Recipe Invention
     ======================================================================== */
  function getUnallocatedStockList() {
    const activeChips = state.inventoryChips.filter(function (c) {
      return c.zone !== 'Out of Stock' && c.qty > 0;
    });
    const tally = {};
    activeChips.forEach(function (c) {
      const k = normalizeWord(c.name);
      tally[k] = { name: c.name, zone: c.zone, addedAt: c.addedAt, available: c.qty };
    });

    DAYS.forEach(function (day) {
      const slot = state.weeklyPlan[day];
      if (slot && slot.type === 'recipe' && !slot.cooked) {
        const rec = state.regularRecipes.find(function (r) { return r.id === slot.recipeId; });
        if (rec && rec.ingredients) {
          rec.ingredients.forEach(function (ing) {
            const k = normalizeWord(ing.name);
            if (tally[k]) tally[k].available -= 1;
          });
        }
      }
    });

    const unallocated = [];
    const now = Date.now();
    Object.keys(tally).forEach(function (k) {
      const item = tally[k];
      if (item.available > 0) {
        let suffix = '';
        if (item.zone === 'Fridge' && item.addedAt) {
          const daysOld = Math.floor((now - item.addedAt) / MS_PER_DAY);
          if (daysOld >= 5) suffix = ' - EXPIRING (prioritize using this!)';
          else if (daysOld >= 3) suffix = ' - needs using soon';
        }
        unallocated.push(item.name + ' (Qty: ' + item.available + ', ' + item.zone + suffix + ')');
      }
    });
    return unallocated;
  }

  async function inventRecipesWithAI() {
    const box = document.getElementById('useItUpBox');
    const btn = document.getElementById('aiInventBtn');
    if (!box) return;

    const unallocatedStockList = getUnallocatedStockList();
    const staplesList = state.pantryStaples.filter(function (s) { return s.active; }).map(function (s) { return s.name; }).join(', ');

    if (!unallocatedStockList.length) {
      showToast('No unallocated stock left — add items or check your shopping list!');
      return;
    }

    box.classList.remove('hidden');
    box.innerHTML = '<div class="muted-sm text-emerald fw-bold pulse-text">🤖 Gemini Chef is inventing 3 recipes from your unallocated stock...</div>';
    if (btn) btn.disabled = true;

    try {
      const prompt =
        'You are a practical UK family chef. Given these UNALLOCATED in-stock items: [' + unallocatedStockList.join('; ') + '] and basics: [' + staplesList + '], invent 3 family dinner recipes (for 4 people) that prioritize using up the in-stock and expiring items. ' +
        HARDWARE_PROFILE_PROMPT + ' ' +
        'Return ONLY a valid JSON array of 3 objects with this exact structure: ' +
        '[{"name": "Dish Title", "emoji": "🌮", "prep": "Rush", "appliance": "Air Fryer", "usedStock": ["Item 1", "Item 2"], "steps": ["Step 1", "Step 2"], "transformers": [{"name": "Day 2 Leftover", "extraIngredients": [{"name": "Item", "amount": 1, "unit": "pack", "aisle": "Produce & Bakery"}]}], "ingredients": [{"name": "Ingredient", "amount": 500, "unit": "g", "aisle": "Meat & Fish", "isCoreProtein": true}]}]';

      const recipes = await callGeminiAPI(prompt, true);
      lastAiInventedRecipes = Array.isArray(recipes) ? recipes : [];

      box.innerHTML =
        '<div class="section-header" style="margin-bottom:0.65rem;">' +
          '<span class="fw-bold text-emerald" style="font-size:0.8rem;">🤖 3 Custom AI-Invented Recipes From Stock:</span>' +
          '<button type="button" data-action="hide-el" data-target="useItUpBox" class="btn btn-sm btn-surface">✕ Close</button>' +
        '</div>' +
        '<div class="ai-cards-grid">' +
          lastAiInventedRecipes.map(function (r, idx) {
            const used = Array.isArray(r.usedStock) ? r.usedStock.join(', ') : 'In-stock items';
            const transName = (r.transformers && r.transformers[0]) ? r.transformers[0].name : 'Direct Reheat';
            return '<div class="ai-card">' +
              '<div>' +
                '<div class="section-header" style="align-items:center;margin-bottom:0.35rem;">' +
                  '<span style="font-size:1.65rem;">' + escapeHtml(r.emoji || '🍲') + '</span>' +
                  '<div class="tags-row">' +
                    '<span class="tag tag-emerald">' + escapeHtml(r.prep || 'Rush') + '</span>' +
                    '<span class="tag tag-amber">' + escapeHtml(r.appliance || 'Air Fryer') + '</span>' +
                  '</div>' +
                '</div>' +
                '<div class="recipe-title">' + escapeHtml(r.name) + '</div>' +
                '<div class="muted-sm text-emerald mt-1">✓ Uses: ' + escapeHtml(used) + '</div>' +
                '<div class="muted-sm text-indigo mt-1">♻️ Eat Twice: ' + escapeHtml(transName) + '</div>' +
              '</div>' +
              '<div style="display:flex;flex-direction:column;gap:0.4rem;padding-top:0.55rem;border-top:1px solid var(--border-subtle);">' +
                '<button type="button" data-action="preview-invented" data-idx="' + idx + '" class="btn btn-sm btn-sky-soft btn-full">👁️ Preview Full Instructions</button>' +
                '<div class="grid-2">' +
                  '<button type="button" data-action="save-invented" data-idx="' + idx + '" data-plan="0" class="btn btn-sm btn-surface">+ Regulars</button>' +
                  '<button type="button" data-action="save-invented" data-idx="' + idx + '" data-plan="1" class="btn btn-sm btn-emerald">+ Plan Day</button>' +
                '</div>' +
              '</div>' +
            '</div>';
          }).join('') +
        '</div>';
    } catch (err) {
      box.innerHTML = '<div class="muted-sm text-rose fw-bold">⚠️ ' + escapeHtml(err.message) + '</div>';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function previewInventedRecipe(idx) {
    const raw = lastAiInventedRecipes[idx];
    if (!raw) return;
    currentCookingRecipe = {
      rec: {
        id: 'preview-' + idx,
        name: raw.name || 'AI Custom Dish',
        emoji: raw.emoji || '🍲',
        prep: raw.prep || 'Standard',
        appliance: raw.appliance || 'Air Fryer',
        steps: raw.steps || [],
        ingredients: raw.ingredients || []
      },
      scale: 1,
      customSteps: null,
      isPreviewIdx: idx,
      completedSteps: new Set()
    };
    const banner = document.getElementById('previewActionBanner');
    if (banner) {
      banner.classList.remove('hidden');
      document.getElementById('previewSaveRegBtn').onclick = function () {
        saveInventedRecipe(idx, false);
        closeCookingMode();
      };
      document.getElementById('previewSlotWeekBtn').onclick = function () {
        closeCookingMode();
        saveInventedRecipe(idx, true);
      };
    }
    renderCookingModalContent();
    openModal('cookingModal');
  }

  function saveInventedRecipe(idx, openDaySelectorAfter) {
    const raw = lastAiInventedRecipes[idx];
    if (!raw) return;
    const newId = 'ai-' + Date.now() + '-' + idx;
    const newRec = cleanRecipes([{
      id: newId,
      name: raw.name || 'AI Custom Dish',
      emoji: raw.emoji || '🍲',
      prep: raw.prep || 'Standard',
      appliance: raw.appliance || 'Air Fryer',
      steps: raw.steps || ['Cook ingredients thoroughly.'],
      transformers: raw.transformers || [],
      ingredients: raw.ingredients || []
    }])[0];
    state.regularRecipes.unshift(newRec);
    saveState();
    if (openDaySelectorAfter) openSelectDayForRecipe(newId);
    else showToast('Saved "' + newRec.name + '" to Regulars!');
  }

  function suggestFromChips() {
    const box = document.getElementById('useItUpBox');
    if (!box) return;
    box.classList.remove('hidden');

    if (!state.regularRecipes.length) {
      box.innerHTML = '<div class="muted-sm">No saved recipes in your Regulars Bank yet — add a dish or use "Invent New Recipes (AI)"!</div>';
      return;
    }

    const scored = state.regularRecipes.map(function (r) {
      const matchedIngs = (r.ingredients || []).filter(function (ing) { return isIngredientInHouse(ing.name).matched; });
      return { recipe: r, hits: matchedIngs.length, matchedNames: matchedIngs.map(function (i) { return i.name; }) };
    }).sort(function (a, b) { return b.hits - a.hits; }).slice(0, 3);

    box.innerHTML =
      '<div class="section-header" style="margin-bottom:0.65rem;">' +
        '<span class="fw-bold text-amber" style="font-size:0.8rem;">✨ Best Matches From Your Saved Regulars:</span>' +
        '<button type="button" data-action="hide-el" data-target="useItUpBox" class="btn btn-sm btn-surface">✕ Close</button>' +
      '</div>' +
      '<div class="ai-cards-grid">' +
        scored.map(function (s) {
          return '<div class="ai-card" style="border-color:var(--border-subtle);">' +
            '<div>' +
              '<div class="recipe-title">' + escapeHtml(s.recipe.emoji || '🍲') + ' ' + escapeHtml(s.recipe.name) + '</div>' +
              '<div class="muted-sm text-emerald mt-1">Uses ' + s.hits + ' in-stock item(s): ' + escapeHtml(s.matchedNames.join(', ') || 'Spices & Basics') + '</div>' +
            '</div>' +
            '<div class="flex-row">' +
              '<button type="button" data-action="open-cook" data-recipe-id="' + escapeHtml(s.recipe.id) + '" data-scale="1" class="btn btn-sm btn-surface">👁️ View</button>' +
              '<button type="button" data-action="plan-recipe" data-recipe-id="' + escapeHtml(s.recipe.id) + '" class="btn btn-sm btn-emerald" style="flex:1;">+ Plan</button>' +
            '</div>' +
          '</div>';
        }).join('') +
      '</div>';
  }

  /* ========================================================================
     7-Day Meal Board
     ======================================================================== */
  function openSelectDayForRecipe(recipeId) {
    const rec = state.regularRecipes.find(function (r) { return r.id === recipeId; });
    if (!rec) return;
    pendingRecipeToPlan = recipeId;
    const nameEl = document.getElementById('selectDayRecipeName');
    if (nameEl) nameEl.textContent = (rec.emoji ? rec.emoji + ' ' : '') + rec.name;

    const grid = document.getElementById('selectDayButtonsGrid');
    if (grid) {
      grid.innerHTML = DAYS.map(function (day) {
        const currentSlot = state.weeklyPlan[day];
        let currentLabel = 'Empty slot';
        let labelClass = 'text-emerald';
        if (currentSlot) {
          labelClass = '';
          if (currentSlot.type === 'recipe') {
            const existingRec = state.regularRecipes.find(function (x) { return x.id === currentSlot.recipeId; });
            currentLabel = 'Currently: ' + (existingRec ? existingRec.name : 'Meal');
          } else {
            currentLabel = 'Currently: ' + (currentSlot.title || 'Planned');
          }
        }
        return '<button type="button" data-action="confirm-day-recipe" data-day="' + day + '" class="recipe-item" style="width:100%;align-items:center;justify-content:space-between;text-align:left;cursor:pointer;">' +
          '<div>' +
            '<div class="fw-bold" style="font-size:0.84rem;">' + day + '</div>' +
            '<div class="muted-sm ' + labelClass + '">' + escapeHtml(currentLabel) + '</div>' +
          '</div>' +
          '<span class="btn btn-sm btn-emerald">Slot Here</span>' +
        '</button>';
      }).join('');
    }
    openModal('selectDayForRecipeModal');
  }

  function confirmDayForRecipe(day) {
    if (!pendingRecipeToPlan) return;
    const rec = state.regularRecipes.find(function (r) { return r.id === pendingRecipeToPlan; });
    state.weeklyPlan[day] = { type: 'recipe', recipeId: pendingRecipeToPlan, batchScale: 1, cooked: false };
    pendingRecipeToPlan = null;
    closeModal('selectDayForRecipeModal');
    saveState();
    showToast('Planned ' + (rec ? rec.name : 'meal') + ' for ' + day + '!');
  }

  function getDefrostTomorrowWarning(dayIndex) {
    const nextDay = DAYS[dayIndex + 1];
    if (!nextDay) return null;
    const nextSlot = state.weeklyPlan[nextDay];
    if (!nextSlot || nextSlot.type !== 'recipe') return null;
    const rec = state.regularRecipes.find(function (r) { return r.id === nextSlot.recipeId; });
    if (!rec) return null;
    const frozenItems = (rec.ingredients || []).filter(function (i) {
      const check = isIngredientInHouse(i.name);
      return i.frozenCheck || (check.matched && check.zone === 'Freezer');
    });
    if (!frozenItems.length) return null;
    return '❄️ Defrost tonight for ' + nextDay + ': ' + frozenItems.map(function (f) { return f.name; }).join(', ');
  }

  function renderWeekBoard() {
    const grid = document.getElementById('weekGrid');
    if (!grid) return;
    const todayName = getTodayName();

    grid.innerHTML = DAYS.map(function (day, idx) {
      const slot = state.weeklyPlan[day];
      const defrostNote = getDefrostTomorrowWarning(idx);
      const isSwapSelected = swapSourceDay === day;
      const isToday = day === todayName;
      let bodyHtml = '';

      if (!slot) {
        bodyHtml =
          '<div class="day-empty">' +
            '<span class="muted-sm">No dinner planned</span>' +
            '<button type="button" data-action="open-pick-meal" data-day="' + day + '" class="btn btn-emerald">+ Choose Meal</button>' +
          '</div>';
      } else if (slot.type === 'utility') {
        bodyHtml =
          '<div class="meal-card utility">' +
            '<div>' +
              '<span class="tag tag-sky">Zero-Shop Night</span>' +
              '<h4 class="meal-title mt-2">' + escapeHtml(slot.title) + '</h4>' +
              '<p class="muted-sm mt-1">No extra supermarket items needed.</p>' +
            '</div>' +
            '<div class="flex-row mt-2">' +
              '<button type="button" data-action="open-pick-meal" data-day="' + day + '" class="btn btn-sm btn-surface" style="flex:1;">Change</button>' +
              '<button type="button" data-action="clear-day" data-day="' + day + '" class="btn btn-sm btn-rose-soft" aria-label="Clear day">✕</button>' +
            '</div>' +
          '</div>';
      } else if (slot.type === 'transformer') {
        const extraText = (slot.extraIngredients && slot.extraIngredients.length)
          ? '<p class="muted-sm text-amber mt-1">+ Only adds: ' + escapeHtml(slot.extraIngredients.map(function (e) { return e.name; }).join(', ')) + '</p>'
          : '<p class="muted-sm text-emerald mt-1">£0 extra grocery items needed!</p>';
        bodyHtml =
          '<div class="meal-card transformer">' +
            '<div>' +
              '<span class="tag tag-batch">♻️ Linked to ' + escapeHtml(slot.sourceDay) + '</span>' +
              '<h4 class="meal-title mt-2">' + escapeHtml(slot.title) + '</h4>' +
              '<p class="muted-sm mt-1">Base protein doubled &amp; cooked on ' + escapeHtml(slot.sourceDay) + '.</p>' +
              extraText +
            '</div>' +
            '<div class="flex-row mt-2">' +
              '<button type="button" data-action="open-pick-meal" data-day="' + day + '" class="btn btn-sm btn-surface" style="flex:1;">Change</button>' +
              '<button type="button" data-action="clear-day" data-day="' + day + '" class="btn btn-sm btn-rose-soft" aria-label="Clear day">✕</button>' +
            '</div>' +
          '</div>';
      } else {
        const rec = state.regularRecipes.find(function (r) { return r.id === slot.recipeId; }) || { id: slot.recipeId, name: 'Unknown Dish', ingredients: [], emoji: '🍲' };
        const inHouseCount = (rec.ingredients || []).filter(function (i) { return isIngredientInHouse(i.name).matched; }).length;
        bodyHtml =
          '<div class="meal-card' + (slot.cooked ? ' cooked' : '') + '">' +
            '<div class="meal-banner">' +
              '<div class="meal-emoji">' + escapeHtml(rec.emoji || '🍲') + '</div>' +
              '<div style="min-width:0;flex:1;">' +
                '<h4 class="meal-title">' + escapeHtml(rec.name) + '</h4>' +
                '<p class="meal-stock-meta">' + inHouseCount + ' of ' + (rec.ingredients || []).length + ' items in stock</p>' +
              '</div>' +
            '</div>' +
            '<div class="meal-body">' +
              '<div class="tags-row">' +
                '<span class="tag tag-emerald">' + escapeHtml(rec.prep || 'Prep') + '</span>' +
                '<span class="tag tag-amber">' + escapeHtml(rec.appliance || 'Appliance') + '</span>' +
                (slot.batchScale > 1 ? '<span class="tag tag-batch">2x Batch</span>' : '') +
              '</div>' +
              '<div class="meal-controls">' +
                '<div class="grid-2">' +
                  '<button type="button" data-action="open-cook" data-recipe-id="' + escapeHtml(rec.id) + '" data-scale="' + (slot.batchScale || 1) + '" class="btn btn-sm btn-emerald-soft">👨‍🍳 Cook View</button>' +
                  '<button type="button" data-action="open-batch" data-day="' + day + '" data-recipe-id="' + escapeHtml(rec.id) + '" class="btn btn-sm btn-indigo-soft">♻️ Eat Twice</button>' +
                '</div>' +
                '<div class="flex-row">' +
                  '<button type="button" data-action="mark-cooked" data-day="' + day + '" class="btn btn-sm btn-surface" style="flex:1;">' + (slot.cooked ? '✓ Cooked' : 'Mark Cooked') + '</button>' +
                  '<button type="button" data-action="open-pick-meal" data-day="' + day + '" class="btn btn-sm btn-surface">Change</button>' +
                  '<button type="button" data-action="clear-day" data-day="' + day + '" class="btn btn-sm btn-rose-soft" aria-label="Clear day">✕</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>';
      }

      return '<div class="day-card' + (isToday ? ' today' : '') + (isSwapSelected ? ' swap-selected' : '') + '">' +
        '<div>' +
          '<div class="day-card-top">' +
            '<span class="day-name">' + day + (isToday ? '<span class="today-badge">Today</span>' : '') + '</span>' +
            '<button type="button" data-action="swap-day" data-day="' + day + '" class="btn btn-sm ' + (isSwapSelected ? 'btn-amber' : 'btn-surface') + '">' +
              (isSwapSelected ? 'Tap target...' : '⇄ Swap') +
            '</button>' +
          '</div>' +
          bodyHtml +
        '</div>' +
        (defrostNote ? '<div class="defrost-note">' + escapeHtml(defrostNote) + '</div>' : '') +
      '</div>';
    }).join('');
  }

  function handleDaySwap(day) {
    if (!swapSourceDay) {
      swapSourceDay = day;
      renderWeekBoard();
      showToast('Now tap another day card to swap with ' + day);
    } else if (swapSourceDay === day) {
      swapSourceDay = null;
      renderWeekBoard();
    } else {
      const from = swapSourceDay;
      const temp = state.weeklyPlan[from];
      state.weeklyPlan[from] = state.weeklyPlan[day];
      state.weeklyPlan[day] = temp;
      DAYS.forEach(function (d) {
        const sl = state.weeklyPlan[d];
        if (sl && sl.type === 'transformer') {
          if (sl.sourceDay === from) sl.sourceDay = day;
          else if (sl.sourceDay === day) sl.sourceDay = from;
        }
      });
      swapSourceDay = null;
      saveState();
      checkPerishableSwapImpact(from, day);
    }
  }

  function checkPerishableSwapImpact(dayA, dayB) {
    const idxA = DAYS.indexOf(dayA);
    const idxB = DAYS.indexOf(dayB);
    const laterDay = idxA > idxB ? dayA : dayB;
    const laterIdx = Math.max(idxA, idxB);
    const slot = state.weeklyPlan[laterDay];
    const box = document.getElementById('swapAuditBox');

    if (laterIdx >= 4 && slot && slot.type === 'recipe') {
      const rec = state.regularRecipes.find(function (r) { return r.id === slot.recipeId; });
      if (rec) {
        const freshMeats = (rec.ingredients || []).filter(function (i) {
          const check = isIngredientInHouse(i.name);
          return i.aisle === 'Meat & Fish' && (!check.matched || check.zone !== 'Freezer');
        });
        if (freshMeats.length && box) {
          box.classList.remove('hidden');
          box.innerHTML =
            '<div class="section-header" style="align-items:flex-start;">' +
              '<span>⚠️ <b>Swap Alert:</b> Moving <b>' + escapeHtml(rec.name) + '</b> to <b>' + laterDay + '</b> pushes fresh <b>' + escapeHtml(freshMeats.map(function (m) { return m.name; }).join(', ')) + '</b> late into the week. Pop it in the Freezer now and defrost the night before!</span>' +
              '<button type="button" data-action="hide-el" data-target="swapAuditBox" class="btn btn-sm btn-surface">✕</button>' +
            '</div>';
          return;
        }
      }
    }
    showToast('Swapped ' + dayA + ' with ' + dayB + '!');
  }

  async function runSwapFreshnessCheck() {
    const box = document.getElementById('swapAuditBox');
    if (!box) return;
    box.classList.remove('hidden');

    const summary = DAYS.map(function (d) {
      const sl = state.weeklyPlan[d];
      if (!sl) return d + ': Empty';
      if (sl.type === 'utility') return d + ': ' + sl.title;
      if (sl.type === 'transformer') return d + ': ' + sl.title + ' (Leftover from ' + sl.sourceDay + ')';
      const r = state.regularRecipes.find(function (x) { return x.id === sl.recipeId; });
      return d + ': ' + (r ? r.name : 'Meal');
    }).join('; ');

    if (!state.geminiApiKey || !navigator.onLine) {
      box.innerHTML =
        '<div class="section-header" style="align-items:center;">' +
          '<span>🔍 <b>Local Check:</b> Ensure fresh meats for Fri–Sun are frozen and scheduled to defrost the night before.</span>' +
          '<button type="button" data-action="hide-el" data-target="swapAuditBox" class="btn btn-sm btn-surface">✕</button>' +
        '</div>';
      return;
    }

    box.innerHTML = '<span class="pulse-text">🔍 AI is checking perishability, defrost timing, and leftover order...</span>';
    try {
      const stockSummary = state.inventoryChips
        .filter(function (c) { return c.zone !== 'Out of Stock'; })
        .map(function (c) { return c.name + ' (' + c.zone + ')'; })
        .join(', ');
      const res = await callGeminiAPI(
        'Review this 7-day UK family dinner schedule: [' + summary + '] and current stock: [' + stockSummary + ']. In 2 concise bullet points, flag any fresh meat perishability risks, broken leftover links, or a smart day swap to save midweek time.',
        false
      );
      box.innerHTML =
        '<div class="section-header" style="align-items:flex-start;">' +
          '<div class="pre-line">' + escapeHtml(res) + '</div>' +
          '<button type="button" data-action="hide-el" data-target="swapAuditBox" class="btn btn-sm btn-surface">✕</button>' +
        '</div>';
    } catch (e) {
      box.innerHTML = '<span>⚠️ ' + escapeHtml(e.message) + '</span>';
    }
  }

  function clearDay(day) {
    state.weeklyPlan[day] = null;
    saveState();
  }

  function clearWeek() {
    const hasPlanned = DAYS.some(function (d) { return !!state.weeklyPlan[d]; });
    if (hasPlanned && !window.confirm('Clear all 7 days of your weekly meal plan?')) return;
    DAYS.forEach(function (d) { state.weeklyPlan[d] = null; });
    saveState();
    showToast('Cleared weekly schedule');
  }

  function markDayCooked(day) {
    const slot = state.weeklyPlan[day];
    if (!slot || slot.type !== 'recipe') return;
    const rec = state.regularRecipes.find(function (r) { return r.id === slot.recipeId; });
    if (!rec) return;

    slot.cooked = !slot.cooked;
    if (slot.cooked) {
      (rec.ingredients || []).forEach(function (ing) {
        const idx = state.inventoryChips.findIndex(function (c) {
          return c.zone !== 'Out of Stock' && c.qty > 0 && (
            normalizeWord(c.name).indexOf(normalizeWord(ing.name)) !== -1 ||
            normalizeWord(ing.name).indexOf(normalizeWord(c.name)) !== -1
          );
        });
        if (idx > -1) {
          state.inventoryChips[idx].qty -= 1;
          if (state.inventoryChips[idx].qty <= 0) {
            state.inventoryChips[idx].qty = 1;
            state.inventoryChips[idx].zone = 'Out of Stock';
          }
        }
      });
      if (slot.batchScale > 1) {
        const leftoverTag = 'Leftover: ' + rec.name;
        if (!state.inventoryChips.some(function (c) { return c.name === leftoverTag; })) {
          state.inventoryChips.unshift({ name: leftoverTag, qty: 1, zone: 'Fridge', aisle: 'Chilled & Dairy', addedAt: Date.now() });
        }
      }
      showToast('Marked cooked & subtracted ingredients!');
    }
    saveState();
  }

  function openPickMealModal(day) {
    activeDayModalTarget = day;
    pickMealSearchQuery = '';
    const searchEl = document.getElementById('pickMealSearch');
    if (searchEl) searchEl.value = '';
    const titleEl = document.getElementById('pickMealTitle');
    if (titleEl) titleEl.textContent = 'Choose Meal for ' + day;
    renderPickMealList();
    openModal('pickMealModal');
  }

  function renderPickMealList() {
    const list = document.getElementById('modalRecipePickerList');
    if (!list) return;
    const q = pickMealSearchQuery.trim().toLowerCase();
    const matches = state.regularRecipes.filter(function (r) {
      if (!q) return true;
      return (r.name || '').toLowerCase().indexOf(q) !== -1 ||
        (r.appliance || '').toLowerCase().indexOf(q) !== -1;
    });

    if (!matches.length) {
      list.innerHTML = '<div class="muted-sm" style="text-align:center;padding:1rem;">No matching recipes found. Add a dish in The Regulars Bank!</div>';
      return;
    }

    list.innerHTML = matches.map(function (r) {
      return '<button type="button" data-action="assign-recipe" data-recipe-id="' + escapeHtml(r.id) + '" class="recipe-item" style="width:100%;align-items:center;justify-content:space-between;text-align:left;cursor:pointer;">' +
        '<div class="flex-row" style="gap:0.65rem;min-width:0;">' +
          '<span style="font-size:1.35rem;">' + escapeHtml(r.emoji || '🍲') + '</span>' +
          '<div style="min-width:0;">' +
            '<div class="recipe-title">' + escapeHtml(r.name) + '</div>' +
            '<div class="muted-sm">' + escapeHtml(r.prep || 'Standard') + ' • ' + escapeHtml(r.appliance || 'Hob') + '</div>' +
          '</div>' +
        '</div>' +
        '<span class="btn btn-sm btn-emerald">Select</span>' +
      '</button>';
    }).join('');
  }

  function assignRecipeToDay(recipeId) {
    if (!activeDayModalTarget) return;
    state.weeklyPlan[activeDayModalTarget] = { type: 'recipe', recipeId: recipeId, batchScale: 1, cooked: false };
    closeModal('pickMealModal');
    saveState();
  }

  function assignUtilitySlot(title) {
    if (!activeDayModalTarget) return;
    state.weeklyPlan[activeDayModalTarget] = { type: 'utility', title: title };
    closeModal('pickMealModal');
    saveState();
  }

  /* ========================================================================
     Cook Once, Eat Twice (Batch & Transformers)
     ======================================================================== */
  function openBatchModal(sourceDay, recipeId) {
    const rec = state.regularRecipes.find(function (r) { return r.id === recipeId; });
    if (!rec) return;
    batchContext = { sourceDay: sourceDay, recipeId: recipeId };
    const srcEl = document.getElementById('batchSourceDayName');
    if (srcEl) srcEl.textContent = sourceDay;

    const sel = document.getElementById('batchTargetDaySelect');
    if (sel) {
      const srcIdx = DAYS.indexOf(sourceDay);
      const defaultNext = DAYS[(srcIdx + 1) % DAYS.length];
      sel.innerHTML = DAYS.filter(function (d) { return d !== sourceDay; }).map(function (d) {
        return '<option value="' + d + '"' + (d === defaultNext ? ' selected' : '') + '>' + d + '</option>';
      }).join('');
    }
    renderBatchOptionsList(rec, sourceDay);
    openModal('batchModal');
  }

  function renderBatchOptionsList(rec, sourceDay) {
    const container = document.getElementById('batchOptionsContainer');
    if (!container) return;
    const transHtml = (rec.transformers || []).map(function (t, idx) {
      const extras = (t.extraIngredients && t.extraIngredients.length)
        ? t.extraIngredients.map(function (e) { return e.name; }).join(', ')
        : 'None';
      return '<button type="button" data-action="apply-batch" data-mode="transformer" data-idx="' + idx + '" class="modal-subbox emerald" style="width:100%;text-align:left;cursor:pointer;">' +
        '<div class="fw-bold text-emerald" style="font-size:0.74rem;">🔄 Transformer Meal</div>' +
        '<div class="recipe-title">' + escapeHtml(t.name) + '</div>' +
        '<div class="muted-sm">Doubles ' + escapeHtml(sourceDay) + ' meat; only adds: ' + escapeHtml(extras) + '</div>' +
      '</button>';
    }).join('');

    container.innerHTML =
      '<button type="button" data-action="apply-batch" data-mode="reheat" data-idx="0" class="modal-subbox" style="width:100%;text-align:left;cursor:pointer;">' +
        '<div class="fw-bold text-sky" style="font-size:0.74rem;">🍲 Direct Reheat (Zero Extra Prep)</div>' +
        '<div class="recipe-title">Reheat: ' + escapeHtml(rec.name) + '</div>' +
        '<div class="muted-sm">Doubles ' + escapeHtml(sourceDay) + ' batch quantities. £0 extra ingredients on Day 2.</div>' +
      '</button>' + transHtml;
  }

  async function generateAiTransformersForBatch() {
    if (!batchContext) return;
    const rec = state.regularRecipes.find(function (r) { return r.id === batchContext.recipeId; });
    if (!rec) return;
    const btn = document.getElementById('aiBatchGenBtn');
    if (btn) { btn.textContent = '🤖 Generating leftover ideas...'; btn.disabled = true; }

    try {
      const prompt = 'For the family dinner "' + rec.name + '" (ingredients: ' + (rec.ingredients || []).map(function (i) { return i.name; }).join(', ') + '), invent 2 fast, tasty Day-2 leftover transformer meals using the CRISPi, Blender, or Hob. Return ONLY a JSON array of 2 objects: [{"name": "Transformed Meal Name", "extraIngredients": [{"name": "Extra Item", "amount": 1, "unit": "pack", "aisle": "Produce & Bakery"}]}]';
      const newTrans = await callGeminiAPI(prompt, true);
      if (Array.isArray(newTrans)) {
        rec.transformers = (rec.transformers || []).concat(newTrans);
        saveState();
        renderBatchOptionsList(rec, batchContext.sourceDay);
        showToast('Added 2 AI leftover transformer options!');
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      if (btn) { btn.textContent = '✨ Ask AI to Invent 2 New Leftover Transformers'; btn.disabled = false; }
    }
  }

  function applyBatchLink(mode, transIdx) {
    if (!batchContext) return;
    const targetDay = document.getElementById('batchTargetDaySelect') ? document.getElementById('batchTargetDaySelect').value : 'Tuesday';
    const rec = state.regularRecipes.find(function (r) { return r.id === batchContext.recipeId; });
    if (!rec) return;

    if (state.weeklyPlan[batchContext.sourceDay]) state.weeklyPlan[batchContext.sourceDay].batchScale = 2;
    if (mode === 'reheat') {
      state.weeklyPlan[targetDay] = { type: 'transformer', sourceDay: batchContext.sourceDay, recipeId: rec.id, title: 'Reheat: ' + rec.name, extraIngredients: [] };
    } else {
      const t = (rec.transformers || [])[transIdx];
      if (!t) return;
      state.weeklyPlan[targetDay] = { type: 'transformer', sourceDay: batchContext.sourceDay, recipeId: rec.id, title: t.name, extraIngredients: t.extraIngredients || [] };
    }
    closeModal('batchModal');
    saveState();
    showToast('Doubled ' + batchContext.sourceDay + ' & linked ' + targetDay + '!');
  }

  /* ========================================================================
     Shopping List (with Persistent Trolley Checkboxes + Finish Shop Restock)
     ======================================================================== */
  function buildCompiledGroceryList() {
    const compiled = {};
    const warnings = [];

    DAYS.forEach(function (day) {
      const slot = state.weeklyPlan[day];
      if (!slot) return;
      if (slot.type === 'recipe') {
        const rec = state.regularRecipes.find(function (r) { return r.id === slot.recipeId; });
        if (!rec) return;
        const scale = slot.batchScale || 1;
        (rec.ingredients || []).forEach(function (ing) {
          if (ing.partialWarning && scale === 1) warnings.push(day + ' (' + rec.name + '): ' + ing.partialWarning);
          if (isIngredientInHouse(ing.name).matched) return;
          const key = normalizeWord(ing.name);
          if (!key) return;
          if (!compiled[key]) compiled[key] = { key: key, name: ing.name, amount: 0, unit: ing.unit || '', aisle: ing.aisle || 'Pantry & Tins', days: [] };
          compiled[key].amount += (Number(ing.amount) || 1) * scale;
          const shortDay = day.slice(0, 3);
          if (compiled[key].days.indexOf(shortDay) === -1) compiled[key].days.push(shortDay);
        });
      } else if (slot.type === 'transformer' && slot.extraIngredients) {
        slot.extraIngredients.forEach(function (ing) {
          if (isIngredientInHouse(ing.name).matched) return;
          const key = normalizeWord(ing.name);
          if (!key) return;
          if (!compiled[key]) compiled[key] = { key: key, name: ing.name, amount: 0, unit: ing.unit || '', aisle: ing.aisle || 'Produce & Bakery', days: [] };
          compiled[key].amount += Number(ing.amount) || 1;
          const shortDay = day.slice(0, 3);
          if (compiled[key].days.indexOf(shortDay) === -1) compiled[key].days.push(shortDay);
        });
      }
    });

    state.inventoryChips.forEach(function (chip) {
      if (chip.zone !== 'Out of Stock') return;
      const key = normalizeWord(chip.name);
      if (!key) return;
      if (!compiled[key]) {
        compiled[key] = {
          key: key,
          name: chip.name,
          amount: chip.qty > 1 ? chip.qty : 0,
          unit: '',
          aisle: chip.aisle || inferAisleLocal(chip.name, 'Fridge'),
          days: ['Out of Stock'],
          isRestockChip: true
        };
      } else {
        compiled[key].isRestockChip = true;
        if (compiled[key].days.indexOf('Restock') === -1) compiled[key].days.push('Restock');
      }
    });

    state.extraItems.forEach(function (extra) {
      const key = 'extra_' + normalizeWord(extra);
      const inferred = inferAisleLocal(extra, 'Cupboard');
      compiled[key] = {
        key: key,
        name: extra,
        amount: 0,
        unit: '',
        aisle: inferred === 'Pantry & Tins' ? 'Household & Extras' : inferred,
        days: ['Extra'],
        isExtra: true
      };
    });

    return { items: Object.values(compiled), warnings: warnings };
  }

  function toggleGroceryCheck(itemKey) {
    if (!Array.isArray(state.checkedGroceryKeys)) state.checkedGroceryKeys = [];
    const idx = state.checkedGroceryKeys.indexOf(itemKey);
    if (idx > -1) state.checkedGroceryKeys.splice(idx, 1);
    else state.checkedGroceryKeys.push(itemKey);
    saveState();
  }

  function clearCheckedGrocery() {
    state.checkedGroceryKeys = [];
    saveState();
    showToast('Unchecked all shopping items');
  }

  function finishShopAndRestock() {
    const compiled = buildCompiledGroceryList().items;
    const checkedItems = compiled.filter(function (i) {
      return state.checkedGroceryKeys.indexOf(i.key) !== -1;
    });

    if (!checkedItems.length) {
      showToast('Tick items in your trolley first!');
      return;
    }

    let restockedCount = 0;
    checkedItems.forEach(function (item) {
      if (item.isExtra) {
        const extraIdx = state.extraItems.indexOf(item.name);
        if (extraIdx > -1) state.extraItems.splice(extraIdx, 1);
      } else {
        const targetZone = inferZoneFromAisle(item.aisle, item.name);
        const existingOos = state.inventoryChips.find(function (c) {
          return normalizeWord(c.name) === normalizeWord(item.name);
        });
        if (existingOos) {
          existingOos.zone = targetZone;
          existingOos.addedAt = Date.now();
          if (existingOos.qty <= 0) existingOos.qty = 1;
        } else {
          upsertChipObject(item.name, 1, targetZone, item.aisle);
        }
        restockedCount++;
      }
    });

    state.checkedGroceryKeys = [];
    saveState();
    showToast('Shop finished! Restocked ' + restockedCount + ' item(s) with fresh dates.');
  }

  async function runAiPackAudit() {
    const box = document.getElementById('aiPackAuditBox');
    const btn = document.getElementById('aiPackAuditBtn');
    if (!box) return;

    const list = buildCompiledGroceryList().items;
    if (!list.length) {
      showToast('Shopping list is empty!');
      return;
    }

    box.classList.remove('hidden');
    box.innerHTML = '<div class="pulse-text">✨ AI is auditing your grocery quantities against standard Aldi/Lidl UK pack sizes...</div>';
    if (btn) btn.disabled = true;

    try {
      const ingSummary = list.map(function (i) {
        return i.name + (i.amount ? (' ' + formatAmount(i.amount) + i.unit) : '') + ' (' + i.days.join('/') + ')';
      }).join(', ');
      const prompt = 'Inspect this UK family Aldi/Lidl grocery list: [' + ingSummary + ']. Identify items where standard UK supermarket pack sizes will leave leftover half-packs, and suggest a quick way to use the remainder in the CRISPi or Blender so nothing goes in the bin. Keep it to 2-3 short bullet points.';
      const auditText = await callGeminiAPI(prompt, false);
      box.innerHTML =
        '<div class="section-header" style="align-items:flex-start;">' +
          '<div>' +
            '<div class="fw-bold" style="margin-bottom:0.3rem;">✨ AI Supermarket Pack-Size &amp; Waste Audit:</div>' +
            '<div class="pre-line">' + escapeHtml(auditText) + '</div>' +
          '</div>' +
          '<button type="button" data-action="hide-el" data-target="aiPackAuditBox" class="btn btn-sm btn-surface">✕</button>' +
        '</div>';
    } catch (err) {
      box.innerHTML = '<div>⚠️ ' + escapeHtml(err.message) + '</div>';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function moveAisle(idx, dir) {
    const target = idx + dir;
    if (target < 0 || target >= state.aisleOrder.length) return;
    const temp = state.aisleOrder[idx];
    state.aisleOrder[idx] = state.aisleOrder[target];
    state.aisleOrder[target] = temp;
    saveState();
  }

  function addCustomExtra() {
    const inp = document.getElementById('customExtraInput');
    if (!inp || !inp.value.trim()) return;
    state.extraItems.push(inp.value.trim());
    inp.value = '';
    saveState();
    showToast('Added to shopping list!');
  }

  function removeExtraFromList(extraName) {
    const idx = state.extraItems.indexOf(extraName);
    if (idx > -1) {
      state.extraItems.splice(idx, 1);
      saveState();
    }
  }

  function renderGrocerySection() {
    const result = buildCompiledGroceryList();
    const items = result.items;
    const warnings = result.warnings;

    const warnBox = document.getElementById('wasteWarningsBox');
    if (warnBox) {
      if (warnings.length) {
        warnBox.classList.remove('hidden');
        warnBox.innerHTML = '<div class="fw-bold" style="margin-bottom:0.25rem;">⚠️ Pack-Size &amp; Leftover Ingredient Alerts:</div>' +
          warnings.map(function (w) { return '<div>• ' + escapeHtml(w) + '</div>'; }).join('');
      } else {
        warnBox.classList.add('hidden');
      }
    }

    const progressWrap = document.getElementById('trolleyProgressWrap');
    const progressText = document.getElementById('trolleyProgressText');
    const progressFill = document.getElementById('trolleyProgressFill');

    if (progressWrap) {
      if (items.length > 0) {
        const checkedCount = items.filter(function (i) {
          return state.checkedGroceryKeys.indexOf(i.key) !== -1;
        }).length;
        const pct = Math.round((checkedCount / items.length) * 100);
        progressWrap.classList.remove('hidden');
        if (progressText) progressText.textContent = checkedCount + ' of ' + items.length + ' items in trolley (' + pct + '%)';
        if (progressFill) progressFill.style.width = pct + '%';
      } else {
        progressWrap.classList.add('hidden');
      }
    }

    const container = document.getElementById('groceryListContainer');
    if (!container) return;
    if (!items.length) {
      container.innerHTML = '<div class="muted-sm" style="text-align:center;padding:1.25rem 0;">All required ingredients are covered by your active stock &amp; Spices/Basics!</div>';
      return;
    }

    container.innerHTML = state.aisleOrder.map(function (aisle, idx) {
      const aisleItems = items.filter(function (i) { return i.aisle === aisle; });
      if (!aisleItems.length) return '';
      return '<div class="aisle-card">' +
        '<div class="aisle-header">' +
          '<span class="aisle-title">' + (idx + 1) + '. ' + escapeHtml(aisle) + ' (' + aisleItems.length + ')</span>' +
          '<div class="flex-row">' +
            '<button type="button" data-action="move-aisle" data-idx="' + idx + '" data-dir="-1" class="btn btn-sm btn-surface" aria-label="Move aisle up">↑</button>' +
            '<button type="button" data-action="move-aisle" data-idx="' + idx + '" data-dir="1" class="btn btn-sm btn-surface" aria-label="Move aisle down">↓</button>' +
          '</div>' +
        '</div>' +
        '<div class="aisle-items-grid">' +
          aisleItems.map(function (item) {
            const isChecked = state.checkedGroceryKeys.indexOf(item.key) !== -1;
            const label = item.amount
              ? item.name + ' (' + formatAmount(item.amount) + (item.unit ? ' ' + item.unit : '') + ')'
              : item.name;
            const delBtn = item.isExtra
              ? '<button type="button" data-action="remove-extra" data-extra="' + escapeHtml(item.name) + '" class="chip-icon-btn danger" title="Remove extra">✕</button>'
              : '';
            return '<label class="shop-item' + (isChecked ? ' checked' : '') + '">' +
              '<div class="flex-row" style="min-width:0;">' +
                '<input type="checkbox" data-action="toggle-grocery" data-key="' + escapeHtml(item.key) + '"' + (isChecked ? ' checked' : '') + ' />' +
                '<span class="shop-item-label">' + escapeHtml(label) + '</span>' +
              '</div>' +
              '<div class="flex-row" style="flex-shrink:0;">' +
                '<span class="shop-item-days">' + escapeHtml(item.days.join(', ')) + '</span>' +
                delBtn +
              '</div>' +
            '</label>';
          }).join('') +
        '</div>' +
      '</div>';
    }).join('');
  }

  function formatPlainKeepText() {
    const items = buildCompiledGroceryList().items;
    if (!items.length) return '';
    const lines = [];
    state.aisleOrder.forEach(function (aisle) {
      items.filter(function (i) { return i.aisle === aisle; }).forEach(function (item) {
        const qty = item.amount ? (' (' + formatAmount(item.amount) + (item.unit ? ' ' + item.unit : '') + ')') : '';
        lines.push(item.name + qty);
      });
    });
    return lines.join('\n');
  }

  function copyForKeep() {
    const text = formatPlainKeepText();
    if (!text) return showToast('Shopping list is empty!');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast('Copied! Paste into a Google Keep checklist — every line becomes a checkbox.');
      }).catch(function () {
        showToast('Copy blocked by browser — try Send to Keep instead.', true);
      });
    }
  }

  async function shareToKeep() {
    const text = formatPlainKeepText();
    if (!text) return showToast('Shopping list is empty!');
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Aldi / Lidl Shopping List', text: text });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); } catch (e) {}
    }
    window.open('https://keep.google.com/', '_blank', 'noopener');
    showToast('Copied list & opening Google Keep...');
  }

  /* ========================================================================
     The Regulars Bank (with Search, Edit & Delete)
     ======================================================================== */
  function setRecipeFilter(filter) {
    activeRecipeFilter = filter;
    document.querySelectorAll('#recipeFilters .filter-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === filter);
    });
    renderRegularsBank();
  }

  function renderRegularsBank() {
    const list = document.getElementById('regularsList');
    if (!list) return;
    if (!state.regularRecipes.length) {
      list.innerHTML = '<div class="muted-sm" style="text-align:center;padding:1.5rem 0;">Your Regulars Bank is empty.<br />Add a dish above, or connect your Google Sheet in Sync &amp; AI!</div>';
      return;
    }

    const q = recipeSearchQuery.trim().toLowerCase();
    const filtered = state.regularRecipes.filter(function (r) {
      const filterMatch = activeRecipeFilter === 'ALL' || r.prep === activeRecipeFilter || r.appliance === activeRecipeFilter;
      if (!filterMatch) return false;
      if (!q) return true;
      if ((r.name || '').toLowerCase().indexOf(q) !== -1) return true;
      return (r.ingredients || []).some(function (ing) {
        return (ing.name || '').toLowerCase().indexOf(q) !== -1;
      });
    });

    if (!filtered.length) {
      list.innerHTML = '<div class="muted-sm" style="text-align:center;padding:1.25rem 0;">No recipes match your current search/filter.</div>';
      return;
    }

    list.innerHTML = filtered.map(function (r) {
      const transCount = (r.transformers && r.transformers.length) ? r.transformers.length : 0;
      return '<div class="recipe-item">' +
        '<div class="recipe-avatar">' + escapeHtml(r.emoji || '🍲') + '</div>' +
        '<div class="recipe-info">' +
          '<h4 class="recipe-title">' + escapeHtml(r.name) + '</h4>' +
          '<div class="tags-row mt-1">' +
            '<span class="tag tag-emerald">' + escapeHtml(r.prep || 'Prep') + '</span>' +
            '<span class="tag tag-amber">' + escapeHtml(r.appliance || 'Appliance') + '</span>' +
            (transCount ? '<span class="tag tag-indigo">♻️ ' + transCount + ' Eat-Twice</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="recipe-actions">' +
          '<div class="flex-row">' +
            '<button type="button" data-action="open-cook" data-recipe-id="' + escapeHtml(r.id) + '" data-scale="1" class="btn btn-sm btn-surface" title="Cook View">👨‍🍳</button>' +
            '<button type="button" data-action="plan-recipe" data-recipe-id="' + escapeHtml(r.id) + '" class="btn btn-sm btn-emerald">+ Plan</button>' +
          '</div>' +
          '<div class="flex-row">' +
            '<button type="button" data-action="edit-recipe" data-recipe-id="' + escapeHtml(r.id) + '" class="btn btn-sm btn-surface" title="Edit recipe">✏️</button>' +
            '<button type="button" data-action="delete-recipe" data-recipe-id="' + escapeHtml(r.id) + '" class="btn btn-sm btn-rose-soft" title="Delete recipe">🗑️</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function openNewRecipeModal(prefillRaw) {
    document.getElementById('editingRecipeId').value = '';
    document.getElementById('newRecipeModalTitle').textContent = '📋 Paste Any Recipe or Add Dish';
    document.getElementById('saveRecipeBtn').textContent = 'Save Dish to Regulars (Syncs to Google Sheet)';
    document.getElementById('aiPasteWrapper').classList.remove('hidden');
    document.getElementById('rawRecipePasteInput').value = prefillRaw || '';
    document.getElementById('recName').value = '';
    document.getElementById('recPrep').value = 'Standard';
    document.getElementById('recAppliance').value = 'Air Fryer';
    document.getElementById('recIngredientsRaw').value = '';
    document.getElementById('recStepsRaw').value = '';
    document.getElementById('recTransformerRaw').value = '';
    openModal('newRecipeModal');
  }

  function openEditRecipeModal(recipeId) {
    const rec = state.regularRecipes.find(function (r) { return r.id === recipeId; });
    if (!rec) return;
    document.getElementById('editingRecipeId').value = rec.id;
    document.getElementById('newRecipeModalTitle').textContent = '✏️ Edit Dish';
    document.getElementById('saveRecipeBtn').textContent = 'Update Dish';
    document.getElementById('aiPasteWrapper').classList.add('hidden');
    document.getElementById('recName').value = rec.name || '';
    document.getElementById('recPrep').value = rec.prep || 'Standard';
    document.getElementById('recAppliance').value = rec.appliance || 'Air Fryer';
    document.getElementById('recIngredientsRaw').value = (rec.ingredients || []).map(function (i) {
      return (i.name || 'Item') + ' | ' + (i.amount || 1) + ' | ' + (i.unit || 'unit') + ' | ' + (i.aisle || 'Pantry & Tins');
    }).join('\n');
    document.getElementById('recStepsRaw').value = (rec.steps || []).join('\n');
    const firstTrans = (rec.transformers && rec.transformers[0]) ? rec.transformers[0] : null;
    if (firstTrans) {
      const extraName = (firstTrans.extraIngredients && firstTrans.extraIngredients[0]) ? firstTrans.extraIngredients[0].name : '';
      document.getElementById('recTransformerRaw').value = firstTrans.name + (extraName ? (' | ' + extraName) : '');
    } else {
      document.getElementById('recTransformerRaw').value = '';
    }
    openModal('newRecipeModal');
  }

  function deleteRecipe(recipeId) {
    const rec = state.regularRecipes.find(function (r) { return r.id === recipeId; });
    if (!rec) return;
    if (!window.confirm('Delete "' + rec.name + '" from The Regulars Bank?')) return;
    state.regularRecipes = state.regularRecipes.filter(function (r) { return r.id !== recipeId; });
    DAYS.forEach(function (d) {
      if (state.weeklyPlan[d] && state.weeklyPlan[d].recipeId === recipeId) {
        state.weeklyPlan[d] = null;
      }
    });
    saveState();
    showToast('Deleted "' + rec.name + '"');
  }

  async function parseRawRecipeWithAI() {
    const rawEl = document.getElementById('rawRecipePasteInput');
    const rawText = rawEl ? rawEl.value.trim() : '';
    if (!rawText) return showToast('Paste a recipe or type a dish name first!');
    const btn = document.getElementById('parseRecipeBtn');
    if (btn) { btn.textContent = '🤖 Adapting...'; btn.disabled = true; }

    try {
      const prompt = 'Parse the following raw recipe text or dish request into a structured family recipe (scaled for 4 people). Automatically choose the best primary appliance ("Air Fryer" for the CRISPi, "Blender" for soups/sauces, or "Hob" for the hob) and write the cooking steps specifically following these rules: ' + HARDWARE_PROFILE_PROMPT + ' Also invent 1 clever Day-2 leftover transformer meal using the main protein. Return ONLY a valid JSON object with this exact schema: {"name": "Clean Dish Title", "emoji": "🍲", "prep": "Rush", "appliance": "Air Fryer", "ingredients": [{"name": "Ingredient Name", "amount": 500, "unit": "g", "aisle": "Meat & Fish"}], "steps": ["Step 1", "Step 2"], "transformer": {"name": "Leftover Meal Name", "extraIngredient": "Tortilla Wraps"}} Valid aisles: "Produce & Bakery", "Meat & Fish", "Chilled & Dairy", "Pantry & Tins", "Frozen". Valid prep: "Rush" (<20m), "Standard" (30m), "Weekend". RAW INPUT: ' + rawText;
      const parsed = await callGeminiAPI(prompt, true);
      document.getElementById('recName').value = parsed.name || 'Custom Dish';
      document.getElementById('recPrep').value = parsed.prep || 'Standard';
      document.getElementById('recAppliance').value = parsed.appliance || 'Air Fryer';
      if (Array.isArray(parsed.ingredients)) {
        document.getElementById('recIngredientsRaw').value = parsed.ingredients.map(function (i) {
          return (i.name || 'Item') + ' | ' + (i.amount || 1) + ' | ' + (i.unit || 'unit') + ' | ' + (i.aisle || 'Pantry & Tins');
        }).join('\n');
      }
      if (Array.isArray(parsed.steps)) document.getElementById('recStepsRaw').value = parsed.steps.join('\n');
      if (parsed.transformer && parsed.transformer.name) {
        document.getElementById('recTransformerRaw').value = parsed.transformer.name + ' | ' + (parsed.transformer.extraIngredient || 'Tortilla Wraps');
      }
      showToast('Adapted recipe for your kitchen!');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      if (btn) { btn.textContent = '🤖 Parse & Auto-Adapt Recipe'; btn.disabled = false; }
    }
  }

  function inferEmoji(name) {
    const lowName = String(name || '').toLowerCase();
    if (/chicken/.test(lowName)) return '🍗';
    if (/beef|mince|sausage|steak|burger|bolognese|chilli/.test(lowName)) return '🥩';
    if (/fish|salmon|cod|tuna|prawn/.test(lowName)) return '🐟';
    if (/pizza|wrap|fajita|taco|quesadilla/.test(lowName)) return '🌯';
    if (/soup/.test(lowName)) return '🥣';
    if (/pasta|spaghetti|macaroni|penne|lasagne/.test(lowName)) return '🍝';
    if (/curry|tikka|korma/.test(lowName)) return '🍛';
    return '🍲';
  }

  function saveCustomRecipe() {
    const editingId = document.getElementById('editingRecipeId').value.trim();
    const name = document.getElementById('recName').value.trim();
    if (!name) return showToast('Please give the dish a name');
    const prep = document.getElementById('recPrep').value;
    const appliance = document.getElementById('recAppliance').value;
    const rawLines = document.getElementById('recIngredientsRaw').value.split(/\r?\n/).filter(Boolean);
    const stepLines = document.getElementById('recStepsRaw').value.split(/\r?\n/).filter(Boolean);
    const transRaw = document.getElementById('recTransformerRaw').value.trim();

    const ingredients = rawLines.map(function (line, i) {
      const parts = line.split('|').map(function (s) { return s.trim(); });
      return { name: parts[0] || 'Ingredient', amount: parseFloat(parts[1]) || 1, unit: parts[2] || 'unit', aisle: parts[3] || 'Pantry & Tins', isCoreProtein: i === 0 };
    });

    const transformers = [];
    if (transRaw) {
      const tParts = transRaw.split('|').map(function (s) { return s.trim(); });
      transformers.push({
        name: tParts[0],
        extraIngredients: tParts[1] ? [{ name: tParts[1], amount: 1, unit: 'pack', aisle: 'Produce & Bakery' }] : []
      });
    }

    if (editingId) {
      const existing = state.regularRecipes.find(function (r) { return r.id === editingId; });
      if (existing) {
        existing.name = name;
        existing.prep = prep;
        existing.appliance = appliance;
        existing.ingredients = ingredients;
        existing.steps = stepLines.length ? stepLines : ['Cook thoroughly.'];
        existing.transformers = transformers.length ? transformers : existing.transformers;
        closeModal('newRecipeModal');
        saveState();
        showToast('Updated "' + name + '"!');
        return;
      }
    }

    state.regularRecipes.unshift({
      id: 'custom-' + Date.now(),
      name: name,
      emoji: inferEmoji(name),
      prep: prep,
      appliance: appliance,
      steps: stepLines.length ? stepLines : ['Cook thoroughly.'],
      transformers: transformers,
      ingredients: ingredients
    });

    closeModal('newRecipeModal');
    saveState();
    showToast('Saved "' + name + '" to Regulars!');
  }

  /* ========================================================================
     Kitchen Counter Cooking Mode, Wake Lock & Multi-Timers
     ======================================================================== */
  async function acquireWakeLock() {
    const badge = document.getElementById('wakeLockBadge');
    if (!('wakeLock' in navigator)) {
      if (badge) badge.textContent = '📱 Counter View';
      return;
    }
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      if (badge) badge.textContent = '☀️ Screen Awake';
    } catch (e) {
      if (badge) badge.textContent = '🌙 Screen Lock Normal';
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && currentCookingRecipe) {
      acquireWakeLock();
    }
  });

  async function openCookingMode(recipeId, scale) {
    const rec = state.regularRecipes.find(function (r) { return r.id === recipeId; });
    if (!rec) return;
    currentCookingRecipe = {
      rec: rec,
      scale: Number(scale) || 1,
      customSteps: null,
      isPreviewIdx: null,
      completedSteps: new Set()
    };
    const banner = document.getElementById('previewActionBanner');
    if (banner) banner.classList.add('hidden');
    const subBox = document.getElementById('subAnswerBox');
    if (subBox) subBox.classList.add('hidden');
    const txt = document.getElementById('airFryerConversionText');
    if (txt) txt.textContent = 'Tuned for The CRISPi, The Blender & The Hob';

    renderCookingModalContent();
    openModal('cookingModal');
    acquireWakeLock();
  }

  function extractStepMinutes(stepText) {
    const match = String(stepText || '').match(/(\d+)(?:\s*[-–to]+\s*(\d+))?\s*(?:mins?|minutes?)/i);
    if (!match) return null;
    const mins = parseInt(match[2] || match[1], 10);
    return (mins > 0 && mins <= 240) ? mins : null;
  }

  function renderCookingModalContent() {
    if (!currentCookingRecipe) return;
    const rec = currentCookingRecipe.rec;
    const scale = currentCookingRecipe.scale;

    document.getElementById('cookModalTitle').textContent =
      (rec.emoji ? rec.emoji + ' ' : '') + rec.name + (scale !== 1 ? ' (' + scale + 'x)' : '');
    document.getElementById('cookModalMeta').textContent = (rec.prep || 'Prep') + ' • ' + (rec.appliance || 'Appliance');

    document.querySelectorAll('.cook-scale-btn').forEach(function (btn) {
      const s = parseFloat(btn.getAttribute('data-scale'));
      btn.className = 'btn btn-sm cook-scale-btn ' + (s === scale ? 'btn-emerald' : 'btn-surface');
    });

    document.getElementById('cookModalIngredients').innerHTML = (rec.ingredients || []).map(function (i) {
      const scaledAmt = formatAmount((Number(i.amount) || 1) * scale);
      return '<li class="cook-ing-row">' +
        '<span>' + escapeHtml(i.name) + '</span>' +
        '<span class="fw-bold text-emerald">' + escapeHtml(scaledAmt + ' ' + (i.unit || '')) + '</span>' +
      '</li>';
    }).join('');

    const steps = currentCookingRecipe.customSteps || rec.steps || ['Cook ingredients thoroughly.'];
    document.getElementById('cookModalSteps').innerHTML = steps.map(function (s, idx) {
      const isDone = currentCookingRecipe.completedSteps.has(idx);
      const mins = extractStepMinutes(s);
      const timerBtn = mins
        ? '<div class="mt-2"><button type="button" data-action="start-timer" data-mins="' + mins + '" data-label="Step ' + (idx + 1) + ' (' + mins + 'm)" class="btn btn-sm btn-amber-soft">⏱️ Start ' + mins + 'm Timer</button></div>'
        : '';
      return '<li class="cook-step' + (isDone ? ' done' : '') + '" data-action="toggle-cook-step" data-step-idx="' + idx + '">' +
        '<span class="cook-step-num">' + (isDone ? '✓' : (idx + 1)) + '</span>' +
        '<div style="flex:1;">' +
          '<div>' + escapeHtml(s) + '</div>' +
          timerBtn +
        '</div>' +
      '</li>';
    }).join('');
  }

  function playTimerChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [880, 1108, 1318].forEach(function (freq, i) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.18);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.18);
        osc.stop(ctx.currentTime + i * 0.18 + 0.36);
      });
    } catch (e) {}
  }

  function startKitchenTimer(mins, label) {
    const secs = Math.max(1, Math.round(Number(mins) * 60));
    activeTimers.push({
      id: 'tm-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      label: label || (mins + 'm Timer'),
      remainingSec: secs,
      totalSec: secs,
      running: true,
      finished: false
    });
    if (!timerIntervalId) {
      timerIntervalId = setInterval(tickTimers, 1000);
    }
    renderActiveTimers();
    showToast('Started ' + (label || mins + 'm timer'));
  }

  function tickTimers() {
    let anyActive = false;
    activeTimers.forEach(function (t) {
      if (t.running && !t.finished) {
        t.remainingSec -= 1;
        if (t.remainingSec <= 0) {
          t.remainingSec = 0;
          t.running = false;
          t.finished = true;
          playTimerChime();
          showToast('⏰ Timer done: ' + t.label + '!');
        } else {
          anyActive = true;
        }
      }
    });
    if (!anyActive && !activeTimers.some(function (t) { return t.running; })) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    renderActiveTimers();
  }

  function formatMMSS(totalSec) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function renderActiveTimers() {
    const bar = document.getElementById('activeTimersBar');
    if (!bar) return;
    if (!activeTimers.length) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = activeTimers.map(function (t) {
      return '<div class="timer-chip' + (t.finished ? ' finished' : '') + '">' +
        '<span>' + (t.finished ? '🔔' : '⏱️') + ' ' + escapeHtml(t.label) + ': <b>' + formatMMSS(t.remainingSec) + '</b></span>' +
        (!t.finished ? '<button type="button" data-action="toggle-timer" data-timer-id="' + t.id + '" class="chip-icon-btn">' + (t.running ? '⏸' : '▶') + '</button>' : '') +
        '<button type="button" data-action="dismiss-timer" data-timer-id="' + t.id + '" class="chip-icon-btn danger">✕</button>' +
      '</div>';
    }).join('');
  }

  async function aiRevertDirtyAppliances() {
    if (!currentCookingRecipe) return;
    const rec = currentCookingRecipe.rec;
    const txt = document.getElementById('airFryerConversionText');
    if (txt) txt.textContent = '🤖 Reverting to standard Oven & The Hob...';
    try {
      const prompt = 'The user\'s CRISPi and blender are unavailable. Rewrite the cooking steps for "' + rec.name + '" (Ingredients: ' + (rec.ingredients || []).map(function (i) { return i.name + ' ' + i.amount + i.unit; }).join(', ') + '; Current steps: ' + (rec.steps || []).join(' ') + ') using ONLY a conventional fan oven and saucepans/frying pans on the hob (no zone numbers; use power levels 1-9, Boost, or Pre-Set front/middle/rear). Return ONLY a JSON array of strings.';
      const newSteps = await callGeminiAPI(prompt, true);
      if (Array.isArray(newSteps) && newSteps.length) {
        currentCookingRecipe.customSteps = newSteps;
        currentCookingRecipe.completedSteps.clear();
        if (txt) txt.textContent = '🔄 Reverted to Oven & The Hob';
        renderCookingModalContent();
      }
    } catch (err) {
      if (txt) txt.textContent = 'Standard timings shown';
      showToast(err.message, true);
    }
  }

  async function aiConvertCookingSteps(targetAppliance) {
    if (!currentCookingRecipe) return;
    const rec = currentCookingRecipe.rec;
    const txt = document.getElementById('airFryerConversionText');
    if (txt) txt.textContent = '🤖 Tuning method for ' + targetAppliance + '...';
    try {
      const prompt = 'Rewrite the cooking steps for "' + rec.name + '" (Ingredients: ' + (rec.ingredients || []).map(function (i) { return i.name + ' ' + i.amount + i.unit; }).join(', ') + '; Original steps: ' + (rec.steps || []).join(' ') + ') specifically following these rules: ' + HARDWARE_PROFILE_PROMPT + ' Return ONLY a JSON array of strings.';
      const newSteps = await callGeminiAPI(prompt, true);
      if (Array.isArray(newSteps) && newSteps.length) {
        currentCookingRecipe.customSteps = newSteps;
        currentCookingRecipe.completedSteps.clear();
        if (txt) txt.textContent = '⚡ Tuned for CRISPi, Blender & The Hob';
        renderCookingModalContent();
      }
    } catch (err) {
      if (txt) txt.textContent = 'Standard timings shown';
      showToast(err.message, true);
    }
  }

  async function askSubstituteAssistant() {
    const inp = document.getElementById('subQueryInput');
    const box = document.getElementById('subAnswerBox');
    if (!inp || !box || !inp.value.trim()) return;
    const query = inp.value.trim();
    const stock = state.inventoryChips.filter(function (c) { return c.zone !== 'Out of Stock' && c.qty > 0; }).map(function (c) { return c.name; }).join(', ');
    const staples = state.pantryStaples.filter(function (s) { return s.active; }).map(function (s) { return s.name; }).join(', ');

    box.classList.remove('hidden');
    box.textContent = '🧪 Checking your Fridge, Freezer, Cupboard & Spices for the best substitute...';
    try {
      const prompt = 'While cooking "' + (currentCookingRecipe ? currentCookingRecipe.rec.name : 'this recipe') + '", the user asks: "' + query + '". Their current active stock is: [' + stock + '] and spices/basics are: [' + staples + ']. Give a direct, 1-to-2 sentence practical substitution with exact ratios using what they already have.';
      const answer = await callGeminiAPI(prompt, false);
      box.textContent = '💡 ' + answer;
    } catch (err) {
      box.textContent = '⚠️ ' + err.message;
    }
  }

  function closeCookingMode() {
    closeModal('cookingModal');
    currentCookingRecipe = null;
    if (wakeLockSentinel) {
      try { wakeLockSentinel.release(); } catch (e) {}
      wakeLockSentinel = null;
    }
  }

  /* ========================================================================
     Spices & Basics Modal
     ======================================================================== */
  function renderStaplesModal() {
    const badge = document.getElementById('staplesCountBadge');
    if (badge) badge.textContent = state.pantryStaples.filter(function (s) { return s.active; }).length;
    const box = document.getElementById('staplesChecklist');
    if (!box) return;
    box.innerHTML = state.pantryStaples.map(function (st, idx) {
      return '<label class="staple-item">' +
        '<input type="checkbox" data-action="toggle-staple" data-idx="' + idx + '"' + (st.active ? ' checked' : '') + ' />' +
        '<span style="' + (st.active ? '' : 'text-decoration:line-through;color:var(--text-dim);') + '">' + escapeHtml(st.name) + '</span>' +
      '</label>';
    }).join('');
  }

  function toggleStaple(idx) {
    if (state.pantryStaples[idx]) {
      state.pantryStaples[idx].active = !state.pantryStaples[idx].active;
      saveState();
    }
  }

  function addNewStaple() {
    const inp = document.getElementById('newStapleInput');
    if (!inp || !inp.value.trim()) return;
    state.pantryStaples.push({ name: inp.value.trim(), active: true });
    inp.value = '';
    saveState();
  }

  /* ========================================================================
     Cloud Sync (Google Sheet Webhook + Offline Queue) & Backup Export/Import
     ======================================================================== */
  function updateCloudBadge(status, label) {
    const dot = document.getElementById('cloudStatusDot');
    const txt = document.getElementById('cloudStatusText');
    if (!dot || !txt) return;
    txt.textContent = label;
    dot.className = 'status-dot ' + (
      status === 'synced' ? 'dot-emerald' :
      status === 'syncing' ? 'dot-sky' :
      status === 'error' ? 'dot-rose' : 'dot-amber'
    );
  }

  function scheduleCloudPush() {
    if (!state.cloudSyncUrl) {
      updateCloudBadge('local', 'Local Mode');
      return;
    }
    if (!navigator.onLine) {
      state.pendingSync = true;
      persistLocal();
      updateCloudBadge('error', 'Offline (Queued)');
      return;
    }
    updateCloudBadge('syncing', 'Syncing...');
    if (cloudPushTimer) clearTimeout(cloudPushTimer);
    cloudPushTimer = setTimeout(pushToCloud, 600);
  }

  async function pushToCloud() {
    if (!state.cloudSyncUrl) return;
    if (!navigator.onLine) {
      state.pendingSync = true;
      persistLocal();
      updateCloudBadge('error', 'Offline (Queued)');
      return;
    }

    const payload = {
      inventoryChips: state.inventoryChips,
      weeklyPlan: state.weeklyPlan,
      regularRecipes: state.regularRecipes,
      pantryStaples: state.pantryStaples,
      aisleOrder: state.aisleOrder,
      extraItems: state.extraItems,
      lastUpdated: state.lastUpdated
    };
    try {
      await fetch(state.cloudSyncUrl, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      state.pendingSync = false;
      persistLocal();
      updateCloudBadge('synced', 'Sheet Synced');
    } catch (e) {
      state.pendingSync = true;
      persistLocal();
      updateCloudBadge('error', 'Sync Offline');
    }
  }

  function pullFromCloud(showNotification) {
    if (!state.cloudSyncUrl) {
      if (showNotification) openModal('syncModal');
      return;
    }
    if (!navigator.onLine) {
      updateCloudBadge('error', state.pendingSync ? 'Offline (Queued)' : 'Offline Mode');
      if (showNotification) showToast('You are offline — showing locally cached data.');
      return;
    }

    updateCloudBadge('syncing', 'Refreshing...');

    function applyCloudData(data) {
      if (data && data.weeklyPlan) {
        isPullingCloud = true;
        state.inventoryChips = migrateInventoryChips(data.inventoryChips || state.inventoryChips);
        state.weeklyPlan = data.weeklyPlan || state.weeklyPlan;
        state.regularRecipes = cleanRecipes(data.regularRecipes || state.regularRecipes);
        state.pantryStaples = (Array.isArray(data.pantryStaples) && data.pantryStaples.length) ? data.pantryStaples : state.pantryStaples;
        state.aisleOrder = (Array.isArray(data.aisleOrder) && data.aisleOrder.length) ? data.aisleOrder : state.aisleOrder;
        state.extraItems = data.extraItems || state.extraItems;
        state.pendingSync = false;
        persistLocal();
        renderAll();
        isPullingCloud = false;
        updateCloudBadge('synced', 'Sheet Synced');
        if (showNotification) showToast('Pulled latest database from Google Sheet!');
      } else {
        pushToCloud();
        updateCloudBadge('synced', 'Sheet Synced');
      }
    }

    try {
      const cbName = 'kitchenSyncCb_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const script = document.createElement('script');
      let resolved = false;

      const timeout = setTimeout(function () {
        if (!resolved) {
          resolved = true;
          if (document.body.contains(script)) document.body.removeChild(script);
          delete window[cbName];
          updateCloudBadge('error', 'Sync Offline');
          if (showNotification) showToast('Could not reach Google Sheet. Check deployment URL.', true);
        }
      }, 9000);

      window[cbName] = function (data) {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          if (document.body.contains(script)) document.body.removeChild(script);
          delete window[cbName];
          applyCloudData(data);
        }
      };

      const separator = state.cloudSyncUrl.indexOf('?') === -1 ? '?' : '&';
      script.src = state.cloudSyncUrl + separator + 'callback=' + cbName + '&t=' + Date.now();
      script.onerror = function () {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          if (document.body.contains(script)) document.body.removeChild(script);
          delete window[cbName];
          updateCloudBadge('error', 'Sync Offline');
          if (showNotification) showToast('Could not reach Google Sheet Web App.', true);
        }
      };
      document.body.appendChild(script);
    } catch (err) {
      updateCloudBadge('error', 'Sync Offline');
    }
  }

  function saveCloudUrl() {
    const val = document.getElementById('cloudUrlInput').value.trim();
    state.cloudSyncUrl = val;
    persistLocal();
    closeModal('syncModal');
    if (val) pullFromCloud(true);
    else updateCloudBadge('local', 'Local Mode');
  }

  function saveApiKey() {
    state.geminiApiKey = document.getElementById('apiKeyInput').value.trim();
    activeDiscoveredModel = null;
    saveState(true);
    updateAiKeyBadge();
    closeModal('syncModal');
    showToast('Saved Gemini API key locally!');
  }

  async function shareSyncLink() {
    const payload = { k: state.geminiApiKey, u: state.cloudSyncUrl };
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
    const shareUrl = window.location.origin + window.location.pathname + '?sync=' + encodeURIComponent(encoded);

    if (navigator.share) {
      try {
        await navigator.share({ title: 'Family Kitchen Hub Setup', text: 'Tap to connect your phone:', url: shareUrl });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(shareUrl); } catch (e) {}
    }
    showToast('Copied Setup Link! Send to Gaia on WhatsApp.');
  }

  function importSyncCodePrompt() {
    const input = window.prompt('Paste the Setup Link or Code from your partner:');
    if (!input) return;
    try {
      let code = input.trim();
      if (code.indexOf('sync=') !== -1) code = decodeURIComponent(code.split('sync=')[1].split('&')[0]);
      applySyncPayload(JSON.parse(decodeURIComponent(escape(atob(code)))));
      closeModal('syncModal');
      showToast('Connected to Google Sheet & AI key!');
    } catch (e) {
      showToast('Invalid setup link or code.', true);
    }
  }

  function applySyncPayload(decoded) {
    if (!decoded) return;
    if (decoded.k) {
      state.geminiApiKey = decoded.k;
      const apiEl = document.getElementById('apiKeyInput');
      if (apiEl) apiEl.value = decoded.k;
    }
    if (decoded.u) {
      state.cloudSyncUrl = decoded.u;
      const urlEl = document.getElementById('cloudUrlInput');
      if (urlEl) urlEl.value = decoded.u;
    }
    if (decoded.c) state.inventoryChips = migrateInventoryChips(decoded.c);
    if (decoded.w) state.weeklyPlan = decoded.w;
    saveState(true);
    if (state.cloudSyncUrl) pullFromCloud(true);
  }

  function exportBackupJson() {
    const exportObj = {
      app: 'Family Kitchen Hub',
      exportedAt: new Date().toISOString(),
      inventoryChips: state.inventoryChips,
      weeklyPlan: state.weeklyPlan,
      regularRecipes: state.regularRecipes,
      pantryStaples: state.pantryStaples,
      aisleOrder: state.aisleOrder,
      extraItems: state.extraItems
    };
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'family-kitchen-hub-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Downloaded JSON backup!');
  }

  function importBackupFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (Array.isArray(parsed.inventoryChips)) state.inventoryChips = migrateInventoryChips(parsed.inventoryChips);
        if (parsed.weeklyPlan && typeof parsed.weeklyPlan === 'object') state.weeklyPlan = parsed.weeklyPlan;
        if (Array.isArray(parsed.regularRecipes)) state.regularRecipes = cleanRecipes(parsed.regularRecipes);
        if (Array.isArray(parsed.pantryStaples)) state.pantryStaples = parsed.pantryStaples;
        if (Array.isArray(parsed.aisleOrder)) state.aisleOrder = parsed.aisleOrder;
        if (Array.isArray(parsed.extraItems)) state.extraItems = parsed.extraItems;
        saveState();
        closeModal('syncModal');
        showToast('Backup restored successfully!');
      } catch (e) {
        showToast('Could not read backup file — invalid JSON.', true);
      }
    };
    reader.readAsText(file);
  }

  /* ========================================================================
     Modals & Persistence
     ======================================================================== */
  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  function persistLocal() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function renderAll() {
    renderChips();
    renderWeekBoard();
    renderGrocerySection();
    renderRegularsBank();
    renderStaplesModal();
    updateAiKeyBadge();
    updateMobileBadges();
  }

  function saveState(skipCloudPush) {
    state.lastUpdated = Date.now();
    persistLocal();
    renderAll();
    if (!skipCloudPush && !isPullingCloud) scheduleCloudPush();
  }

  function handleUrlParams() {
    const params = new URLSearchParams(window.location.search);
    let shouldCleanUrl = false;

    if (params.get('sync')) {
      try {
        applySyncPayload(JSON.parse(decodeURIComponent(escape(atob(params.get('sync'))))));
        showToast('Connected via Family Setup Link!');
      } catch (err) {}
      shouldCleanUrl = true;
    }

    const tab = params.get('tab');
    if (tab) {
      setMobileTab(tab);
      shouldCleanUrl = true;
    }

    const action = params.get('action');
    if (action === 'add-recipe') {
      openNewRecipeModal('');
      shouldCleanUrl = true;
    }

    // Web Share Target support (when sharing recipe text/URL from Chrome on Android)
    const sharedParts = [params.get('share_title'), params.get('share_text'), params.get('share_url')].filter(Boolean);
    if (sharedParts.length) {
      openNewRecipeModal(sharedParts.join('\n'));
      showToast('Received shared recipe — tap Parse & Auto-Adapt!');
      shouldCleanUrl = true;
    }

    if (shouldCleanUrl && window.history && window.history.replaceState) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }

  function loadState() {
    try {
      let saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) {
        for (let i = 0; i < LEGACY_KEYS.length; i++) {
          saved = localStorage.getItem(LEGACY_KEYS[i]);
          if (saved) break;
        }
      }
      if (saved) {
        const parsed = JSON.parse(saved);
        state = Object.assign({}, state, parsed);
        state.inventoryChips = migrateInventoryChips(state.inventoryChips);
        state.regularRecipes = cleanRecipes(state.regularRecipes);
        if (!Array.isArray(state.checkedGroceryKeys)) state.checkedGroceryKeys = [];
      }
    } catch (e) {}

    if (!Array.isArray(state.pantryStaples) || !state.pantryStaples.length) {
      state.pantryStaples = DEFAULT_STAPLES.map(function (s) { return Object.assign({}, s); });
    }

    const apiEl = document.getElementById('apiKeyInput');
    if (apiEl) apiEl.value = state.geminiApiKey || '';
    const urlEl = document.getElementById('cloudUrlInput');
    if (urlEl) urlEl.value = state.cloudSyncUrl || '';

    handleUrlParams();
    saveState(true);
    if (state.cloudSyncUrl) {
      if (state.pendingSync && navigator.onLine) pushToCloud();
      else pullFromCloud(false);
    }
  }

  /* ========================================================================
     Event Delegation & Wiring
     ======================================================================== */
  function bindEvents() {
    // Global click delegation
    document.addEventListener('click', function (ev) {
      // Close modal when clicking directly on backdrop
      if (ev.target && ev.target.classList && ev.target.classList.contains('modal-backdrop')) {
        if (ev.target.id === 'cookingModal') closeCookingMode();
        else closeModal(ev.target.id);
        return;
      }

      const tabBtn = ev.target.closest('#mobileNav .nav-tab');
      if (tabBtn) {
        setMobileTab(tabBtn.getAttribute('data-tab'));
        return;
      }

      const el = ev.target.closest('[data-action]');
      if (!el) return;
      const action = el.getAttribute('data-action');

      switch (action) {
        case 'open-modal': openModal(el.getAttribute('data-modal')); break;
        case 'close-modal': closeModal(el.getAttribute('data-modal')); break;
        case 'hide-el': {
          const target = document.getElementById(el.getAttribute('data-target'));
          if (target) target.classList.add('hidden');
          break;
        }
        case 'pull-cloud': pullFromCloud(true); break;
        case 'clear-week': clearWeek(); break;
        case 'ai-invent': inventRecipesWithAI(); break;
        case 'suggest-regulars': suggestFromChips(); break;
        case 'set-zone': setZone(el.getAttribute('data-zone')); break;
        case 'toggle-voice': toggleVoiceInput(); break;
        case 'add-chips': addChipsFromInput(); break;
        case 'inc-qty': incrementQty(parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'dec-qty': decrementQty(parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'remove-chip': removeChip(parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'open-move-zone': openMoveZoneModal(parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'confirm-move-zone':
          if (moveZoneChipIdx !== null) {
            moveChipToZone(moveZoneChipIdx, el.getAttribute('data-zone'));
            moveZoneChipIdx = null;
          }
          closeModal('moveZoneModal');
          break;
        case 'preview-invented': previewInventedRecipe(parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'save-invented': saveInventedRecipe(parseInt(el.getAttribute('data-idx'), 10), el.getAttribute('data-plan') === '1'); break;
        case 'freshness-check': runSwapFreshnessCheck(); break;
        case 'open-pick-meal': openPickMealModal(el.getAttribute('data-day')); break;
        case 'assign-utility': assignUtilitySlot(el.getAttribute('data-title')); break;
        case 'assign-recipe': assignRecipeToDay(el.getAttribute('data-recipe-id')); break;
        case 'clear-day': clearDay(el.getAttribute('data-day')); break;
        case 'swap-day': handleDaySwap(el.getAttribute('data-day')); break;
        case 'mark-cooked': markDayCooked(el.getAttribute('data-day')); break;
        case 'open-cook': openCookingMode(el.getAttribute('data-recipe-id'), parseFloat(el.getAttribute('data-scale')) || 1); break;
        case 'close-cooking': closeCookingMode(); break;
        case 'open-batch': openBatchModal(el.getAttribute('data-day'), el.getAttribute('data-recipe-id')); break;
        case 'apply-batch': applyBatchLink(el.getAttribute('data-mode'), parseInt(el.getAttribute('data-idx'), 10)); break;
        case 'ai-batch-gen': generateAiTransformersForBatch(); break;
        case 'plan-recipe': openSelectDayForRecipe(el.getAttribute('data-recipe-id')); break;
        case 'confirm-day-recipe': confirmDayForRecipe(el.getAttribute('data-day')); break;
        case 'ai-pack-audit': runAiPackAudit(); break;
        case 'copy-keep': copyForKeep(); break;
        case 'share-keep': shareToKeep(); break;
        case 'clear-checked': clearCheckedGrocery(); break;
        case 'finish-shop': finishShopAndRestock(); break;
        case 'add-extra': addCustomExtra(); break;
        case 'remove-extra':
          ev.preventDefault();
          removeExtraFromList(el.getAttribute('data-extra'));
          break;
        case 'move-aisle': moveAisle(parseInt(el.getAttribute('data-idx'), 10), parseInt(el.getAttribute('data-dir'), 10)); break;
        case 'set-filter': setRecipeFilter(el.getAttribute('data-filter')); break;
        case 'open-new-recipe': openNewRecipeModal(''); break;
        case 'edit-recipe': openEditRecipeModal(el.getAttribute('data-recipe-id')); break;
        case 'delete-recipe': deleteRecipe(el.getAttribute('data-recipe-id')); break;
        case 'parse-recipe-ai': parseRawRecipeWithAI(); break;
        case 'save-recipe': saveCustomRecipe(); break;
        case 'add-staple': addNewStaple(); break;
        case 'save-cloud-url': saveCloudUrl(); break;
        case 'save-api-key': saveApiKey(); break;
        case 'share-sync': shareSyncLink(); break;
        case 'import-sync': importSyncCodePrompt(); break;
        case 'trigger-install': triggerInstallPrompt(); break;
        case 'export-backup': exportBackupJson(); break;
        case 'set-cook-scale':
          if (currentCookingRecipe) {
            currentCookingRecipe.scale = parseFloat(el.getAttribute('data-scale')) || 1;
            renderCookingModalContent();
          }
          break;
        case 'start-timer':
          ev.stopPropagation();
          startKitchenTimer(parseFloat(el.getAttribute('data-mins')), el.getAttribute('data-label'));
          break;
        case 'toggle-timer': {
          const tid = el.getAttribute('data-timer-id');
          const tm = activeTimers.find(function (t) { return t.id === tid; });
          if (tm) {
            tm.running = !tm.running;
            if (tm.running && !timerIntervalId) timerIntervalId = setInterval(tickTimers, 1000);
            renderActiveTimers();
          }
          break;
        }
        case 'dismiss-timer': {
          const tid = el.getAttribute('data-timer-id');
          activeTimers = activeTimers.filter(function (t) { return t.id !== tid; });
          renderActiveTimers();
          break;
        }
        case 'toggle-cook-step': {
          if (currentCookingRecipe) {
            const sIdx = parseInt(el.getAttribute('data-step-idx'), 10);
            if (currentCookingRecipe.completedSteps.has(sIdx)) currentCookingRecipe.completedSteps.delete(sIdx);
            else currentCookingRecipe.completedSteps.add(sIdx);
            renderCookingModalContent();
          }
          break;
        }
        case 'ai-dirty-appliance': aiRevertDirtyAppliances(); break;
        case 'ai-convert-appliance': aiConvertCookingSteps('CRISPi Air Fryer / Blender'); break;
        case 'ask-substitute': askSubstituteAssistant(); break;
        default: break;
      }
    });

    // Change events (checkboxes & file restore)
    document.addEventListener('change', function (ev) {
      const target = ev.target;
      if (!target) return;
      if (target.id === 'importBackupInput' && target.files && target.files[0]) {
        importBackupFile(target.files[0]);
        target.value = '';
        return;
      }
      const action = target.getAttribute('data-action');
      if (action === 'toggle-grocery') {
        toggleGroceryCheck(target.getAttribute('data-key'));
      } else if (action === 'toggle-staple') {
        toggleStaple(parseInt(target.getAttribute('data-idx'), 10));
      }
    });

    // Search inputs
    const recSearch = document.getElementById('recipeSearchInput');
    if (recSearch) {
      recSearch.addEventListener('input', function () {
        recipeSearchQuery = recSearch.value;
        renderRegularsBank();
      });
    }
    const pickSearch = document.getElementById('pickMealSearch');
    if (pickSearch) {
      pickSearch.addEventListener('input', function () {
        pickMealSearchQuery = pickSearch.value;
        renderPickMealList();
      });
    }

    // Enter key handlers
    const enterMap = [
      ['chipInput', addChipsFromInput],
      ['customExtraInput', addCustomExtra],
      ['newStapleInput', addNewStaple],
      ['subQueryInput', askSubstituteAssistant]
    ];
    enterMap.forEach(function (pair) {
      const inp = document.getElementById(pair[0]);
      if (inp) {
        inp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            pair[1]();
          }
        });
      }
    });

    // Escape closes active modals
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(function (m) {
        if (m.id === 'cookingModal') closeCookingMode();
        else closeModal(m.id);
      });
    });

    // Desktop drag & drop for inventory chips
    document.addEventListener('dragstart', function (ev) {
      const chipEl = ev.target.closest('[data-chip-idx]');
      if (chipEl && ev.dataTransfer) {
        ev.dataTransfer.setData('text/plain', chipEl.getAttribute('data-chip-idx'));
      }
    });

    document.querySelectorAll('.dropzone[data-drop-zone]').forEach(function (zoneEl) {
      zoneEl.addEventListener('dragover', function (ev) {
        ev.preventDefault();
        zoneEl.classList.add('dragover');
      });
      zoneEl.addEventListener('dragleave', function (ev) {
        if (!zoneEl.contains(ev.relatedTarget)) zoneEl.classList.remove('dragover');
      });
      zoneEl.addEventListener('drop', function (ev) {
        ev.preventDefault();
        zoneEl.classList.remove('dragover');
        const idx = parseInt(ev.dataTransfer.getData('text/plain'), 10);
        if (!isNaN(idx)) moveChipToZone(idx, zoneEl.getAttribute('data-drop-zone'));
      });
    });
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  function init() {
    bindEvents();
    setupInstallPrompt();
    setupNetworkStatus();
    registerServiceWorker();
    loadState();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
