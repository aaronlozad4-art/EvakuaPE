/* ==========================================================================
   EvakuaPE (SismoTech) — Lógica de Aplicación SPA, Mapas Reales y Triaje
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_REPORTS_KEY = 'evakuape_reports_v7';
  const STORAGE_OFFLINE_KEY = 'evakuape_offline_queue_v7';
  const RESC_QUEUE_KEY = 'evakuape_resc_queue_v7';

  // Reportes iniciales georreferenciados en Lima Metropolitana
  const DEFAULT_REPORTS = []; // Primer uso: sin reportes registrados

  // Diccionario rápido de respaldo para búsquedas en Perú si no hay conexión a Nominatim
  const PERU_PLACES_FALLBACK = [
    { keys: ['lima', 'cercado', 'plaza mayor', 'centro'], lat: -12.0464, lng: -77.0428, label: 'Cercado de Lima · Plaza Mayor, Lima' },
    { keys: ['sjl', 'san juan de lurigancho', 'canto grande', 'zarate'], lat: -11.9884, lng: -77.0061, label: 'San Juan de Lurigancho, Lima' },
    { keys: ['miraflores', 'pardo', 'larco', 'kennedy'], lat: -12.1191, lng: -77.0349, label: 'Miraflores, Lima' },
    { keys: ['la victoria', 'gamarra', 'manco capac'], lat: -12.0653, lng: -77.0280, label: 'La Victoria, Lima' },
    { keys: ['villa el salvador', 'ves'], lat: -12.2091, lng: -76.9412, label: 'Villa El Salvador, Lima' },
    { keys: ['san miguel', 'la marina'], lat: -12.0776, lng: -77.0825, label: 'San Miguel, Lima' },
    { keys: ['arequipa', 'av arequipa', 'lince', 'san isidro'], lat: -12.0886, lng: -77.0348, label: 'Av. Arequipa · Lince / San Isidro, Lima' },
    { keys: ['callao', 'bellavista', 'la perla'], lat: -12.0566, lng: -77.1181, label: 'Callao, Provincia Constitucional del Callao' },
    { keys: ['surco', 'santiago de surco', 'benavides'], lat: -12.1353, lng: -76.9904, label: 'Santiago de Surco, Lima' },
    { keys: ['los olivos', 'mega plaza', 'independencia'], lat: -11.9911, lng: -77.0706, label: 'Los Olivos, Lima Norte' }
  ];

  // Estado Global de la Aplicación
  const state = {
    currentView: 'home',
    isOnline: navigator.onLine !== false,
    highContrast: false,
    wizard: {
      step: 1,
      locationConfirmed: false,
      lat: null,
      lng: null,
      address: '',
      panoramicPhoto: null,
      panoramicName: '',
      detailPhoto: null,
      detailName: '',
      selectedDamages: new Set(),
      countdownTimer: null,
      countdownValue: 5
    },
    coe: {
      panel: 'hub', hideTarr: true, filterMon: 'all', filterTri: 'all', heat: true, unverified: false,
      sel: { mon: null, tri: null, dep: null },
      assignOpen: false, pickBrig: null,
      department: 'Lima', district: 'top5', routeToken: 0
    },
    reports: loadSavedReports(),
    offlineQueue: loadOfflineQueue()
  };


  // Estado de la consola de brigadistas (cola de decisiones en campo)
  const resc = { selectedId: null, queue: loadRescQueue(), syncing: false, items: [], timers: [], map: null, layer: null, toastTimer: null };

  // Referencias a instancias de Leaflet
  let citizenMap = null;
  let citizenMarker = null;

  // ==========================================================================
  // PERSISTENCIA EN LOCALSTORAGE
  // ==========================================================================
  function loadSavedReports() {
    try {
      const raw = localStorage.getItem(STORAGE_REPORTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      // Ignorar si almacenamiento bloqueado
    }
    return JSON.parse(JSON.stringify(DEFAULT_REPORTS));
  }

  function saveReportsToStorage() {
    try {
      localStorage.setItem(STORAGE_REPORTS_KEY, JSON.stringify(state.reports));
    } catch (e) {
      // Si excede cuota por imágenes grandes, guardar sin base64 pesado
      try {
        const lite = state.reports.map(r => ({ ...r, housePhoto: '', anomalyPhoto: '' }));
        localStorage.setItem(STORAGE_REPORTS_KEY, JSON.stringify(lite));
      } catch (err) {
        // Silencioso
      }
    }
    updateGlobalReportBadges();
  }

  function loadOfflineQueue() {
    try {
      const raw = localStorage.getItem(STORAGE_OFFLINE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function saveOfflineQueue() {
    try {
      localStorage.setItem(STORAGE_OFFLINE_KEY, JSON.stringify(state.offlineQueue));
    } catch (e) {
      // Silencioso
    }
  }

  function updateGlobalReportBadges() {
    const total = state.reports.filter(r => !/^Descartado/.test(r.status)).length;
    const navBadge = document.getElementById('nav-reports-badge');
    const homeLive = document.getElementById('home-live-count');
    if (navBadge) {
      navBadge.textContent = String(total);
      navBadge.setAttribute('aria-label', `${total} emergencia${total === 1 ? '' : 's'} vigente${total === 1 ? '' : 's'}`);
    }
    if (homeLive) homeLive.textContent = `${total} reportes activos`;
  }

  // ==========================================================================
  // SESIÓN INSTITUCIONAL (LOGIN DE RESCATISTAS Y COE)
  // ==========================================================================
  const AUTH_KEY = 'evakuape_auth_v3';
  const CREDENTIALS = {
    resc: { user: '12345678', pass: 'Brigada2026' },
    coe: { user: 'rluna@indeci.gob.pe', pass: 'COE2026' }
  };
  function readAuth() { try { return JSON.parse(sessionStorage.getItem(AUTH_KEY)) || {}; } catch (e) { return {}; } }
  function isAuth(kind) { return Boolean(readAuth()[kind]); }
  function setAuth(kind, value) {
    const a = readAuth(); a[kind] = value;
    try { sessionStorage.setItem(AUTH_KEY, JSON.stringify(a)); } catch (e) { /* sin almacenamiento */ }
  }

  // ==========================================================================
  // NAVEGACIÓN ENTRE PANTALLAS (SPA SIN ABRIR NUEVAS PESTAÑAS)
  // ==========================================================================
  function switchView(viewName, scrollTargetId = null) {
    const validViews = ['home', 'report', 'indeci', 'rescatista', 'login-resc', 'login-coe', 'terminos', 'privacidad', 'geodatos'];
    if (!validViews.includes(viewName)) return;
    // Los entornos institucionales exigen iniciar sesión primero
    if (viewName === 'indeci' && !isAuth('coe')) viewName = 'login-coe';
    if (viewName === 'rescatista' && !isAuth('resc')) viewName = 'login-resc';

    state.currentView = viewName;

    // Mostrar solo la pantalla seleccionada
    validViews.forEach(v => {
      const el = document.getElementById(`view-${v}`);
      if (el) {
        el.classList.toggle('hidden', v !== viewName);
        el.classList.toggle('active', v === viewName);
      }
    });

    // Las opciones del header no mantienen sombreado: solo un destello al pulsarlas
    document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));

    // Cerrar menú sándwich en móvil/tablet si estaba abierto
    closeMobileMenu();

    // Inicializar / refrescar componentes específicos de cada pantalla
    if (viewName === 'report') {
      setTimeout(() => {
        initCitizenMap();
        if (citizenMap) citizenMap.invalidateSize();
      }, 60);
    } else if (viewName === 'indeci') {
      coeEnter();
    } else if (viewName === 'rescatista') {
      renderRescuerConsole();
    }

    if (scrollTargetId && viewName === 'home') {
      const section = document.getElementById(scrollTargetId);
      if (section) {
        section.scrollIntoView({ behavior: 'smooth' });
        return;
      }
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ==========================================================================
  // MENÚ SÁNDWICH RESPONSIVE (3 LÍNEAS)
  // ==========================================================================
  const hamburgerBtn = document.getElementById('hamburger-btn');
  const navDrawer = document.getElementById('primary-nav-drawer');

  function toggleMobileMenu() {
    if (!hamburgerBtn || !navDrawer) return;
    const isOpen = navDrawer.classList.toggle('open');
    hamburgerBtn.classList.toggle('is-open', isOpen);
    hamburgerBtn.setAttribute('aria-expanded', String(isOpen));
    hamburgerBtn.setAttribute('aria-label', isOpen ? 'Cerrar menú de navegación' : 'Abrir menú de navegación');
  }

  function closeMobileMenu() {
    if (!hamburgerBtn || !navDrawer) return;
    navDrawer.classList.remove('open');
    hamburgerBtn.classList.remove('is-open');
    hamburgerBtn.setAttribute('aria-expanded', 'false');
    hamburgerBtn.setAttribute('aria-label', 'Abrir menú de navegación');
  }

  if (hamburgerBtn) {
    hamburgerBtn.addEventListener('click', toggleMobileMenu);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMobileMenu();
      const mapWrapper = document.getElementById('report-map-wrapper');
      if (mapWrapper && mapWrapper.classList.contains('is-maximized')) {
        toggleCitizenMapSize(false);
      }
    }
  });

  // Delegación global de navegación entre vistas
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-view-target]');
    if (trigger) {
      e.preventDefault();
      if (trigger.classList.contains('nav-link')) {
        trigger.classList.add('flash');
        setTimeout(() => trigger.classList.remove('flash'), 450);
        if (e.detail > 0) trigger.blur(); // clic con mouse/táctil: no deja foco visible
      }
      const targetView = trigger.getAttribute('data-view-target');
      const scrollId = trigger.getAttribute('data-scroll');
      switchView(targetView, scrollId);
    }
  });

  // Botones principales de la Landing Page (Hero Figma Split)
  document.getElementById('btn-start-emergency')?.addEventListener('click', () => {
    resetWizardForNewReport();
    switchView('report');
  });

  document.getElementById('btn-go-indeci')?.addEventListener('click', () => {
    switchView('indeci');
  });

  document.getElementById('btn-go-rescuer')?.addEventListener('click', () => {
    switchView('rescatista');
  });

  // ==========================================================================
  // CONTROLES DE CABECERA: MODO ALTO CONTRASTE Y SIMULACIÓN DE RED
  // ==========================================================================
  const btnHighContrast = document.getElementById('btn-high-contrast');

  function toggleHighContrast() {
    state.highContrast = !state.highContrast;
    document.body.classList.toggle('high-contrast', state.highContrast);
    if (btnHighContrast) btnHighContrast.setAttribute('aria-pressed', String(state.highContrast));
  }

  btnHighContrast?.addEventListener('click', toggleHighContrast);

  const btnToggleNetwork = document.getElementById('btn-toggle-network');
  const networkLabel = document.getElementById('network-label');
  const citizenOfflineBanner = document.getElementById('citizen-offline-banner');

  function setHomeNet(on) {
    const t = document.getElementById('home-net-title'), x = document.getElementById('home-net-text');
    document.getElementById('home-net-card')?.classList.toggle('offline', !on);
    if (t) t.textContent = on ? 'Red disponible' : 'Sin conexión';
    if (x) x.textContent = on ? 'Puede enviar su reporte.' : 'Su reporte se guardará localmente.';
  }

  let lastNetState = state.isOnline;
  function updateNetworkUI() {
    if (!btnToggleNetwork || !networkLabel) return;
    const reconnected = lastNetState === false && state.isOnline;
    lastNetState = state.isOnline;
    if (state.isOnline) {
      btnToggleNetwork.classList.remove('status-offline');
      btnToggleNetwork.classList.add('status-online');
      btnToggleNetwork.setAttribute('aria-pressed', 'false');
      networkLabel.textContent = 'Red Activa';
      setHomeNet(true);
      citizenOfflineBanner?.classList.add('hidden');
      const synced = syncOfflineReportsIfNeeded();
      if (reconnected && !synced) showSyncToast('Conexión restablecida. No hay reportes pendientes por sincronizar.');
      rescOnNetwork(true);
    } else {
      btnToggleNetwork.classList.remove('status-online');
      btnToggleNetwork.classList.add('status-offline');
      btnToggleNetwork.setAttribute('aria-pressed', 'true');
      networkLabel.textContent = 'Sin Red (Offline)';
      setHomeNet(false);
      citizenOfflineBanner?.classList.remove('hidden');
      rescOnNetwork(false);
    }
  }

  btnToggleNetwork?.addEventListener('click', () => {
    if (!state.isOnline && navigator.onLine === false) { showSyncToast('Tu dispositivo no tiene conexión a internet.'); return; }
    state.isOnline = !state.isOnline;
    updateNetworkUI();
  });
  // Detección real de la red del dispositivo
  window.addEventListener('online', () => { state.isOnline = true; updateNetworkUI(); });
  window.addEventListener('offline', () => { state.isOnline = false; updateNetworkUI(); });

  let syncToastTimer = null;
  function showSyncToast(msg) {
    const t = document.getElementById('sync-toast'); if (!t) return;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(syncToastTimer);
    syncToastTimer = setTimeout(() => t.classList.add('hidden'), 6000);
  }

  function syncOfflineReportsIfNeeded() {
    if (state.offlineQueue.length === 0) {
      renderOfflineQueuePanel();
      return 0;
    }
    const itemsToSync = [...state.offlineQueue];
    state.offlineQueue = [];
    saveOfflineQueue();

    itemsToSync.forEach(rep => {
      rep.timestamp = 'Sincronizado ahora';
      state.reports.unshift(rep);
      coeLog(rep, 'Reporte recibido · ' + shortDamage((rep.damages && rep.damages[0]) || ''));
      coeNotifyNew(rep);
    });
    state.reports.sort((a, b) => b.score - a.score);
    saveReportsToStorage();
    renderOfflineQueuePanel();
    if (state.currentView === 'indeci') coeRender();
    const n = itemsToSync.length;
    showSyncToast(`${n} reporte${n > 1 ? 's' : ''} sincronizado${n > 1 ? 's' : ''} con Defensa Civil.`);
    return n;
  }

  function renderOfflineQueuePanel() {
    const panel = document.getElementById('offline-queue-panel');
    const countBadge = document.getElementById('offline-queue-count');
    const list = document.getElementById('offline-queue-list');
    if (!panel || !countBadge || !list) return;

    if (state.offlineQueue.length === 0) {
      panel.classList.add('hidden');
      return;
    }

    panel.classList.remove('hidden');
    countBadge.textContent = `${state.offlineQueue.length} pendiente(s)`;
    list.innerHTML = state.offlineQueue
      .map(item => `<li><strong>${shortId(item.id)}</strong> — ${item.address} (${item.damages.join(', ')})</li>`)
      .join('');
  }

  // ==========================================================================
  // PASO 1: MAPA REAL INTERACTIVO (MAXIMIZAR/MINIMIZAR, BÚSQUEDA, UBICACIÓN)
  // ==========================================================================
  function initCitizenMap() {
    const container = document.getElementById('citizen-leaflet-map');
    if (!container || typeof L === 'undefined') return;

    if (!citizenMap) {
      citizenMap = L.map('citizen-leaflet-map', {
        center: [-12.0464, -77.0428],
        zoom: 13
      });

      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(citizenMap);

      // Permitir hacer clic en cualquier punto del mapa para fijar la vivienda
      citizenMap.on('click', (e) => {
        const { lat, lng } = e.latlng;
        setCitizenLocation(lat, lng, null, true);
      });
    }
  }

  function setCitizenLocation(lat, lng, explicitAddress = null, shouldReverseGeocode = false) {
    state.wizard.lat = Number(lat.toFixed(5));
    state.wizard.lng = Number(lng.toFixed(5));
    state.wizard.locationConfirmed = true;

    if (citizenMap && typeof L !== 'undefined') {
      if (!citizenMarker) {
        citizenMarker = L.marker([state.wizard.lat, state.wizard.lng], { draggable: true }).addTo(citizenMap);
        citizenMarker.on('dragend', () => {
          const pos = citizenMarker.getLatLng();
          setCitizenLocation(pos.lat, pos.lng, null, true);
        });
      } else {
        citizenMarker.setLatLng([state.wizard.lat, state.wizard.lng]);
      }
      citizenMap.flyTo([state.wizard.lat, state.wizard.lng], Math.max(citizenMap.getZoom(), 15), {
        duration: 0.7
      });
    }

    const baseLabel = explicitAddress || `Ubicación marcada (${state.wizard.lat}, ${state.wizard.lng})`;
    state.wizard.address = baseLabel;
    updateStep1LocationUI();

    if (citizenMarker) {
      citizenMarker.bindPopup(`<strong>Vivienda reportada</strong><br>${state.wizard.address}`).openPopup();
    }

    // Geocodificación inversa en segundo plano si se marcó manualmente en el mapa
    if (shouldReverseGeocode && state.isOnline) {
      fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${state.wizard.lat}&lon=${state.wizard.lng}`)
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (data && data.display_name) {
            const parts = data.display_name.split(',').slice(0, 3).join(',').trim();
            state.wizard.address = parts;
            updateStep1LocationUI();
            if (citizenMarker) {
              citizenMarker.setPopupContent(`<strong>Vivienda reportada</strong><br>${state.wizard.address}`);
            }
          }
        })
        .catch(() => {
          // Mantener coordenadas confirmadas si no hay respuesta
        });
    }
  }

  function updateStep1LocationUI() {
    const statusBox = document.getElementById('location-status-box');
    const badge = document.getElementById('location-badge');
    const addrText = document.getElementById('selected-address-text');
    const coordsText = document.getElementById('selected-coords-text');
    const btnToStep2 = document.getElementById('btn-to-step-2');

    if (state.wizard.locationConfirmed) {
      statusBox?.classList.add('confirmed');
      if (badge) {
        badge.className = 'badge badge-green';
        badge.textContent = 'UBICACIÓN CONFIRMADA';
      }
      if (addrText) addrText.textContent = state.wizard.address;
      if (coordsText) coordsText.textContent = `Lat: ${state.wizard.lat} , Lng: ${state.wizard.lng}`;
      if (btnToStep2) btnToStep2.disabled = false;
    } else {
      statusBox?.classList.remove('confirmed');
      if (badge) {
        badge.className = 'badge badge-amber';
        badge.textContent = 'UBICACIÓN PENDIENTE';
      }
      if (addrText) {
        addrText.textContent = 'Aún no has seleccionado una ubicación. Busca una dirección, haz clic en el mapa o pulsa "Usar mi ubicación".';
      }
      if (coordsText) coordsText.textContent = 'Lat: -- , Lng: --';
      if (btnToStep2) btnToStep2.disabled = true;
    }
  }

  // Búsqueda de direcciones dentro del mapa
  const mapSearchForm = document.getElementById('map-search-form');
  const mapAddressInput = document.getElementById('map-address-input');

  mapSearchForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = (mapAddressInput?.value || '').trim();
    if (!query) return;

    const addrText = document.getElementById('selected-address-text');
    if (addrText) addrText.textContent = `Buscando "${query}" en el mapa...`;

    // 1. Intentar búsqueda real en OpenStreetMap Nominatim
    if (state.isOnline) {
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=pe&q=${encodeURIComponent(query)}`;
        const response = await fetch(url);
        if (response.ok) {
          const results = await response.json();
          if (Array.isArray(results) && results.length > 0) {
            const hit = results[0];
            const cleanName = hit.display_name.split(',').slice(0, 3).join(',').trim();
            setCitizenLocation(parseFloat(hit.lat), parseFloat(hit.lon), cleanName, false);
            return;
          }
        }
      } catch (err) {
        // Continuar al respaldo local
      }
    }

    // 2. Respaldo inteligente local para distritos y vías del Perú
    const normalized = query.toLowerCase();
    const match = PERU_PLACES_FALLBACK.find(p => p.keys.some(k => normalized.includes(k)));
    if (match) {
      setCitizenLocation(match.lat, match.lng, `${query} (${match.label})`, false);
    } else {
      // Centrar en Lima con la dirección ingresada por el usuario
      setCitizenLocation(-12.0553, -77.0365, `${query}, Lima - Perú`, false);
    }
  });

  // Botón "Usar mi ubicación" (Geolocalización real del navegador)
  document.getElementById('btn-use-my-location')?.addEventListener('click', () => {
    const addrText = document.getElementById('selected-address-text');
    if (addrText) addrText.textContent = 'Detectando tu ubicación actual mediante GPS...';

    if (!navigator.geolocation) {
      setCitizenLocation(-12.0464, -77.0428, 'Ubicación detectada · Lima Metropolitana', false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCitizenLocation(position.coords.latitude, position.coords.longitude, null, true);
      },
      () => {
        // Si el navegador bloquea permisos GPS en entorno local, fijar punto de referencia en Lima para no bloquear al usuario
        setCitizenLocation(-12.0464, -77.0428, 'Ubicación GPS referencial · Cercado de Lima', false);
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  });

  // Botones rápidos de zonas de referencia
  document.querySelectorAll('.preset-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const lat = parseFloat(chip.getAttribute('data-lat'));
      const lng = parseFloat(chip.getAttribute('data-lng'));
      const label = chip.getAttribute('data-label');
      setCitizenLocation(lat, lng, label, false);
    });
  });

  // Botón Maximizar / Minimizar Mapa
  const btnToggleMapSize = document.getElementById('btn-toggle-map-size');
  const mapSizeLabel = document.getElementById('map-size-label');

  function toggleCitizenMapSize(forceState = null) {
    const wrapper = document.getElementById('report-map-wrapper');
    if (!wrapper) return;
    const nextState = forceState !== null ? forceState : !wrapper.classList.contains('is-maximized');
    wrapper.classList.toggle('is-maximized', nextState);
    if (btnToggleMapSize) btnToggleMapSize.setAttribute('aria-pressed', String(nextState));
    if (mapSizeLabel) mapSizeLabel.textContent = nextState ? 'Minimizar Mapa' : 'Maximizar Mapa';

    setTimeout(() => {
      if (citizenMap) citizenMap.invalidateSize();
    }, 100);
  }

  btnToggleMapSize?.addEventListener('click', () => toggleCitizenMapSize());

  // Navegación Paso 1 -> Paso 2 (Bloqueada si no hay ubicación confirmada)
  document.getElementById('btn-to-step-2')?.addEventListener('click', () => {
    if (!state.wizard.locationConfirmed) return;
    toggleCitizenMapSize(false);
    goToWizardStep(2);
  });

  // ==========================================================================
  // PASO 2: CARGA OBLIGATORIA DE IMÁGENES DE VIVIENDA Y ANOMALÍA
  // ==========================================================================
  function createSamplePhotoDataUrl(type) {
    return type === 'house' ? 'imagenes/imagen_casa_demo.jpg' : 'imagenes/imagen_grieta_demo.jpg';
  }

  // Reduce el tamaño de las fotos subidas para poder guardarlas en el navegador
  function readImageFile(file, done) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 900 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        done(c.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = () => done(reader.result);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function handlePhotoSelected(targetType, dataUrl, fileName) {
    if (targetType === 'house') {
      state.wizard.panoramicPhoto = dataUrl;
      state.wizard.panoramicName = fileName;
      document.getElementById('panoramic-guide-overlay')?.classList.add('hidden');
      const preview = document.getElementById('panoramic-preview-area');
      if (preview) {
        preview.classList.remove('hidden');
        preview.innerHTML = `<img src="${dataUrl}" alt="Vista previa de vivienda reportada" /><span class="photo-filename">Archivo cargado: ${esc(fileName)}</span>`;
      }
      document.getElementById('card-upload-house')?.classList.add('completed');
      const tag = document.getElementById('house-photo-status');
      if (tag) {
        tag.className = 'upload-state-tag done';
        tag.textContent = 'Cargada';
      }
    } else {
      state.wizard.detailPhoto = dataUrl;
      state.wizard.detailName = fileName;
      document.getElementById('detail-guide-overlay')?.classList.add('hidden');
      const preview = document.getElementById('detail-preview-area');
      if (preview) {
        preview.classList.remove('hidden');
        preview.innerHTML = `<img src="${dataUrl}" alt="Vista previa de anomalía observada" /><span class="photo-filename">Archivo cargado: ${esc(fileName)}</span>`;
      }
      document.getElementById('card-upload-anomaly')?.classList.add('completed');
      const tag = document.getElementById('anomaly-photo-status');
      if (tag) {
        tag.className = 'upload-state-tag done';
        tag.textContent = 'Cargada';
      }
    }

    validateStep2Completion();
  }

  function validateStep2Completion() {
    const houseLoaded = Boolean(state.wizard.panoramicPhoto);
    const detailLoaded = Boolean(state.wizard.detailPhoto);
    const btnToStep3 = document.getElementById('btn-to-step-3');
    const notice = document.getElementById('step2-requirement-msg');

    if (btnToStep3) btnToStep3.disabled = !houseLoaded;
    if (notice) {
      notice.classList.toggle('ready', houseLoaded);
      notice.textContent = !houseLoaded
        ? 'Sube la foto de la vivienda (obligatoria) para habilitar el Paso 3. La foto de la anomalía es opcional.'
        : detailLoaded
          ? 'Ambas imágenes están listas. Ya puedes continuar al Paso 3.'
          : 'Foto de la vivienda lista. La foto de la anomalía es opcional: puedes continuar sin ella, aunque ayuda a evaluar mejor el daño.';
    }
  }

  document.getElementById('input-panoramic-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    readImageFile(file, url => handlePhotoSelected('house', url, file.name));
  });

  document.getElementById('input-detail-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    readImageFile(file, url => handlePhotoSelected('anomaly', url, file.name));
  });

  document.getElementById('btn-sample-panoramic')?.addEventListener('click', () => {
    handlePhotoSelected('house', createSamplePhotoDataUrl('house'), 'fachada_vivienda.jpg');
  });

  document.getElementById('btn-sample-detail')?.addEventListener('click', () => {
    handlePhotoSelected('anomaly', createSamplePhotoDataUrl('anomaly'), 'detalle_anomalia.jpg');
  });

  document.getElementById('btn-back-to-1')?.addEventListener('click', () => goToWizardStep(1));
  document.getElementById('btn-to-step-3')?.addEventListener('click', () => {
    if (!state.wizard.panoramicPhoto) return;
    goToWizardStep(3);
  });

  // ==========================================================================
  // PASO 3: SELECCIÓN DE TIPOS DE DAÑOS OBSERVADOS Y ENVÍO
  // ==========================================================================
  const DAMAGE_LABELS = {
    x_crack: 'Grieta en forma de "X"',
    exposed_rebar: 'Fierros internos expuestos',
    coin_width: 'Fisura > moneda de S/ 1',
    plaster_only: 'Solo caída de tarrajeo'
  };

  const damageCards = document.querySelectorAll('.damage-card');

  damageCards.forEach(card => {
    card.addEventListener('click', () => {
      const code = card.getAttribute('data-damage');
      if (!code) return;

      if (code === 'plaster_only') {
        const selectingPlaster = !state.wizard.selectedDamages.has('plaster_only');
        state.wizard.selectedDamages.clear();
        if (selectingPlaster) {
          state.wizard.selectedDamages.add('plaster_only');
        }
      } else {
        state.wizard.selectedDamages.delete('plaster_only');
        if (state.wizard.selectedDamages.has(code)) {
          state.wizard.selectedDamages.delete(code);
        } else {
          state.wizard.selectedDamages.add(code);
        }
      }

      syncDamageCardsUI();
    });
  });

  function estimateSeverity(sel) {
    const critical = sel.includes('x_crack') || sel.includes('exposed_rebar');
    if (critical) return { severity: 'critical', score: sel.includes('x_crack') && sel.includes('exposed_rebar') ? 98 : 92 };
    if (sel.includes('coin_width')) return { severity: 'moderate', score: 68 };
    return { severity: 'aesthetic', score: 15 };
  }

  function updateLivePriority() {
    const box = document.getElementById('live-priority'); if (!box) return;
    const sel = Array.from(state.wizard.selectedDamages);
    if (!sel.length) {
      box.className = 'live-priority none';
      box.innerHTML = '<strong>Prioridad estimada</strong><span>Selecciona los daños que observas para calcularla.</span>';
      return;
    }
    const r = estimateSeverity(sel), si = SEV_INFO[r.severity], parts = si.label.split(' · ');
    box.className = 'live-priority ' + si.cls;
    box.innerHTML = `<strong>Prioridad estimada: ${parts[0].toUpperCase()}</strong><span>${parts[1]} · Puntaje ${r.score}/100</span><div class="lp-bar" aria-hidden="true"><i style="width:${r.score}%"></i></div>`;
  }

  function syncDamageCardsUI() {
    updateLivePriority();
    const plasterSelected = state.wizard.selectedDamages.has('plaster_only');

    damageCards.forEach(card => {
      const code = card.getAttribute('data-damage');
      const isSelected = state.wizard.selectedDamages.has(code);
      card.classList.toggle('selected', isSelected);
      card.setAttribute('aria-pressed', String(isSelected));
      card.disabled = plasterSelected && code !== 'plaster_only';
    });

    const hasSelection = state.wizard.selectedDamages.size > 0;
    const btnSubmit = document.getElementById('btn-submit-report');
    const summaryBox = document.getElementById('summary-dynamic-text');

    if (btnSubmit) btnSubmit.disabled = !hasSelection;

    if (summaryBox) {
      if (!hasSelection) {
        summaryBox.innerHTML = 'Selecciona al menos un tipo de daño observado arriba para habilitar el envío.';
      } else {
        const names = Array.from(state.wizard.selectedDamages).map(k => DAMAGE_LABELS[k]);
        summaryBox.innerHTML = `
          <strong>Ubicación:</strong> ${state.wizard.address} (${state.wizard.lat}, ${state.wizard.lng})<br/>
          <strong>Evidencias adjuntas:</strong> ${state.wizard.panoramicName} y ${state.wizard.detailName}<br/>
          <strong>Daños seleccionados:</strong> ${names.join(' · ')}
        `;
      }
    }
  }

  document.getElementById('btn-back-to-2')?.addEventListener('click', () => goToWizardStep(2));

  function goToWizardStep(stepNumber) {
    state.wizard.step = stepNumber;

    [1, 2, 3].forEach(num => {
      const panel = document.getElementById(`wizard-step-${num}`);
      const pill = document.getElementById(`step-indicator-${num}`);
      if (panel) panel.classList.toggle('active', num === stepNumber);
      if (pill) {
        pill.classList.toggle('active', num === stepNumber);
        pill.classList.toggle('completed', num < stepNumber);
      }
    });

    if (stepNumber === 1 && citizenMap) {
      setTimeout(() => citizenMap.invalidateSize(), 60);
    }
  }

  function resetWizardForNewReport() {
    state.wizard.step = 1;
    state.wizard.locationConfirmed = false;
    state.wizard.lat = null;
    state.wizard.lng = null;
    state.wizard.address = '';
    state.wizard.panoramicPhoto = null;
    state.wizard.panoramicName = '';
    state.wizard.detailPhoto = null;
    state.wizard.detailName = '';
    state.wizard.selectedDamages.clear();

    if (citizenMarker && citizenMap) {
      citizenMap.removeLayer(citizenMarker);
      citizenMarker = null;
    }

    // Restablecer Paso 2
    document.getElementById('panoramic-guide-overlay')?.classList.remove('hidden');
    document.getElementById('detail-guide-overlay')?.classList.remove('hidden');
    document.getElementById('panoramic-preview-area')?.classList.add('hidden');
    document.getElementById('detail-preview-area')?.classList.add('hidden');
    document.getElementById('card-upload-house')?.classList.remove('completed');
    document.getElementById('card-upload-anomaly')?.classList.remove('completed');

    const hTag = document.getElementById('house-photo-status');
    const aTag = document.getElementById('anomaly-photo-status');
    if (hTag) { hTag.className = 'upload-state-tag pending'; hTag.textContent = 'Obligatoria'; }
    if (aTag) { aTag.className = 'upload-state-tag pending'; aTag.textContent = 'Opcional'; }

    const inputPan = document.getElementById('input-panoramic-file');
    const inputDet = document.getElementById('input-detail-file');
    if (inputPan) inputPan.value = '';
    if (inputDet) inputDet.value = '';

    updateStep1LocationUI();
    validateStep2Completion();
    syncDamageCardsUI();
    goToWizardStep(1);
  }

  // ==========================================================================
  // TEMPORIZADOR DE 5 SEGUNDOS Y GUARDADO PARA DEFENSA CIVIL / BRIGADISTAS
  // ==========================================================================
  const modalCountdown = document.getElementById('modal-countdown');
  const countdownNumber = document.getElementById('countdown-number');

  function setCdPhoto(id, src) {
    const img = document.getElementById(id); if (!img) return;
    const fig = img.parentElement;
    fig.classList.toggle('no-photo', !src);
    if (src) { img.src = src; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  }

  document.getElementById('btn-submit-report')?.addEventListener('click', () => {
    if (state.wizard.selectedDamages.size === 0) return;

    const dmg = Array.from(state.wizard.selectedDamages).map(k => DAMAGE_LABELS[k]);
    document.getElementById('cd-house').src = state.wizard.panoramicPhoto;
    setCdPhoto('cd-anomaly', state.wizard.detailPhoto);
    document.getElementById('cd-summary').innerHTML = dmg.map(d => `<div>&#10003; ${d}</div>`).join('') +
      `<small>GPS: ${state.wizard.lat}, ${state.wizard.lng}</small>`;
    state.wizard.countdownValue = 5;
    if (countdownNumber) countdownNumber.textContent = '5';
    modalCountdown?.classList.remove('hidden');

    clearInterval(state.wizard.countdownTimer);
    state.wizard.countdownTimer = setInterval(() => {
      state.wizard.countdownValue -= 1;
      if (countdownNumber) countdownNumber.textContent = String(state.wizard.countdownValue);
      if (state.wizard.countdownValue <= 0) {
        clearInterval(state.wizard.countdownTimer);
        modalCountdown?.classList.add('hidden');
        finalizeAndPersistCitizenReport();
      }
    }, 1000);
  });

  document.getElementById('btn-cancel-countdown')?.addEventListener('click', () => {
    clearInterval(state.wizard.countdownTimer);
    modalCountdown?.classList.add('hidden');
  });

  function showOfflineLoader(done) {
    const m = document.getElementById('modal-offline-loader');
    if (!m) { done(); return; }
    m.classList.remove('is-done'); m.classList.remove('hidden');
    setText('offline-loader-title', 'Guardando reporte en tu dispositivo…');
    setText('offline-loader-text', 'Sin conexión: tus datos se guardan de forma segura.');
    setTimeout(() => {
      m.classList.add('is-done');
      setText('offline-loader-title', '¡Reporte guardado localmente!');
      setText('offline-loader-text', 'Se enviará automáticamente cuando recuperes la conexión.');
      setTimeout(() => { m.classList.add('hidden'); done(); }, 1500);
    }, 1700);
  }

  function newReportId() {
    let id;
    do { id = `EVK-${Math.floor(1050 + Math.random() * 8900)}`; }
    while (state.reports.some(r => r.id === id) || state.offlineQueue.some(r => r.id === id));
    return id;
  }

  function finalizeAndPersistCitizenReport() {
    const selected = Array.from(state.wizard.selectedDamages);
    const { severity, score } = estimateSeverity(selected);

    const loc = locateDistrict(state.wizard.lat || -12.0464, state.wizard.lng || -77.0428);
    const newReport = {
      id: newReportId(),
      district: loc.district,
      department: loc.department,
      createdAt: Date.now(),
      address: state.wizard.address,
      lat: state.wizard.lat || -12.0464,
      lng: state.wizard.lng || -77.0428,
      score,
      severity,
      status: 'Pendiente de triaje',
      damages: selected.map(k => DAMAGE_LABELS[k]),
      timestamp: 'Recién enviado',
      housePhoto: state.wizard.panoramicPhoto || '',
      anomalyPhoto: state.wizard.detailPhoto || '',
      hasHouse: Boolean(state.wizard.panoramicPhoto),
      hasDetail: Boolean(state.wizard.detailPhoto),
      source: 'Reporte Web Ciudadano'
    };

    if (state.isOnline) {
      state.reports.unshift(newReport);
      state.reports.sort((a, b) => b.score - a.score);
      saveReportsToStorage();
      coeLog(newReport, 'Reporte recibido · ' + shortDamage(newReport.damages[0] || ''));
      coeNotifyNew(newReport);
    } else {
      state.offlineQueue.push(newReport);
      saveOfflineQueue();
      renderOfflineQueuePanel();
      showOfflineLoader(() => showFinalFeedbackModal(newReport));
      return;
    }

    showFinalFeedbackModal(newReport);
  }

  function showFinalFeedbackModal(report) {
    const modal = document.getElementById('modal-feedback');
    const surface = document.getElementById('feedback-modal-surface');
    if (!modal || !surface) return;

    const isDanger = report.severity === 'critical' || report.severity === 'moderate';
    surface.classList.toggle('feedback-danger', isDanger);
    surface.classList.toggle('feedback-safe', !isDanger);

    document.getElementById('feedback-icon-wrap').innerHTML = isDanger
      ? '<svg width="56" height="56" viewBox="0 0 24 24" fill="none"><path d="M12 3L22 20H2L12 3Z" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 10V14M12 17H12.01" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>'
      : '<svg width="48" height="48" viewBox="0 0 24 24" fill="none"><path d="M6 12.5L10.5 17L18 8" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    document.getElementById('feedback-title').innerHTML = isDanger ? 'Riesgo Inminente<br>¡NO REINGRESE!' : 'Daño Superficial';
    document.getElementById('feedback-instruction').textContent = isDanger
      ? 'Aléjese de la vivienda y diríjase a una zona segura.'
      : 'Selección reportada: solo cayó el tarrajeo.';

    const saved = state.isOnline
      ? (isDanger ? 'Pendiente de triaje en el COE.' : 'Pendiente de evaluación especializada.')
      : 'Guardado localmente. Se enviará a Defensa Civil al volver la conexión.';
    const received = `<div class="fb-received ${isDanger ? 'blue' : 'green'}"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 12.5L10 17.5L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><div><strong>Reporte recibido · ${shortId(report.id)}</strong><span>${saved}</span></div></div>`;
    const btn = `<button type="button" id="btn-feedback-home" class="fb-btn ${isDanger ? 'red' : 'green'}">${isDanger ? 'ENTENDIDO / SALIR' : 'ENTENDIDO / VOLVER AL INICIO'}</button>`;

    let body;
    if (isDanger) {
      body = `<div class="fb-two"><div><h3>Señales reportadas</h3><ul class="fb-signs">${report.damages.map(d => `<li>&#10003; ${d}</li>`).join('')}</ul><p>Evaluación visual preliminar. Requiere verificación por personal especializado.</p></div>
        <div class="fb-photos">${photoFig(report.housePhoto, 'Foto panorámica', 'Panorámica', report.hasHouse)}${photoFig(report.anomalyPhoto, 'Foto de detalle', 'Detalle', report.hasDetail)}</div></div>${received}${btn}`;
    } else {
      body = `<h3>Evaluación visual preliminar</h3><p>Esta evaluación no certifica la seguridad de la vivienda. Un especialista debe verificar el daño.</p>
        <div class="fb-warn"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 3L22 20H2L12 3Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10V14M12 17H12.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg><div><strong>No reingrese si hay señales de peligro</strong><span>Grietas nuevas, inclinación, ruidos o caída de materiales: aléjese y reporte el riesgo.</span></div></div>${received}${btn}`;
    }
    document.getElementById('feedback-content').innerHTML = body;
    modal.scrollTop = 0;
    modal.classList.remove('hidden');
  }

  // Botón del resultado (se crea dinámicamente): vuelve a la página principal
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#btn-feedback-home')) return;
    document.getElementById('modal-feedback')?.classList.add('hidden');
    resetWizardForNewReport();
    switchView('home');
  });


  // ==========================================================================
  // PANTALLA 3: DASHBOARD CENTRAL DEFENSA CIVIL (COE - INDECI)
  // ==========================================================================
  ['resc', 'coe'].forEach(kind => {
    document.getElementById(`form-login-${kind}`)?.addEventListener('submit', (e) => {
      e.preventDefault();
      const user = document.getElementById(`login-${kind}-user`).value.trim();
      const pass = document.getElementById(`login-${kind}-pass`).value;
      const err = document.getElementById(`login-${kind}-error`);
      if (!user || !pass) {
        err.textContent = 'Ingrese su usuario y contraseña.'; err.classList.remove('hidden'); return;
      }
      if (user.toLowerCase() === CREDENTIALS[kind].user && pass === CREDENTIALS[kind].pass) {
        err.classList.add('hidden'); setAuth(kind, true); e.target.reset();
        switchView(kind === 'coe' ? 'indeci' : 'rescatista');
      } else {
        err.textContent = 'Credenciales inválidas. Verifique los datos e intente nuevamente.'; err.classList.remove('hidden');
      }
    });
  });

  document.addEventListener('click', (e) => {
    const lg = e.target.closest('[data-legal-go]');
    if (lg) {
      const sec = document.getElementById(lg.getAttribute('data-legal-go'));
      if (sec) { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); sec.setAttribute('tabindex', '-1'); sec.focus({ preventScroll: true }); }
      return;
    }
    const eye = e.target.closest('[data-toggle-pass]');
    if (eye) {
      const input = document.getElementById(eye.getAttribute('data-toggle-pass'));
      if (input) input.type = input.type === 'password' ? 'text' : 'password';
      return;
    }
    const out = e.target.closest('[data-logout]');
    if (out) {
      const kind = out.getAttribute('data-logout');
      if (kind === 'coe') { try { sessionStorage.removeItem(COE_SESSION_KEY); } catch (err) { /* ignorar */ } }
      setAuth(kind, false); switchView('home');
    }
  });


  // ==========================================================================
  // PANEL COE · INDECI: Monitoreo, Triaje, Despliegue, Métricas y Sesión
  // ==========================================================================
  const COE_PANELS = ['hub', 'monitoreo', 'triaje', 'despliegue', 'metricas', 'sesion'];
  const COE_LOG_KEY = 'evakuape_coe_log_v7';
  const COE_SESSION_KEY = 'evakuape_coe_session_v7';
  const SEV_ORDER = { critical: 0, moderate: 1, aesthetic: 2 };
  const SEV_COLOR = { critical: '#D32F2F', moderate: '#0056B3', aesthetic: '#2E7D32' };
  const SEV_SCORE = { critical: 92, moderate: 68, aesthetic: 15 };
  const BRIGADES = [
    { id: 3, name: 'Brigada de Rescate Nro 3', members: 6, lat: -12.0553, lng: -77.0451, lead: 'Cap. Ana Torres', channel: 3 },
    { id: 5, name: 'Brigada de Rescate Nro 5', members: 4, lat: -12.0905, lng: -77.0345, lead: 'Cap. Luis Paredes', channel: 5 },
    { id: 1, name: 'Brigada de Rescate Nro 1', members: 5, lat: -12.0420, lng: -77.0630, lead: 'Cap. Rosa Medina', channel: 1 }
  ];
  // Centros aproximados de distritos para ubicar cada reporte por coordenadas
  const PERU = window.PERU_GEO || { 'Lima': { capital: [-12.0464, -77.0428], distritos: { 'Cercado de Lima': [-12.0464, -77.0428] } } };
  const DEPARTMENTS = Object.keys(PERU);
  const GEO = [];
  DEPARTMENTS.forEach(dep => Object.keys(PERU[dep].distritos).forEach(d => GEO.push({ dep, d, lat: PERU[dep].distritos[d][0], lng: PERU[dep].distritos[d][1] })));
  const depLabel = dep => dep === 'Callao' ? 'Callao (Prov. Constitucional)' : dep;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $e = id => document.getElementById(id);
  const setText = (id, t) => { const n = $e(id); if (n) n.textContent = t; };
  const fmtTime = ms => new Date(ms).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtKm = km => km.toFixed(1).replace('.', ',') + ' km';
  const isDiscarded = r => /^Descartado/.test(r.status);
  const repTime = r => r.confirmedAt || r.createdAt || 0;
  const sortBySev = (a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || repTime(b) - repTime(a);
  const brigOf = r => BRIGADES.find(b => b.id === r.brigade);

  function haversineKm(la1, lo1, la2, lo2) {
    const R = 6371, rad = x => x * Math.PI / 180;
    const a = Math.sin(rad(la2 - la1) / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  function locateDistrict(lat, lng) {
    let best = null, bd = Infinity;
    GEO.forEach(g => { const d = haversineKm(lat, lng, g.lat, g.lng); if (d < bd) { bd = d; best = g; } });
    if (best && bd <= 20) return { district: best.d, department: best.dep };
    // Lejos de los distritos registrados: se asigna el departamento de la capital más cercana
    let dep = 'Lima', dd = Infinity;
    DEPARTMENTS.forEach(k => { const c = PERU[k].capital, d = haversineKm(lat, lng, c[0], c[1]); if (d < dd) { dd = d; dep = k; } });
    return { district: 'Otros distritos', department: dep };
  }

  // ---------- Registro de actividad y logs de sesión ----------
  function loadCoeLog() { try { return JSON.parse(localStorage.getItem(COE_LOG_KEY)) || []; } catch (e) { return []; } }
  const coeLogData = loadCoeLog();
  function coeSession() { try { return JSON.parse(sessionStorage.getItem(COE_SESSION_KEY)); } catch (e) { return null; } }
  function touchCoeSession() {
    const s = coeSession(); if (!s) return;
    s.last = Date.now();
    try { sessionStorage.setItem(COE_SESSION_KEY, JSON.stringify(s)); } catch (e) { /* sin almacenamiento */ }
  }
  function pushLog(entry) {
    coeLogData.unshift(Object.assign({ t: Date.now() }, entry));
    if (coeLogData.length > 300) coeLogData.length = 300;
    try { localStorage.setItem(COE_LOG_KEY, JSON.stringify(coeLogData)); } catch (e) { /* sin almacenamiento */ }
    touchCoeSession();
  }
  function coeLog(rep, text, tag) { pushLog({ type: 'activity', id: rep.id, sev: rep.severity, text, tag: tag || '' }); }
  function coeLogSession(title, sub, always) { pushLog({ type: 'session', title, sub, always: Boolean(always) }); }
  function coeStartSession() {
    const now = Date.now();
    try { sessionStorage.setItem(COE_SESSION_KEY, JSON.stringify({ start: now, last: now })); } catch (e) { /* sin almacenamiento */ }
    pushLog({ type: 'session', t: now, title: 'Inicio de sesión', sub: 'Entorno COE · INDECI' });
    pushLog({ type: 'session', t: now + 1000, title: 'Sesión verificada', sub: 'Acceso institucional' });
  }

  // ---------- Navegación interna del COE ----------
  function coeGo(panel) {
    if (!COE_PANELS.includes(panel)) panel = 'hub';
    state.coe.panel = panel;
    COE_PANELS.forEach(p => $e('coe-p-' + p)?.classList.toggle('hidden', p !== panel));
    document.querySelectorAll('#coe-nav [data-coe-go]').forEach(b => {
      const on = b.getAttribute('data-coe-go') === panel;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    coeCloseMenu();
    window.scrollTo({ top: 0, behavior: 'auto' });
    coeRender(panel);
  }
  function coeEnter() { if (!coeSession()) coeStartSession(); coeGo('hub'); coeUnseenAlert(); }
  function coeRender(panel) {
    panel = panel || state.coe.panel;
    ({ hub: renderCoeHub, monitoreo: renderMonitoreo, triaje: renderTriaje, despliegue: renderDespliegue, metricas: renderMetricas, sesion: renderSesion }[panel] || renderCoeHub)();
  }
  function coeCloseMenu() { $e('coe-nav')?.classList.remove('open'); $e('coe-burger')?.setAttribute('aria-expanded', 'false'); }

  // ---------- Utilidades de mapa ----------
  function makeCoeMap(id) {
    const map = L.map(id, { zoomControl: false, center: [-12.06, -77.03], zoom: 12 });
    L.control.zoom({ position: 'topright' }).addTo(map);
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri' }).addTo(map);
    const calles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
    L.control.layers({ 'Satélite': sat, 'Calles': calles }, null, { position: 'bottomright' }).addTo(map);
    const lbl = L.control({ position: 'bottomleft' });
    lbl.onAdd = () => { const d = L.DomUtil.create('div', 'resc-gps-label'); d.textContent = 'VISTA SATELITAL'; return d; };
    lbl.addTo(map);
    return map;
  }
  function pinHtml(r, sel, unv) {
    return `<span class="resc-pin ${SEV_INFO[r.severity].cls}${sel ? ' sel' : ''}${unv ? ' unv' : ''}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" stroke="#fff" stroke-width="2"/><circle cx="12" cy="10" r="2.6" fill="#fff"/></svg> ${shortId(r.id)}</span>`;
  }
  const pinIcon = (r, sel, unv) => L.divIcon({ className: 'resc-pin-wrap', html: pinHtml(r, sel, unv), iconSize: [88, 28], iconAnchor: [44, 14] });
  function itemHtml(r, selected, dataAttr, meta) {
    const si = SEV_INFO[r.severity];
    return `<button type="button" class="resc-item sev-${si.cls}${selected ? ' selected' : ''}" ${dataAttr}="${esc(r.id)}" aria-pressed="${selected}">
      <span class="resc-item-top"><strong>${shortId(r.id)}</strong><span class="sev ${si.cls}">${si.label}</span></span>
      <span class="resc-item-name">${esc(r.district)}</span>
      <span class="resc-item-meta">${meta}</span></button>`;
  }
  const firstDamage = r => esc(shortDamage((r.damages && r.damages[0]) || 'Sin indicadores'));

  // ---------- INICIO (selección de sección) ----------
  function renderCoeHub() {
    setText('hub-mon', `${monAll().length} caso(s) confirmado(s)`);
    setText('hub-tri', `${state.reports.filter(r => r.status === 'Pendiente de triaje').length} pendientes`);
    setText('hub-dep', `${depList().length} asignada(s)`);
    setText('hub-met', `${state.reports.length} reportes`);
  }

  // ---------- MONITOREO EN VIVO ----------
  let monMap = null, monLayer = null, depMap = null, depLayer = null;
  function monAll() { return state.reports.filter(r => r.fieldState === 'confirmed' && !isDiscarded(r)); }
  function monBase() { return state.reports.filter(r => !isDiscarded(r) && (state.coe.unverified || r.fieldState === 'confirmed')); }
  function monList() {
    const f = state.coe.filterMon;
    return monBase().filter(r => f === 'all' ? !(state.coe.hideTarr && r.severity === 'aesthetic') : r.severity === f).sort(sortBySev);
  }
  const SEV_FILTERS = [['all', 'Todos'], ['critical', 'Crítico'], ['moderate', 'Moderado'], ['aesthetic', 'Estético']];
  const filterBySev = (list, f) => f === 'all' ? list : list.filter(r => r.severity === f);
  function renderChips(id, list, current, scope) {
    const el = $e(id); if (!el) return;
    el.innerHTML = SEV_FILTERS.map(([k, t]) => {
      const n = k === 'all' ? list.length : list.filter(r => r.severity === k).length;
      return `<button type="button" class="chip chip-${k}${current === k ? ' on' : ''}" data-filter-scope="${scope}" data-filter="${k}" aria-pressed="${current === k}">${t} <b>${n}</b></button>`;
    }).join('');
  }
  const isCoin = r => (r.damages || []).some(d => /moneda/i.test(d));
  const coinTag = r => isCoin(r) ? ' · <b class="amber-tag">&#9888; Grosor &gt; moneda</b>' : '';
  const unvTag = r => r.fieldState === 'confirmed' ? '' : ' · <b class="unv-tag">Sin verificar</b>';
  const photoCount = r => (r.housePhoto || r.hasHouse ? 1 : 0) + (r.anomalyPhoto || r.hasDetail ? 1 : 0);
  const photoLabel = r => { const n = photoCount(r); return `${n} foto${n === 1 ? '' : 's'}`; };
  function photoFig(src, alt, cap, provided) {
    if (src) return `<figure><img src="${src}" alt="${esc(alt)}" tabindex="0" role="button" aria-label="Ampliar foto: ${esc(cap)}" data-zoom data-cap="${esc(cap)}" /><figcaption>${cap}</figcaption></figure>`;
    return `<figure class="no-photo"><span>${provided ? 'Foto no disponible en este dispositivo' : 'Evidencia no proporcionada'}</span><figcaption>${cap}</figcaption></figure>`;
  }
  function renderMonitoreo() {
    setText('mon-updated', `COE Lima · Actualización ${fmtTime(Date.now())}`);
    const f = state.coe.filterMon;
    [['tgl-tarr', state.coe.hideTarr], ['tgl-vital', f === 'critical'], ['tgl-heat', state.coe.heat], ['tgl-unv', state.coe.unverified]]
      .forEach(([id, on]) => $e(id)?.setAttribute('aria-checked', String(on)));
    renderChips('mon-filters', monBase(), f, 'mon');
    const list = monList();
    if (!list.some(r => r.id === state.coe.sel.mon)) state.coe.sel.mon = null;
    setText('mon-badge', `${list.length} caso${list.length === 1 ? '' : 's'} en monitoreo`);
    $e('mon-list').innerHTML = list.length
      ? list.map(r => `<div class="mon-row">${itemHtml(r, r.id === state.coe.sel.mon, 'data-mon-select', `${firstDamage(r)} · ${photoLabel(r)} · ${fmtTime(repTime(r) || Date.now())}${coinTag(r)}${unvTag(r)}`)}<button type="button" class="mon-go" data-mon-triage="${esc(r.id)}" aria-label="Ir a triaje del caso ${shortId(r.id)}">Ir a<br>triaje &rarr;</button></div>`).join('')
      : `<div class="coe-empty"><strong>Sin emergencias para mostrar.</strong><span>${state.coe.unverified ? 'No hay reportes que coincidan con el filtro.' : 'Aquí aparecerán las emergencias que las brigadas confirmen desde su perfil de campo. Active “Incluir reportes sin verificar” para ver también los reportes ciudadanos.'}</span></div>`;
    const lg = [['alta', 'Riesgo vital'], ['media', 'Por verificar']];
    if (!state.coe.hideTarr || f === 'aesthetic') lg.push(['baja', 'Tarrajeo']);
    if (state.coe.unverified) lg.push(['unv', 'Sin verificar (borde punteado)']);
    $e('mon-legend').innerHTML = lg.map(x => `<span><i class="dot ${x[0]}"></i>${x[1]}</span>`).join('') + (state.coe.heat ? '<span class="heat-legend"><i></i>Concentración de reportes: baja &rarr; alta</span>' : '');
    if (!monMap && typeof L !== 'undefined' && $e('mon-map')) { monMap = makeCoeMap('mon-map'); monLayer = L.layerGroup().addTo(monMap); }
    setTimeout(drawMon, 60);
  }
  function heatColor(t) { return t > 0.66 ? '#D32F2F' : t > 0.33 ? '#FB8C00' : '#FDD835'; }
  function drawMon() {
    if (!monMap) return;
    monMap.invalidateSize(); monLayer.clearLayers();
    const list = monList(), sel = list.find(r => r.id === state.coe.sel.mon);
    if (state.coe.heat && list.length) {
      const W = { critical: 1, moderate: 0.6, aesthetic: 0.25 };
      const dens = list.map(a => list.reduce((sum, b) => sum + (haversineKm(a.lat, a.lng, b.lat, b.lng) <= 1.5 ? W[b.severity] : 0), 0));
      const mx = Math.max(2, ...dens);
      list.forEach((r, i) => {
        const t = dens[i] / mx, c = heatColor(t);
        [[900, 0.10 + 0.10 * t], [450, 0.18 + 0.14 * t], [200, 0.22 + 0.18 * t]].forEach(([rad, op]) =>
          L.circle([r.lat, r.lng], { radius: rad, stroke: false, fillColor: c, fillOpacity: op, interactive: false }).addTo(monLayer));
      });
    }
    list.forEach(r => {
      const isSel = sel && r.id === sel.id, unv = r.fieldState !== 'confirmed';
      const m = L.marker([r.lat, r.lng], { icon: pinIcon(r, isSel, unv), zIndexOffset: isSel ? 1000 : 0 }).on('click', () => selectMon(r.id)).addTo(monLayer);
      if (isSel) m.bindPopup(`<strong>${shortId(r.id)} · ${esc(r.district)}</strong><br>GPS: ${r.lat}, ${r.lng}<br>${esc((r.damages || []).join(', '))}`, { autoPan: false }).openPopup();
    });
    if (sel) monMap.setView([sel.lat, sel.lng], 17, { animate: true });
    else if (list.length) monMap.fitBounds(list.map(r => [r.lat, r.lng]), { padding: [60, 60], maxZoom: 15 });
    else monMap.setView([-12.06, -77.03], 12);
  }
  function selectMon(id) { state.coe.sel.mon = id; renderMonitoreo(); }

  // ---------- BANDEJA DE TRIAJE ----------
  function triList() { return state.reports.filter(r => !isDiscarded(r)).sort(sortBySev); }
  function brigadeBusy(b) { return state.reports.some(r => r.brigade === b.id && r.status === 'Brigada desplegada'); }
  function renderTriaje() {
    const all = triList(), list = filterBySev(all, state.coe.filterTri);
    const pend = all.filter(r => r.status === 'Pendiente de triaje').length;
    renderChips('tri-filters', all, state.coe.filterTri, 'tri');
    setText('tri-badge', `${pend} pendiente${pend === 1 ? '' : 's'} · Alta primero`);
    if (!list.some(r => r.id === state.coe.sel.tri)) { state.coe.sel.tri = list[0] ? list[0].id : null; state.coe.assignOpen = false; }
    $e('tri-list').innerHTML = list.length
      ? list.map(r => itemHtml(r, r.id === state.coe.sel.tri, 'data-tri-select', `${firstDamage(r)} · ${photoLabel(r)} · ${fmtTime(repTime(r) || Date.now())}${r.brigade ? ' · Brig. ' + r.brigade : ''}${coinTag(r)}`)).join('')
      : '<div class="coe-empty"><strong>La bandeja está vacía.</strong><span>Los reportes ciudadanos llegarán aquí para su evaluación.</span></div>';
    const rep = list.find(r => r.id === state.coe.sel.tri), box = $e('tri-detail');
    if (!rep) { box.innerHTML = '<div class="coe-empty"><strong>Sin reportes por evaluar.</strong><span>Cuando un ciudadano envíe un reporte podrá revisarlo aquí.</span></div>'; return; }
    const si = SEV_INFO[rep.severity];
    const b = brigOf(rep), locked = rep.status === 'Brigada desplegada';
    const sevBtn = (k, t) => `<button type="button" class="sevbtn ${SEV_INFO[k].cls}${rep.severity === k ? ' on' : ''}" data-tri-sev="${k}">${t}</button>`;
    let picker = '';
    if (state.coe.assignOpen && !locked) {
      picker = '<div class="brig-picker"><h4>Asignar a</h4>' + BRIGADES.map(g => {
        const busy = brigadeBusy(g), picked = state.coe.pickBrig === g.id;
        const km = haversineKm(g.lat, g.lng, rep.lat, rep.lng);
        return `<button type="button" class="brig-card${picked ? ' picked' : ''}" data-tri-brig="${g.id}" ${busy ? 'disabled' : ''}><span class="radio"></span><span><strong>${g.name}</strong><small>${busy ? 'En intervención · No disponible' : `Disponible · ${g.members} integrantes · A ${fmtKm(km)}`}</small></span></button>`;
      }).join('') + `<button type="button" class="resc-btn resc-btn-blue" data-tri-assign-confirm ${state.coe.pickBrig ? '' : 'disabled'}>CONFIRMAR ASIGNACIÓN</button></div>`;
    }
    box.innerHTML = `
      <div class="resc-detail-head"><h3>Caso ${shortId(rep.id)}</h3><span class="resc-pill ${si.cls}">${si.label}</span></div>
      <p class="resc-gps">GPS: ${rep.lat}, ${rep.lng} · ${esc(rep.district)}${(rep.department || rep.province) ? ', ' + esc(depLabel(rep.department || rep.province)) : ''}</p>
      <button type="button" class="resc-btn resc-btn-back tri-copy" data-tri-copy>&#10697; COPIAR GPS (COORDENADAS)</button>
      <details class="tri-evid" open><summary>Evidencia ciudadana · ${photoLabel(rep)}</summary>
        <div class="tri-photos">${photoFig(rep.housePhoto, 'Foto panorámica', 'Panorámica', rep.hasHouse)}${photoFig(rep.anomalyPhoto, 'Detalle de la anomalía', 'Detalle', rep.hasDetail)}</div></details>
      <ul class="tri-signs">${(rep.damages || []).map(d => `<li>&#10003; ${esc(d)}</li>`).join('')}</ul>
      ${isCoin(rep) ? '<p class="tri-chip amber">&#9888; Fisura con grosor mayor a una moneda</p>' : ''}
      ${rep.fieldState === 'confirmed' ? '<p class="tri-chip">&#10003; Daño estructural confirmado por la brigada en campo (ficha EDAN)</p>' : ''}
      <p class="tri-label">Reclasificar gravedad · ${si.label.split(' · ')[0]} actual</p>
      <div class="seg3">${sevBtn('critical', 'ALTA')}${sevBtn('moderate', 'MEDIA')}${sevBtn('aesthetic', 'BAJA')}</div>
      ${b ? `<p class="tri-chip blue">&#9679; ${b.name} · ${rep.status === 'Brigada desplegada' ? 'Desplegada' : 'Asignada'}</p>` : ''}
      <button type="button" class="resc-btn resc-btn-blue" data-tri-assign-toggle ${locked ? 'disabled' : ''}>&#128101; ${b ? 'CAMBIAR BRIGADA' : 'ASIGNAR BRIGADA'}</button>
      ${picker}
      <button type="button" class="resc-btn resc-btn-dark" data-tri-discard>DESCARTAR REPORTE</button>`;
  }
  function triRep() { return state.reports.find(r => r.id === state.coe.sel.tri); }

  // ---------- DESPLIEGUE ----------
  function depList() { return state.reports.filter(r => r.brigade && (r.status === 'Brigada asignada' || r.status === 'Brigada desplegada')).sort(sortBySev); }
  const routeCache = {};
  function renderDespliegue() {
    const list = depList();
    $e('dep-layout').classList.toggle('hidden', !list.length);
    $e('dep-empty').classList.toggle('hidden', list.length > 0);
    if (!list.length) { setText('dep-sub', 'Sin emergencias con brigada asignada'); return; }
    if (!list.some(r => r.id === state.coe.sel.dep)) state.coe.sel.dep = list[0].id;
    const rep = list.find(r => r.id === state.coe.sel.dep), b = brigOf(rep), deployed = rep.status === 'Brigada desplegada';
    const busyElse = !deployed && state.reports.some(r => r.id !== rep.id && r.brigade === b.id && r.status === 'Brigada desplegada');
    setText('dep-sub', `Caso ${shortId(rep.id)} · ${rep.district} · ${rep.damages && rep.damages[0] ? shortDamage(rep.damages[0]) : ''}`);
    $e('dep-list').innerHTML = list.map(r => itemHtml(r, r.id === rep.id, 'data-dep-select', `${esc(brigOf(r).name)} · ${r.status === 'Brigada desplegada' ? 'Desplegada' : 'Pendiente de despliegue'}`)).join('');
    $e('dep-lead').innerHTML = `<strong>Responsable: ${esc(b.lead)}</strong><span>Canal de coordinación ${b.channel} · ${b.members} integrantes</span>`;
    const bd = $e('btn-deploy'); bd.disabled = deployed || busyElse;
    bd.innerHTML = deployed ? '&#10003; BRIGADA DESPLEGADA' : '&#10148; DESPLEGAR BRIGADA';
    $e('btn-finish').classList.toggle('hidden', !deployed);
    setText('dep-msg', busyElse ? `${b.name} está en intervención en otro caso. Finalícela para poder desplegarla.` : '');
    setText('dep-chip', deployed ? `${b.name} desplegada · En camino` : `${b.name} asignada · Pendiente de despliegue`);
    if (!depMap && typeof L !== 'undefined' && $e('dep-map')) { depMap = makeCoeMap('dep-map'); depLayer = L.layerGroup().addTo(depMap); }
    setTimeout(() => drawRoute(rep), 60);
  }
  function stepText(s) {
    const m = s.maneuver || {}, n = s.name ? ` por ${s.name}` : '';
    const mod = { 'left': 'a la izquierda', 'right': 'a la derecha', 'slight left': 'ligeramente a la izquierda', 'slight right': 'ligeramente a la derecha', 'sharp left': 'cerrado a la izquierda', 'sharp right': 'cerrado a la derecha', 'uturn': 'en U' }[m.modifier];
    if (m.type === 'depart') return `Salga de la base${s.name ? ' hacia ' + s.name : ''}`;
    if (m.type === 'arrive') return 'Llegue al punto de la emergencia';
    if (m.type === 'roundabout' || m.type === 'rotary') return `Tome la rotonda${n}`;
    if (mod && m.type !== 'new name' && m.type !== 'continue') return `Gire ${mod}${n}`;
    return `Continúe recto${n}`;
  }
  async function fetchRoute(a, b) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 7000);
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson&steps=true`, { signal: ctl.signal });
      const j = await r.json();
      if (j.code !== 'Ok') throw new Error('sin ruta');
      const rt = j.routes[0];
      return { coords: rt.geometry.coordinates.map(c => [c[1], c[0]]), km: rt.distance / 1000, min: Math.max(1, Math.round(rt.duration / 60)), steps: rt.legs[0].steps };
    } finally { clearTimeout(to); }
  }
  function fillSteps(list) {
    $e('dep-steps').innerHTML = list.concat(['Mantenga distancia de fachadas y cables.', 'Confirme llegada y evalúe desde zona segura.']).map(t => `<li>${esc(t)}</li>`).join('');
  }
  async function drawRoute(rep) {
    if (!depMap) return;
    const token = state.coe.routeToken = (state.coe.routeToken || 0) + 1;
    const b = brigOf(rep);
    depMap.invalidateSize(); depLayer.clearLayers();
    const a = [b.lat, b.lng], z = [rep.lat, rep.lng], mx = (a[1] + z[1]) / 2;
    const addEnds = () => {
      L.circleMarker(a, { radius: 8, color: '#fff', weight: 3, fillColor: '#0056B3', fillOpacity: 1 }).bindTooltip(`Base · ${b.name}`).addTo(depLayer);
      L.marker(z, { icon: pinIcon(rep, true), zIndexOffset: 1000 }).addTo(depLayer);
    };
    const approx = [a, [a[0], mx], [z[0], mx], z];
    L.polyline(approx, { color: '#0056B3', weight: 5, opacity: 0.9, dashArray: '8 8' }).addTo(depLayer); addEnds();
    depMap.fitBounds([a, z], { padding: [50, 50], maxZoom: 16 });
    const km = haversineKm(b.lat, b.lng, rep.lat, rep.lng);
    fillSteps(['Acceder por la vía señalada en el mapa.', `Distancia en línea recta: ${fmtKm(km)}.`]);
    try {
      const key = rep.id + '|' + b.id;
      const data = routeCache[key] || (routeCache[key] = await fetchRoute({ lat: b.lat, lng: b.lng }, { lat: rep.lat, lng: rep.lng }));
      if (token !== state.coe.routeToken) return;
      depLayer.clearLayers();
      L.polyline(data.coords, { color: '#0056B3', weight: 5, opacity: 0.95 }).addTo(depLayer); addEnds();
      depMap.fitBounds(data.coords, { padding: [50, 50], maxZoom: 17 });
      const steps = data.steps.filter(s => s.distance > 0 || (s.maneuver && s.maneuver.type === 'arrive')).slice(0, 8)
        .map(s => stepText(s) + (s.distance > 0 ? ` (${Math.round(s.distance)} m)` : ''));
      fillSteps([`Recorrido: ${fmtKm(data.km)} · ~${data.min} min en vehículo.`].concat(steps));
    } catch (err) {
      delete routeCache[rep.id + '|' + b.id];
      if (token === state.coe.routeToken) fillSteps(['Acceder por la vía señalada en el mapa.', `Distancia en línea recta: ${fmtKm(km)} (ruta aproximada, sin conexión al servicio de rutas).`]);
    }
  }

  // ---------- MÉTRICAS ----------
  function renderMetricas() {
    const all = state.reports, total = all.length, pct = n => total ? Math.round(n / total * 100) : 0;
    const vital = all.filter(r => r.severity === 'critical' && !isDiscarded(r)).length;
    const falsas = all.filter(isDiscarded).length;
    const fieldBrig = new Set(all.filter(r => r.status === 'Brigada desplegada').map(r => r.brigade)).size;
    setText('met-cut', `Datos en tiempo real · Corte ${fmtTime(Date.now())}`);
    setText('k-total', total.toLocaleString('es-PE')); setText('k-vital', vital.toLocaleString('es-PE'));
    setText('k-vital-s', `${pct(vital)}% de los reportes`); setText('k-false', falsas.toLocaleString('es-PE'));
    setText('k-false-s', `${pct(falsas)}% · Verificación de campo`); setText('k-brig', String(fieldBrig));

    const depSel = $e('sel-dep'), distSel = $e('sel-dist');
    const dep = state.coe.department;
    const repDep = r => r.department || r.province || 'Lima';
    depSel.innerHTML = DEPARTMENTS.map(p => `<option value="${esc(p)}"${p === dep ? ' selected' : ''}>${esc(depLabel(p))}</option>`).join('');
    const dists = Object.keys(PERU[dep].distritos).sort((a, b) => a.localeCompare(b, 'es'));
    if (all.some(r => repDep(r) === dep && r.district === 'Otros distritos')) dists.push('Otros distritos');
    distSel.innerHTML = `<option value="top5">5 distritos más afectados</option>` + dists.map(d => `<option value="${esc(d)}"${d === state.coe.district ? ' selected' : ''}>${esc(d)}</option>`).join('');
    distSel.value = dists.includes(state.coe.district) ? state.coe.district : 'top5';
    if (distSel.value !== state.coe.district) state.coe.district = 'top5';

    const inProv = all.filter(r => !isDiscarded(r) && repDep(r) === dep);
    let bars = '';
    if (state.coe.district === 'top5') {
      setText('met-title', 'Daño estructural por distrito');
      const cnt = {};
      inProv.filter(r => r.severity !== 'aesthetic').forEach(r => { cnt[r.district] = (cnt[r.district] || 0) + 1; });
      const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 5), max = top.length ? top[0][1] : 1;
      bars = top.map(([d, n]) => `<div class="bar-row"><span>${esc(d)}</span><b>${n}</b><div class="bar"><i class="red" style="width:${Math.round(n / max * 100)}%"></i></div></div>`).join('');
      if (!top.length) bars = `<p class="met-empty">Aún no hay reportes de daño estructural en ${esc(depLabel(dep))}.</p>`;
    } else {
      setText('met-title', `Daño reportado en ${state.coe.district}`);
      const rows = [['critical', 'Riesgo vital', 'red'], ['moderate', 'Por verificar', 'blue'], ['aesthetic', 'Tarrajeo', 'green']]
        .map(([k, t, c]) => [t, c, inProv.filter(r => r.district === state.coe.district && r.severity === k).length]);
      const max = Math.max(1, ...rows.map(x => x[2]));
      bars = rows.every(x => x[2] === 0) ? `<p class="met-empty">Aún no hay reportes en ${esc(state.coe.district)}.</p>`
        : rows.map(([t, c, n]) => `<div class="bar-row"><span>${t}</span><b>${n}</b><div class="bar"><i class="${c}" style="width:${Math.round(n / max * 100)}%"></i></div></div>`).join('');
    }
    $e('met-bars').innerHTML = bars;

    const evaluated = all.filter(r => r.fieldState || isDiscarded(r)).length, ep = pct(evaluated);
    $e('met-donut').style.background = total ? `conic-gradient(#0056B3 0 ${ep * 3.6}deg, #9E9E9E ${ep * 3.6}deg 360deg)` : '#CFCFCF';
    setText('met-pct', ep + '%'); setText('met-eval', `${evaluated} evaluado${evaluated === 1 ? '' : 's'}`); setText('met-pend', `${total - evaluated} pendiente${total - evaluated === 1 ? '' : 's'}`);
    const por = all.filter(r => r.severity === 'moderate' && !isDiscarded(r)).length, sup = all.filter(r => r.severity === 'aesthetic' && !isDiscarded(r)).length;
    setText('met-dist', total ? `Distribución: ${pct(vital)}% riesgo vital, ${pct(por)}% por verificar, ${pct(sup)}% superficial y ${pct(falsas)}% falsas alarmas.` : 'Aún no hay reportes registrados. Las métricas se actualizarán con cada reporte.');
    const hrs = (falsas * 4.15 / 60).toFixed(1).replace('.', ',');
    setText('met-saving', `${falsas} falsa${falsas === 1 ? '' : 's'} alarma${falsas === 1 ? '' : 's'} filtrada${falsas === 1 ? '' : 's'} · Ahorro estimado: ${hrs} horas`);
  }
  function downloadCsv() {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const head = ['Caso', 'Departamento', 'Distrito', 'Latitud', 'Longitud', 'Gravedad', 'Daños', 'Estado', 'Brigada', 'Confirmado en campo', 'Fecha'];
    const rows = state.reports.map(r => [shortId(r.id), r.department || r.province || '', r.district, r.lat, r.lng, SEV_INFO[r.severity].label, (r.damages || []).join(' / '), r.status, brigOf(r) ? brigOf(r).name : '', r.fieldState === 'confirmed' ? 'Sí' : 'No', r.createdAt ? new Date(r.createdAt).toLocaleString('es-PE') : ''].map(q).join(','));
    const blob = new Blob(['\uFEFF' + [head.map(q).join(',')].concat(rows).join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'reporte_coe_evakuape.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  // ---------- SESIÓN ----------
  function renderSesion() {
    let s = coeSession(); if (!s) { coeStartSession(); s = coeSession(); }
    $e('ses-user').innerHTML = `<svg width="64" height="64" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8" r="4" stroke="#0056B3" stroke-width="1.6"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" stroke="#0056B3" stroke-width="1.6" stroke-linecap="round"/></svg>
      <h3>Coordinador<br>INDECI</h3><p>Rafael Luna<br><small>rluna@indeci.gob.pe</small></p><p>COE Lima<br>Entorno operativo</p>
      <span class="tri-chip green">&#9679; Sesión activa</span>
      <dl><dt>Rol:</dt><dd>coordinación</dd><dt>Ingreso:</dt><dd>${fmtTime(s.start)}</dd><dt>Última actividad:</dt><dd>${fmtTime(s.last)}</dd></dl>
      <button type="button" class="resc-btn ses-out" data-logout="coe">CERRAR SESIÓN</button>`;
    const acts = coeLogData.filter(e => e.type === 'activity').slice(0, 12);
    $e('ses-activity').innerHTML = acts.length ? acts.map(e => `<div class="ses-item"><div><b>${fmtTime(e.t)}</b> <strong class="idc ${SEV_INFO[e.sev] ? SEV_INFO[e.sev].cls : 'media'}">${shortId(e.id)}</strong></div><p>${esc(e.text)}</p>${e.tag ? `<span class="tri-chip blue">&#9679; ${esc(e.tag)}</span>` : ''}</div>`).join('')
      : '<div class="coe-empty"><strong>Sin actividad reciente.</strong><span>Las decisiones y reportes recibidos aparecerán aquí.</span></div>';
    const logs = coeLogData.filter(e => e.type === 'session' && (e.always || e.t >= s.start)).slice(0, 10);
    $e('ses-logs').innerHTML = logs.map(e => `<li><b>${fmtTime(e.t)}</b><strong>${esc(e.title)}</strong><span>${esc(e.sub)}</span></li>`).join('');
  }

  // ---------- Aviso silencioso de nuevos reportes (COE) ----------
  const COE_SEEN_KEY = 'evakuape_coe_seen_v11';
  let coeAlertTimer = null;
  function showCoeAlert(text, id, sev) {
    const el = $e('coe-live-alert'); if (!el) return;
    el.className = 'coe-live-alert' + (sev === 'critical' ? ' critical' : '');
    el.innerHTML = `<span class="cla-text"><strong>&#9888; ${esc(text)}</strong></span><button type="button" class="cla-go" data-alert-go="${esc(id || '')}">Ver en triaje</button><button type="button" class="cla-x" data-alert-close aria-label="Cerrar aviso">&#10005;</button>`;
    clearTimeout(coeAlertTimer);
    coeAlertTimer = setTimeout(hideCoeAlert, 15000);
  }
  function hideCoeAlert() { clearTimeout(coeAlertTimer); $e('coe-live-alert')?.classList.add('hidden'); }
  function coeNotifyNew(rep) {
    if (!rep || !isAuth('coe') || state.currentView !== 'indeci') return;
    const lab = SEV_INFO[rep.severity].label.split(' · ')[0].toLowerCase();
    showCoeAlert(`Nuevo reporte de prioridad ${lab}: ${shortId(rep.id)} · ${rep.district}`, rep.id, rep.severity);
    coeRender();
  }
  function coeUnseenAlert() {
    let seen = 0; try { seen = Number(localStorage.getItem(COE_SEEN_KEY)) || 0; } catch (e) { /* ignorar */ }
    const fresh = state.reports.filter(r => (r.createdAt || 0) > seen && !isDiscarded(r));
    if (fresh.length) {
      const crit = fresh.filter(r => r.severity === 'critical').length;
      showCoeAlert(`${fresh.length} reporte${fresh.length > 1 ? 's' : ''} nuevo${fresh.length > 1 ? 's' : ''} desde su última visita${crit ? ` (${crit} de riesgo crítico)` : ''}`, '', crit ? 'critical' : '');
    } else hideCoeAlert();
    try { localStorage.setItem(COE_SEEN_KEY, String(Date.now())); } catch (e) { /* ignorar */ }
  }
  // Reportes que llegan desde otra pestaña/dispositivo en el mismo navegador
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_REPORTS_KEY || e.storageArea !== localStorage) return;
    const prev = new Set(state.reports.map(r => r.id));
    state.reports = loadSavedReports();
    updateGlobalReportBadges();
    state.reports.filter(r => !prev.has(r.id)).forEach(coeNotifyNew);
    if (state.currentView === 'indeci') coeRender();
    if (state.currentView === 'rescatista') renderRescuerConsole();
  });

  // ---------- Ampliar fotos ----------
  let zoomScale = 1, zoomOpener = null;
  function applyZoom() { const img = $e('zoom-img'); if (img) img.style.width = (zoomScale * 100) + '%'; setText('zoom-reset', Math.round(zoomScale * 100) + '%'); }
  function openZoom(src, cap, opener) {
    const m = $e('modal-photo-zoom'); if (!m || !src) return;
    $e('zoom-img').src = src; $e('zoom-img').alt = cap || 'Foto ampliada';
    setText('zoom-cap', cap || 'Foto'); zoomScale = 1; applyZoom(); zoomOpener = opener || null;
    m.classList.remove('hidden'); $e('zoom-close').focus();
  }
  function closeZoom() { $e('modal-photo-zoom')?.classList.add('hidden'); if (zoomOpener && zoomOpener.focus) zoomOpener.focus(); zoomOpener = null; }
  document.addEventListener('click', (e) => {
    const z = e.target.closest('[data-zoom]');
    if (z) { openZoom(z.currentSrc || z.src, z.getAttribute('data-cap') || z.alt, z); return; }
    if (e.target.closest('#zoom-close') || e.target.id === 'modal-photo-zoom') { closeZoom(); return; }
    if (e.target.closest('#zoom-in')) { zoomScale = Math.min(4, zoomScale + 0.5); applyZoom(); return; }
    if (e.target.closest('#zoom-out')) { zoomScale = Math.max(1, zoomScale - 0.5); applyZoom(); return; }
    if (e.target.closest('#zoom-reset')) { zoomScale = 1; applyZoom(); return; }
    if (e.target.id === 'zoom-img') { zoomScale = zoomScale > 1 ? 1 : 2; applyZoom(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$e('modal-photo-zoom')?.classList.contains('hidden')) { closeZoom(); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches && e.target.matches('[data-zoom]')) { e.preventDefault(); e.target.click(); }
  });

  // ---------- Cierre de sesión institucional por inactividad ----------
  const IDLE_DEFAULT = 10 * 60 * 1000, IDLE_WARN_DEFAULT = 60 * 1000;
  let lastActivity = Date.now(), idleWarnShown = false;
  const idleMs = () => Number(window.EVAKUAPE_IDLE_MS) || IDLE_DEFAULT;
  const idleWarnMs = () => Number(window.EVAKUAPE_IDLE_WARN_MS) || IDLE_WARN_DEFAULT;
  ['click', 'keydown', 'touchstart', 'mousemove', 'scroll'].forEach(ev =>
    window.addEventListener(ev, () => { if (!idleWarnShown) lastActivity = Date.now(); }, { passive: true }));
  function hideIdle() { idleWarnShown = false; $e('modal-idle')?.classList.add('hidden'); }
  function idleLogout() {
    const wasCoe = isAuth('coe'), wasResc = isAuth('resc'), view = state.currentView;
    if (wasCoe) coeLogSession('Sesión cerrada por inactividad', 'COE-LIMA · Cierre automático', true);
    try { sessionStorage.removeItem(COE_SESSION_KEY); } catch (e) { /* ignorar */ }
    setAuth('coe', false); setAuth('resc', false);
    hideIdle(); hideCoeAlert(); lastActivity = Date.now();
    const target = (view === 'indeci' || view === 'login-coe') ? 'coe' : (view === 'rescatista' || view === 'login-resc') ? 'resc' : null;
    if (target) {
      switchView(target === 'coe' ? 'login-coe' : 'login-resc');
      const err = $e(`login-${target}-error`);
      if (err) { err.textContent = 'Su sesión se cerró por inactividad. Ingrese nuevamente.'; err.classList.remove('hidden'); }
    }
  }
  function checkIdle() {
    if (!(isAuth('coe') || isAuth('resc'))) { if (idleWarnShown) hideIdle(); lastActivity = Date.now(); return; }
    const idle = Date.now() - lastActivity, limit = idleMs(), warn = Math.min(idleWarnMs(), limit);
    if (idle >= limit) idleLogout();
    else if (idle >= limit - warn) {
      idleWarnShown = true; setText('idle-sec', String(Math.max(1, Math.ceil((limit - idle) / 1000))));
      const m = $e('modal-idle'); if (m && m.classList.contains('hidden')) { m.classList.remove('hidden'); $e('idle-stay')?.focus(); }
    }
  }
  setInterval(checkIdle, 1000);
  document.addEventListener('click', (e) => {
    if (e.target.closest('#idle-stay')) { lastActivity = Date.now(); hideIdle(); }
    else if (e.target.closest('#idle-out')) { lastActivity = 0; idleLogout(); }
  });

  // ---------- Modo sin conexión real: Service Worker ----------
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* sin soporte */ }); });
  }

  // ---------- Eventos del COE ----------
  document.addEventListener('click', (e) => {
    const t = e.target;
    const go = t.closest('[data-coe-go]'); if (go) { coeGo(go.getAttribute('data-coe-go')); return; }
    if (t.closest('#coe-burger')) { const o = $e('coe-nav').classList.toggle('open'); $e('coe-burger').setAttribute('aria-expanded', String(o)); return; }
    if (t.closest('#tgl-tarr')) { state.coe.hideTarr = !state.coe.hideTarr; if (state.coe.hideTarr && state.coe.filterMon === 'aesthetic') state.coe.filterMon = 'all'; renderMonitoreo(); return; }
    if (t.closest('#tgl-vital')) { state.coe.filterMon = state.coe.filterMon === 'critical' ? 'all' : 'critical'; renderMonitoreo(); return; }
    if (t.closest('#tgl-heat')) { state.coe.heat = !state.coe.heat; renderMonitoreo(); return; }
    if (t.closest('#tgl-unv')) { state.coe.unverified = !state.coe.unverified; renderMonitoreo(); return; }
    const ch = t.closest('[data-filter-scope]');
    if (ch) {
      const k = ch.getAttribute('data-filter');
      if (ch.getAttribute('data-filter-scope') === 'mon') { state.coe.filterMon = k; if (k === 'aesthetic') state.coe.hideTarr = false; renderMonitoreo(); }
      else { state.coe.filterTri = k; renderTriaje(); }
      return;
    }
    if (t.closest('[data-alert-close]')) { hideCoeAlert(); return; }
    const ag = t.closest('[data-alert-go]');
    if (ag) { const id = ag.getAttribute('data-alert-go'); if (id) { state.coe.sel.tri = id; state.coe.filterTri = 'all'; } hideCoeAlert(); coeGo('triaje'); return; }
    const mt = t.closest('[data-mon-triage]');
    if (mt) { state.coe.sel.tri = mt.getAttribute('data-mon-triage'); state.coe.assignOpen = false; state.coe.pickBrig = null; coeGo('triaje'); return; }
    const ms = t.closest('[data-mon-select]'); if (ms) { selectMon(ms.getAttribute('data-mon-select')); return; }
    const ts = t.closest('[data-tri-select]'); if (ts) { state.coe.sel.tri = ts.getAttribute('data-tri-select'); state.coe.assignOpen = false; state.coe.pickBrig = null; renderTriaje(); return; }
    const ds = t.closest('[data-dep-select]'); if (ds) { state.coe.sel.dep = ds.getAttribute('data-dep-select'); renderDespliegue(); return; }
    if (t.closest('#btn-csv')) { downloadCsv(); return; }

    const rep = triRep();
    if (t.closest('[data-tri-copy]') && rep) {
      const txt = `${rep.lat}, ${rep.lng}`, btn = t.closest('[data-tri-copy]');
      const done = () => { btn.innerHTML = '&#10003; ¡COPIADO!'; setTimeout(() => { btn.innerHTML = '&#10697; COPIAR GPS (COORDENADAS)'; }, 2000); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, done);
      else { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (err) { /* ignorar */ } ta.remove(); done(); }
      return;
    }
    const sv = t.closest('[data-tri-sev]');
    if (sv && rep) {
      const k = sv.getAttribute('data-tri-sev');
      if (rep.severity !== k) { rep.severity = k; rep.score = SEV_SCORE[k]; saveReportsToStorage(); coeLog(rep, `Reclasificado a prioridad ${SEV_INFO[k].label.split(' · ')[0].toLowerCase()}`); renderTriaje(); }
      return;
    }
    if (t.closest('[data-tri-assign-toggle]')) { state.coe.assignOpen = !state.coe.assignOpen; state.coe.pickBrig = rep && rep.brigade || null; renderTriaje(); return; }
    const pb = t.closest('[data-tri-brig]'); if (pb) { state.coe.pickBrig = Number(pb.getAttribute('data-tri-brig')); renderTriaje(); return; }
    if (t.closest('[data-tri-assign-confirm]') && rep && state.coe.pickBrig) {
      const b = BRIGADES.find(x => x.id === state.coe.pickBrig);
      rep.brigade = b.id; rep.status = 'Brigada asignada'; rep.assignedAt = Date.now();
      saveReportsToStorage(); coeLog(rep, `${b.name} asignada`, 'Brigada Asignada'); coeLogSession('Asignación registrada', 'COE-LIMA · Coordinador');
      state.coe.assignOpen = false; state.coe.pickBrig = null; renderTriaje(); return;
    }
    if (t.closest('[data-tri-discard]') && rep) {
      if (!window.confirm(`¿Descartar el reporte ${shortId(rep.id)} como falsa alarma?`)) return;
      rep.status = 'Descartado por COE'; saveReportsToStorage(); coeLog(rep, 'Reporte descartado por el COE'); coeLogSession('Descarte registrado', shortId(rep.id) + ' · COE-LIMA');
      if (state.coe.sel.mon === rep.id) state.coe.sel.mon = null;
      if (state.coe.sel.dep === rep.id) state.coe.sel.dep = null;
      updateGlobalReportBadges();
      state.coe.sel.tri = null; state.coe.assignOpen = false; renderTriaje(); return;
    }
    const drep = state.reports.find(r => r.id === state.coe.sel.dep);
    if (t.closest('#btn-deploy') && drep && drep.status === 'Brigada asignada') {
      const b = brigOf(drep); drep.status = 'Brigada desplegada'; drep.deployedAt = Date.now();
      saveReportsToStorage(); coeLog(drep, `${b.name} desplegada`, 'Brigada Desplegada'); coeLogSession('Despliegue registrado', `${b.name} · COE-LIMA`); renderDespliegue(); return;
    }
    if (t.closest('#btn-finish') && drep && drep.status === 'Brigada desplegada') {
      drep.status = 'Intervención finalizada'; saveReportsToStorage(); coeLog(drep, 'Intervención finalizada', 'Finalizada'); state.coe.sel.dep = null; renderDespliegue(); return;
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'sel-dep') { state.coe.department = e.target.value; state.coe.district = 'top5'; renderMetricas(); }
    if (e.target.id === 'sel-dist') { state.coe.district = e.target.value; renderMetricas(); }
  });
  addEventListener('resize', () => { if (innerWidth > 900) coeCloseMenu(); });

  // ==========================================================================
  // ==========================================================================
  // PANTALLA 4: CONSOLA DE BRIGADISTAS · RUTA DE EMERGENCIAS Y SINCRONIZACIÓN
  // ==========================================================================
  const RESC_BASE = { lat: -12.0553, lng: -77.0451 };
  const SEV_INFO = {
    critical: { label: 'Alta · Riesgo vital', cls: 'alta' },
    moderate: { label: 'Media · Por verificar', cls: 'media' },
    aesthetic: { label: 'Baja · Tarrajeo', cls: 'baja' }
  };
  const FIELD_DONE = /Confirmado en Campo|Descartado en campo/;
  function shortId(id) { return '#' + String(id).replace(/^EVK-/, ''); }
  const shortDamage = d => d.replace(' en forma de "X"', ' en X').replace('Fierros internos expuestos', 'Fierros expuestos');
  const districtOf = r => String(r.district || r.address || '').split(' · ')[0];
  const $r = id => document.getElementById(id);

  function loadRescQueue() {
    try { return JSON.parse(localStorage.getItem(RESC_QUEUE_KEY)) || []; } catch (e) { return []; }
  }
  function saveRescQueue() {
    try { localStorage.setItem(RESC_QUEUE_KEY, JSON.stringify(resc.queue)); } catch (e) { /* sin almacenamiento */ }
  }

  function pendingRescReports() {
    const queued = new Set(resc.queue.map(q => q.id));
    const order = { critical: 0, moderate: 1, aesthetic: 2 };
    return state.reports
      .filter(r => !queued.has(r.id) && !r.fieldState && !isDiscarded(r))
      .sort((a, b) => order[a.severity] - order[b.severity] || b.score - a.score);
  }

  function showRescPanel(which) {
    const wasSync = !$r('resc-sync')?.classList.contains('hidden');
    $r('resc-route')?.classList.toggle('hidden', which !== 'route');
    $r('resc-sync')?.classList.toggle('hidden', which !== 'sync');
    // Al cambiar de pantalla se muestra desde arriba (sin quedar a la altura del pie de página)
    if (wasSync !== (which === 'sync')) window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderRescuerConsole() {
    if (!$r('resc-route')) return;
    if (resc.syncing) { showRescPanel('sync'); renderSync(); return; }
    if (state.isOnline) {
      flushDiscards();
      if (resc.queue.length) { startRescSync(); return; }
    }
    showRescPanel('route');
    renderRescMode();
    renderRescList();
    renderRescDetail();
  }

  function renderRescMode() {
    const el = $r('resc-mode'); if (!el) return;
    const n = resc.queue.length;
    if (state.isOnline) {
      el.className = 'resc-mode online';
      el.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg><div><strong>Modo campo · En línea</strong><span>Las decisiones se sincronizarán con el COE al confirmarlas.</span></div>';
    } else {
      el.className = 'resc-mode offline';
      el.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/><path d="M3 3L21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg><div><strong>Modo campo · Offline</strong><span>Evidencia en caché. Las decisiones se guardarán localmente.' + (n ? ` ${n} decisión(es) pendiente(s) de sincronizar.` : '') + '</span></div>';
    }
  }

  function renderRescList() {
    const list = $r('resc-list'); if (!list) return;
    const items = pendingRescReports();
    if (!items.some(r => r.id === resc.selectedId)) resc.selectedId = items[0] ? items[0].id : null;
    list.innerHTML = items.map(r => {
      const si = SEV_INFO[r.severity];
      return `<button type="button" class="resc-item${r.id === resc.selectedId ? ' selected' : ''}" data-resc-select="${r.id}" aria-pressed="${r.id === resc.selectedId}">
        <span class="resc-item-top"><strong>${shortId(r.id)}</strong><span class="sev ${si.cls}">${si.label}</span></span>
        <span class="resc-item-name">${districtOf(r)}</span>
        <span class="resc-item-meta">${shortDamage(r.damages[0] || 'Sin indicadores')} · ${photoLabel(r)} · ${state.isOnline ? 'En línea' : 'En caché'}${coinTag(r)}</span>
      </button>`;
    }).join('');
  }

  function renderRescDetail() {
    const rep = pendingRescReports().find(r => r.id === resc.selectedId);
    $r('resc-detail')?.classList.toggle('hidden', !rep);
    $r('resc-empty')?.classList.toggle('hidden', Boolean(rep));
    if (!rep) return;
    const si = SEV_INFO[rep.severity];
    $r('resc-case-title').textContent = `Caso ${shortId(rep.id)} · ${districtOf(rep)}`;
    $r('resc-case-pill').className = `resc-pill ${si.cls}`;
    $r('resc-case-pill').textContent = si.label;
    $r('resc-case-gps').textContent = `GPS: ${rep.lat}, ${rep.lng} · Precisión ±8 m`;
    $r('resc-thumbs').innerHTML = photoFig(rep.housePhoto, 'Foto panorámica', 'Panorámica', rep.hasHouse) + photoFig(rep.anomalyPhoto, 'Foto de detalle', 'Detalle', rep.hasDetail);
    $r('resc-case-flags').innerHTML = isCoin(rep) ? '<p class="tri-chip amber">&#9888; Fisura con grosor mayor a una moneda</p>' : '';
    $r('resc-maps-link').href = `https://www.google.com/maps/dir/?api=1&origin=${RESC_BASE.lat},${RESC_BASE.lng}&destination=${rep.lat},${rep.lng}&travelmode=driving`;
    $r('resc-case-desc').textContent = 'Reporte ciudadano: ' + rep.damages.map(d => shortDamage(d).toLowerCase()).join(' y ') + '.';
    initRescMap();
    setTimeout(drawRescMap, 60);
  }

  function initRescMap() {
    const el = $r('resc-map');
    if (resc.map || !el || typeof L === 'undefined') return;
    resc.map = L.map('resc-map', { zoomControl: false, center: [-12.06, -77.03], zoom: 12 });
    L.control.zoom({ position: 'topright' }).addTo(resc.map);
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri' }).addTo(resc.map);
    const calles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
    L.control.layers({ 'Satélite': sat, 'Calles': calles }, null, { position: 'bottomright' }).addTo(resc.map);
    resc.layer = L.layerGroup().addTo(resc.map);
    const lbl = L.control({ position: 'bottomleft' });
    lbl.onAdd = () => { const d = L.DomUtil.create('div', 'resc-gps-label'); d.id = 'resc-gps-label'; return d; };
    lbl.addTo(resc.map);
  }

  function drawRescMap() {
    if (!resc.map || !resc.layer) return;
    resc.map.invalidateSize();
    resc.layer.clearLayers();
    const items = pendingRescReports();
    const sel = items.find(r => r.id === resc.selectedId);
    items.forEach(r => {
      const icon = L.divIcon({
        className: 'resc-pin-wrap',
        html: `<span class="resc-pin ${SEV_INFO[r.severity].cls}${r.id === resc.selectedId ? ' sel' : ''}">&#9679; ${shortId(r.id)}</span>`,
        iconSize: [78, 28], iconAnchor: [39, 14]
      });
      L.marker([r.lat, r.lng], { icon, title: r.address, zIndexOffset: r.id === resc.selectedId ? 1000 : 0 })
        .on('click', () => selectRescCase(r.id)).addTo(resc.layer);
    });
    L.circleMarker([RESC_BASE.lat, RESC_BASE.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#0056B3', fillOpacity: 1 })
      .bindTooltip('Base de la Brigada Nro 3').addTo(resc.layer);
    if (sel) {
      const a = [RESC_BASE.lat, RESC_BASE.lng], b = [sel.lat, sel.lng], mx = (a[1] + b[1]) / 2;
      L.polyline([a, [a[0], mx], [b[0], mx], b], { color: '#0056B3', weight: 5, opacity: 0.95 }).addTo(resc.layer);
      resc.map.fitBounds([a, b], { padding: [50, 50], maxZoom: 16 });
      const g = $r('resc-gps-label'); if (g) g.textContent = `GPS · ${sel.lat.toFixed(3)}, ${sel.lng.toFixed(3)} · CASO`;
    }
  }

  function selectRescCase(id) {
    resc.selectedId = id;
    renderRescList();
    renderRescDetail();
  }

  function rescToast(msg) {
    const t = $r('resc-toast'); if (!t) return;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(resc.toastTimer);
    resc.toastTimer = setTimeout(() => t.classList.add('hidden'), 6000);
  }

  function applyRescDecision(item) {
    const rep = state.reports.find(r => r.id === item.id);
    if (!rep) return;
    if (item.decision === 'confirm') {
      rep.fieldState = 'confirmed';
      rep.confirmedAt = Date.now();
      coeLog(rep, 'Confirmación de daño estructural recibida (ficha EDAN)');
    } else {
      rep.fieldState = 'discarded';
      rep.status = 'Descartado en campo';
      coeLog(rep, 'Falsa alarma descartada por brigadista');
    }
    saveReportsToStorage();
    updateGlobalReportBadges();
  }

  // Las falsas alarmas no se sincronizan en pantalla: se aplican en silencio
  function flushDiscards() {
    const d = resc.queue.filter(q => q.decision === 'discard');
    if (!d.length) return;
    d.forEach(applyRescDecision);
    resc.queue = resc.queue.filter(q => q.decision !== 'discard');
    saveRescQueue();
  }

  function decideResc(decision) {
    const rep = pendingRescReports().find(r => r.id === resc.selectedId);
    if (!rep) return;
    resc.queue.push({ id: rep.id, decision, ts: Date.now() });
    saveRescQueue();
    resc.selectedId = null;

    if (decision === 'discard') {
      if (state.isOnline) { flushDiscards(); rescToast(`Falsa alarma ${shortId(rep.id)} descartada y retirada de la ruta.`); }
      else rescToast(`Descarte de ${shortId(rep.id)} guardado en el dispositivo. Se enviará al recuperar la red.`);
      renderRescMode(); renderRescList(); renderRescDetail();
      return;
    }
    if (state.isOnline) {
      startRescSync();
    } else {
      renderRescMode(); renderRescList(); renderRescDetail();
      rescToast(`Confirmación de ${shortId(rep.id)} guardada en el dispositivo. Se sincronizará al recuperar la red.`);
    }
  }

  // Emergencias confirmadas en sesiones anteriores (ya recibidas por el COE)
  function rescHistory() {
    const current = new Set((resc.items || []).map(x => x.id));
    return state.reports
      .filter(r => r.fieldState === 'confirmed' && !current.has(r.id))
      .sort((a, b) => (a.confirmedAt || 0) - (b.confirmedAt || 0));
  }

  function startRescSync() {
    flushDiscards();
    const pending = resc.queue.filter(q => q.decision === 'confirm');
    if (resc.syncing || !pending.length) return;
    resc.syncing = true;
    resc.items = pending.map(q => ({ ...q, st: 'queue' }));
    showRescPanel('sync');
    renderSync();
    let i = 0;
    const step = () => {
      if (!resc.syncing) return;
      if (i >= resc.items.length) {
        coeLogSession('Sincronización recibida', `${resc.items.length} reporte${resc.items.length > 1 ? 's' : ''} confirmado${resc.items.length > 1 ? 's' : ''}`, true);
        resc.syncing = false; renderSync(); return;
      }
      const idx = i;
      resc.items[idx].st = 'uploading'; renderSync();
      resc.timers.push(setTimeout(() => {
        if (!resc.syncing) return;
        applyRescDecision(resc.items[idx]);
        resc.items[idx].st = 'done';
        resc.queue = resc.queue.filter(q => q.id !== resc.items[idx].id);
        saveRescQueue();
        i++; renderSync();
        resc.timers.push(setTimeout(step, 500));
      }, 1800));
    };
    step();
  }

  function stopRescSync() {
    resc.timers.forEach(clearTimeout); resc.timers = [];
    resc.syncing = false;
  }

  function renderSync() {
    const items = resc.items || []; if (!items.length) return;
    const rows = rescHistory().map(r => ({ id: r.id, st: 'done' })).concat(items);
    const total = rows.length, done = rows.filter(x => x.st === 'done').length;
    const part = rows.some(x => x.st === 'uploading') ? 0.5 : 0;
    const pct = Math.round((done + part) / total * 100);
    const finished = done === total;
    $r('sync-sub').textContent = finished ? 'Sincronización completa. El COE confirmó la recepción.' : `Subiendo ${total} reporte${total > 1 ? 's' : ''} al COE…`;
    $r('sync-pct').textContent = pct + '%';
    $r('sync-fill').style.width = pct + '%';
    $r('sync-bar').setAttribute('aria-valuenow', pct);
    $r('sync-net').textContent = state.isOnline ? 'Red disponible' : 'Sin red';
    $r('sync-detail').textContent = finished ? `${total} de ${total} reportes recibidos por el COE.` : `${done} de ${total} reportes recibidos. El siguiente está en transferencia.`;
    const ico = {
      done: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="2"/><path d="M7.5 12.5l3 3 6-6.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      uploading: '<svg class="spin" width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M20 8A8.5 8.5 0 0 0 5 6.5M4 4v3.5h3.5M4 16a8.5 8.5 0 0 0 15 1.5M20 20v-3.5h-3.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      queue: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>'
    };
    const txt = { done: 'Recibido por el COE', uploading: 'Subiendo fotos…', queue: 'En cola' };
    $r('sync-list').innerHTML = rows.map(x => `<li class="sync-row ${x.st}">${ico[x.st]}<strong>${shortId(x.id)}</strong><span>${txt[x.st]}</span></li>`).join('');
  }

  // Cambios de red: offline → modo offline; de nuevo online → sincronización
  function rescOnNetwork(online) {
    if (!online && resc.syncing) stopRescSync();
    if (state.currentView === 'rescatista') renderRescuerConsole();
  }

  document.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-resc-select]');
    if (pick) { selectRescCase(pick.getAttribute('data-resc-select')); return; }
    if (e.target.closest('#btn-resc-confirm')) { decideResc('confirm'); return; }
    if (e.target.closest('#btn-resc-discard')) { decideResc('discard'); return; }
    if (e.target.closest('#btn-resc-back')) { stopRescSync(); resc.items = []; renderRescuerConsole(); }
  });

  // Inicialización al cargar
  updateNetworkUI();
  updateGlobalReportBadges();
  renderOfflineQueuePanel();
})();
