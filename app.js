(() => {
  "use strict";

  const STORAGE_KEY = "plakoro_helper_state_v8";
  const POKEMON_JSON_PATH = "data/pokemon.json";
  const MOVES_JSON_PATH = "data/moves.json";
  const EMOJI_JSON_PATH = "data/emoji.json";
  const MAX_MOVES = 4;
  const DEFAULT_HP = 120;
  const OPPONENT_EVO_STAGES = [150, 180];
  const EMOJI_NAME_ALIASES = { ボスゴドラ: "ボスコドラ" };

  // Application state
  let state = null;
  let emojiCatalog = { pokemon: [], symbols: {} };

  // UI transient state
  let activeMode = "normal"; // "normal" | "both" | "2on2"
  let activeView = "home"; // "home" | "setup" | "battle"
  let setupStep = "pokemon"; // "pokemon" | "moves"
  let setupPlayer = "p1"; // "p1" | "p2" (in 2on2: "p1"=1体目, "p2"=2体目)
  let battleCardsPlayer = "p1"; // "p1" | "p2" (in 2on2: "p1"=1体目, "p2"=2体目)
  let midBattleOpponentEdit = false;
  let activePokemonCategory = "all";
  let pokemonSearchQuery = "";

  // Modal transient state
  let evolvePlayerKey = "p1";
  let evolveUnitIndex = null; // null (1v1) | 0 | 1 (2on2)
  let evolveTargetPokemonId = null;
  let evolveSelectedMoveIds = [];

  let swapPlayerKey = "p1";
  let swapUnitIndex = null; // null (1v1) | 0 | 1 (2on2)
  let swapCardIndex = -1;
  let swapMode = "single"; // "single" | "multi"
  let swapSelectedMoveIds = [];

  // Active animation / timer handles
  const hpAnimFrames = { p1: null, p2: null, "p1-0": null, "p1-1": null, "p2-0": null, "p2-1": null };
  let turnRouletteTimer = null;
  let turnRoulettePhase = "idle"; // "idle" | "rolling" | "decided"
  let pokeRouletteTimer = null;
  let pokeRoulettePhase = "idle"; // "idle" | "rolling" | "decided"
  let pokeRouletteWinner = null;

  // =========================================================================
  // DOM & Generic Helpers
  // =========================================================================
  const $ = (id) => document.getElementById(id);

  function el(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== "") node.textContent = text;
    return node;
  }

  function renderEmptyMessage(container, text) {
    container.innerHTML = "";
    container.appendChild(el("div", "cards-empty", text));
  }

  function normalizePositiveInt(value, fallback) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function findPokemonById(id) {
    if (!id || !state) return null;
    return state.catalog.pokemon.find((p) => p.id === id) || null;
  }

  function findMoveById(id) {
    if (!id || !state) return null;
    return state.catalog.moves.find((m) => m.id === id) || null;
  }

  function getNextEvolutionPokemon(pokemonId) {
    const current = findPokemonById(pokemonId);
    return current?.evolvesTo ? findPokemonById(current.evolvesTo) : null;
  }

  function isMoveUsableByPokemon(move, pokemonObj) {
    if (!pokemonObj || !Array.isArray(move.pokemon) || move.pokemon.length === 0) return true;
    return move.pokemon.includes(pokemonObj.id) || move.pokemon.includes(pokemonObj.name);
  }

  function getUsableMovesForPokemon(pokemonObj) {
    return pokemonObj
      ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, pokemonObj))
      : state.catalog.moves;
  }

  function toggleMoveSelection(selectedIds, moveId, maxMessage) {
    const pos = selectedIds.indexOf(moveId);
    if (pos === -1) {
      if (selectedIds.length >= MAX_MOVES) {
        showToast(maxMessage);
        return false;
      }
      selectedIds.push(moveId);
    } else {
      selectedIds.splice(pos, 1);
    }
    return true;
  }

  function showToast(message) {
    const container = $("toast-container");
    if (!container) return;
    const node = el("div", "toast", message);
    container.appendChild(node);
    setTimeout(() => node.remove(), 2400);
  }

  function restartAnimation(node, className) {
    if (!node) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }

  function runDeceleratingRoulette(delays, { onTick, onFinish, setTimer }) {
    let stepIdx = 0;
    const step = () => {
      if (stepIdx >= delays.length - 1) {
        onFinish();
        return;
      }
      onTick(stepIdx);
      const waitMs = delays[stepIdx];
      stepIdx += 1;
      setTimer(setTimeout(step, waitMs));
    };
    step();
  }

  // =========================================================================
  // Mode & Catalog / State Persistence
  // =========================================================================
  const isBothMode = () => activeMode === "both";
  const is2on2Mode = () => activeMode === "2on2";
  const hasDualSetupTabs = () => isBothMode() || is2on2Mode();
  const getActive2on2UnitIndex = () => (battleCardsPlayer === "p2" ? 1 : 0);

  function getSetupFor(playerKey) {
    if (is2on2Mode()) return playerKey === "p2" ? state.setup2on2[1] : state.setup2on2[0];
    return playerKey === "p2" ? state.setupP2 : state.setup;
  }

  function normalizePokemonList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map((p, idx) => ({
      id: String(p.id || `poke-${idx}`),
      name: String(p.name || `ポケモン ${idx + 1}`),
      hp: normalizePositiveInt(p.hp, DEFAULT_HP),
      categories: Array.isArray(p.categories) ? p.categories.map(String) : [],
      selectableAtStart: p.selectableAtStart !== false,
      evolvesTo: p.evolvesTo ? String(p.evolvesTo) : null,
      image: String(p.image || ""),
      note: String(p.note || "")
    }));
  }

  function normalizeMovesList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map((m, idx) => {
      const rawTargets = Array.isArray(m.pokemon)
        ? m.pokemon
        : Array.isArray(m.pokemonIds)
          ? m.pokemonIds
          : [];
      return {
        id: String(m.id || `move-${idx}`),
        name: String(m.name || `わざ ${idx + 1}`),
        pokemon: rawTargets.map((x) => String(x).trim()).filter(Boolean),
        image: String(m.image || ""),
        note: String(m.note || ""),
        type: String(m.type || ""),
        cost: Array.isArray(m.cost) ? m.cost.map(String) : [],
        damage: String(m.damage || ""),
        effect: String(m.effect || ""),
        poseEffects: Array.isArray(m.poseEffects)
          ? m.poseEffects.map((pe) => ({
              poses: Array.isArray(pe?.poses) ? pe.poses.map(String) : [],
              text: String(pe?.text || "")
            }))
          : []
      };
    });
  }

  async function fetchCatalogFromJson() {
    const [pokeRes, moveRes, emojiRes] = await Promise.all([
      fetch(POKEMON_JSON_PATH, { cache: "no-cache" }),
      fetch(MOVES_JSON_PATH, { cache: "no-cache" }),
      fetch(EMOJI_JSON_PATH, { cache: "no-cache" }).catch(() => null)
    ]);
    if (!pokeRes.ok) throw new Error(`pokemon.json load failed (${pokeRes.status})`);
    if (!moveRes.ok) throw new Error(`moves.json load failed (${moveRes.status})`);

    const [pokeData, moveData] = await Promise.all([pokeRes.json(), moveRes.json()]);
    if (emojiRes?.ok) {
      try {
        const parsedEmoji = await emojiRes.json();
        emojiCatalog = {
          pokemon: Array.isArray(parsedEmoji?.pokemon) ? parsedEmoji.pokemon : [],
          symbols: parsedEmoji?.symbols || {}
        };
      } catch {
        // Keep empty fallback when emoji.json is invalid
      }
    }

    return {
      pokemon: normalizePokemonList(Array.isArray(pokeData) ? pokeData : pokeData?.pokemon),
      moves: normalizeMovesList(Array.isArray(moveData) ? moveData : moveData?.moves)
    };
  }

  function makeBattleCard(move, idPrefix, { used = false, sealed = false } = {}) {
    return {
      id: `${idPrefix}-${move.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      catalogMoveId: move.id,
      name: move.name,
      image: move.image,
      note: move.note,
      used: Boolean(used),
      sealed: Boolean(sealed)
    };
  }

  function buildBattlePlayerFromSetup(catalog, setup, playerKey) {
    const poke = setup?.pokemonId ? catalog.pokemon.find((p) => p.id === setup.pokemonId) || null : null;
    const initialHp = poke ? normalizePositiveInt(poke.hp, DEFAULT_HP) : DEFAULT_HP;
    const moveIds = Array.isArray(setup?.moveIds) ? setup.moveIds : [];
    const cards = moveIds
      .map((moveId) => catalog.moves.find((m) => m.id === moveId))
      .filter(Boolean)
      .map((m, idx) => makeBattleCard(m, `${playerKey}-init-${idx}`));

    const resolvedName = poke ? poke.name : playerKey === "p2" ? "相手" : "自分";
    return {
      name: resolvedName,
      startName: resolvedName,
      pokemonId: poke ? poke.id : null,
      pokemonImage: poke ? poke.image : "",
      initialHp,
      hp: initialHp,
      cards
    };
  }

  function buildDefaultOpponentState(initialHp = DEFAULT_HP) {
    const hp = normalizePositiveInt(initialHp, DEFAULT_HP);
    return { name: "相手", startName: "相手", pokemonId: null, pokemonImage: "", initialHp: hp, hp, cards: [] };
  }

  function buildStarterSetup(catalog) {
    const firstPoke = catalog.pokemon.find((p) => p.selectableAtStart !== false) || null;
    return {
      pokemonId: firstPoke ? firstPoke.id : null,
      moveIds: catalog.moves
        .filter((m) => isMoveUsableByPokemon(m, firstPoke))
        .slice(0, MAX_MOVES)
        .map((m) => m.id)
    };
  }

  function buildDefaultState(catalogInput) {
    const catalog = catalogInput || { pokemon: [], moves: [] };
    const setup = buildStarterSetup(catalog);
    const setupP2 = { pokemonId: null, moveIds: [] };
    const setup2on2 = [
      { pokemonId: setup.pokemonId, moveIds: [...setup.moveIds] },
      { pokemonId: null, moveIds: [] }
    ];

    return {
      catalog,
      setup,
      setupP2,
      setup2on2,
      history: [],
      battle: {
        firstPlayer: "p1",
        standby: false,
        opponentFlipped: true,
        historyRecorded: false,
        p1: buildBattlePlayerFromSetup(catalog, setup, "p1"),
        p2: buildDefaultOpponentState(DEFAULT_HP)
      },
      battle2on2: {
        p1: setup2on2.map((slot, idx) => buildBattlePlayerFromSetup(catalog, slot, `p1-${idx}`)),
        p2: [buildDefaultOpponentState(DEFAULT_HP), buildDefaultOpponentState(DEFAULT_HP)]
      }
    };
  }

  function sanitizeSetupSlot(raw, catalog, fallback) {
    const validPokeId =
      raw?.pokemonId && catalog.pokemon.some((pk) => pk.id === raw.pokemonId && pk.selectableAtStart !== false)
        ? raw.pokemonId
        : fallback.pokemonId;
    const validMoveIds = Array.isArray(raw?.moveIds)
      ? raw.moveIds.filter((id) => catalog.moves.some((m) => m.id === id)).slice(0, MAX_MOVES)
      : [...fallback.moveIds];
    return { pokemonId: validPokeId, moveIds: validMoveIds };
  }

  function hydrateBattlePlayer(raw, catalog, fallbackPlayer, idPrefix, defaultName) {
    if (!raw || typeof raw !== "object") return fallbackPlayer;
    const initialHp = normalizePositiveInt(raw.initialHp, DEFAULT_HP);
    const hp = Number.isFinite(Number(raw.hp)) ? Math.max(0, Math.floor(Number(raw.hp))) : initialHp;
    const matchedPoke = raw.pokemonId ? catalog.pokemon.find((pk) => pk.id === raw.pokemonId) : null;
    const name = typeof raw.name === "string" ? raw.name : defaultName;
    const rawCards = Array.isArray(raw.cards) ? raw.cards : [];

    return {
      name,
      startName: typeof raw.startName === "string" && raw.startName ? raw.startName : name,
      pokemonId: raw.pokemonId || null,
      pokemonImage: matchedPoke ? matchedPoke.image : String(raw.pokemonImage || ""),
      initialHp,
      hp,
      cards: rawCards.map((c, idx) => {
        const matchedMove = c.catalogMoveId ? catalog.moves.find((m) => m.id === c.catalogMoveId) : null;
        return {
          id: String(c.id || `${idPrefix}-card-${idx}`),
          catalogMoveId: c.catalogMoveId || null,
          name: matchedMove ? matchedMove.name : String(c.name || `わざ ${idx + 1}`),
          image: matchedMove ? matchedMove.image : String(c.image || ""),
          note: matchedMove ? matchedMove.note : String(c.note || ""),
          used: Boolean(c.used),
          sealed: Boolean(c.sealed)
        };
      })
    };
  }

  function normalizeHistoryList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList
      .filter((item) => item && typeof item === "object")
      .map((item, idx) => ({
        id: String(item.id || `hist-${idx}`),
        firstPlayer: item.firstPlayer === "p2" ? "p2" : "p1",
        result: item.result === "lose" ? "lose" : "win",
        p1StartName: String(item.p1StartName || item.p1EndName || "自分"),
        p1EndName: String(item.p1EndName || item.p1StartName || "自分"),
        p2StartName: String(item.p2StartName || item.p2EndName || "相手"),
        p2EndName: String(item.p2EndName || item.p2StartName || "相手")
      }));
  }

  function loadState(jsonCatalog) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return buildDefaultState(jsonCatalog);
      const parsed = JSON.parse(raw);
      const catalog = jsonCatalog || { pokemon: [], moves: [] };
      const fallback = buildDefaultState(catalog);

      const setup = sanitizeSetupSlot(parsed?.setup, catalog, fallback.setup);
      const setupP2 = sanitizeSetupSlot(parsed?.setupP2, catalog, { pokemonId: null, moveIds: [] });
      const raw2on2 = Array.isArray(parsed?.setup2on2) ? parsed.setup2on2 : [];
      const setup2on2 = [0, 1].map((idx) => sanitizeSetupSlot(raw2on2[idx], catalog, fallback.setup2on2[idx]));

      const p1 = hydrateBattlePlayer(
        parsed?.battle?.p1,
        catalog,
        buildBattlePlayerFromSetup(catalog, setup, "p1"),
        "p1",
        "自分"
      );
      const p2 = hydrateBattlePlayer(
        parsed?.battle?.p2,
        catalog,
        buildDefaultOpponentState(DEFAULT_HP),
        "p2",
        "相手"
      );
      const b2on2 = parsed?.battle2on2;
      const battle2on2 = {
        p1: [0, 1].map((idx) =>
          hydrateBattlePlayer(
            b2on2?.p1?.[idx],
            catalog,
            buildBattlePlayerFromSetup(catalog, setup2on2[idx], `p1-${idx}`),
            `p1-${idx}`,
            `${idx + 1}体目`
          )
        ),
        p2: [0, 1].map((idx) =>
          hydrateBattlePlayer(
            b2on2?.p2?.[idx],
            catalog,
            buildDefaultOpponentState(DEFAULT_HP),
            `p2-${idx}`,
            `相手${idx + 1}`
          )
        )
      };

      return {
        catalog,
        setup,
        setupP2,
        setup2on2,
        history: normalizeHistoryList(parsed?.history),
        battle: {
          firstPlayer: parsed?.battle?.firstPlayer === "p2" ? "p2" : "p1",
          standby: Boolean(parsed?.battle?.standby),
          opponentFlipped: parsed?.battle?.opponentFlipped !== false,
          historyRecorded: Boolean(parsed?.battle?.historyRecorded),
          p1,
          p2
        },
        battle2on2
      };
    } catch {
      return buildDefaultState(jsonCatalog);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          setup: state.setup,
          setupP2: state.setupP2,
          setup2on2: state.setup2on2,
          history: state.history,
          battle: state.battle,
          battle2on2: state.battle2on2
        })
      );
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  function resetBattleStatesFromSetup() {
    if (is2on2Mode()) {
      state.battle2on2.p1 = state.setup2on2.map((slot, idx) =>
        buildBattlePlayerFromSetup(state.catalog, slot, `p1-${idx}`)
      );
      state.battle2on2.p2 = [buildDefaultOpponentState(DEFAULT_HP), buildDefaultOpponentState(DEFAULT_HP)];
    } else {
      state.battle.p1 = buildBattlePlayerFromSetup(state.catalog, state.setup, "p1");
      state.battle.p2 = isBothMode()
        ? buildBattlePlayerFromSetup(state.catalog, state.setupP2, "p2")
        : buildDefaultOpponentState(DEFAULT_HP);
    }
    state.battle.standby = false;
    state.battle.historyRecorded = false;
  }

  // =========================================================================
  // Shared DOM Builders
  // =========================================================================
  function createPlaceholderElement(tagText, name, note) {
    const wrap = el("div", "move-card-placeholder");
    wrap.appendChild(el("span", "placeholder-tag", tagText));
    wrap.appendChild(el("div", "placeholder-title", name));
    if (note) wrap.appendChild(el("div", "placeholder-note", note));
    return wrap;
  }

  function renderAvatarInto(containerEl, imageUrl, fallbackName, fallbackLen = 3) {
    if (!containerEl) return;
    containerEl.innerHTML = "";
    if (!imageUrl) {
      containerEl.textContent = fallbackName.slice(0, fallbackLen);
      return;
    }
    const img = el("img");
    img.src = imageUrl;
    img.alt = fallbackName;
    img.onerror = () => {
      containerEl.textContent = fallbackName.slice(0, fallbackLen);
    };
    containerEl.appendChild(img);
  }

  function createSelectableMoveCard(
    move,
    { badgeText = "", badgeClass = "card-selected-badge", isSelected = false, isDimmed = false, showNote = false, onClick }
  ) {
    const cardEl = el("article", "move-card");
    if (isSelected) cardEl.classList.add("is-selected");
    if (isDimmed) cardEl.classList.add("is-used");
    cardEl.addEventListener("click", onClick);

    if (badgeText) cardEl.appendChild(el("span", badgeClass, badgeText));

    let zoomBtn = null;
    const mediaEl = el("div", "move-card-media");
    if (move.image) {
      const img = el("img");
      img.src = move.image;
      img.alt = move.name;
      img.loading = "lazy";
      img.onerror = () => {
        if (zoomBtn) zoomBtn.hidden = true;
        mediaEl.innerHTML = "";
        mediaEl.appendChild(createPlaceholderElement("わざカード", move.name, move.note));
      };
      mediaEl.appendChild(img);
    } else {
      mediaEl.appendChild(createPlaceholderElement("わざカード", move.name, move.note));
    }
    cardEl.appendChild(mediaEl);

    const captionEl = el("div", "move-card-caption");
    const captionRow = el("div", "move-card-caption-row");
    const nameEl = el("div", "move-card-name", move.name);
    nameEl.title = move.name;
    captionRow.appendChild(nameEl);

    if (move.image) {
      zoomBtn = el("button", "card-zoom-inline-btn", "🔍");
      zoomBtn.type = "button";
      zoomBtn.title = "拡大表示";
      zoomBtn.setAttribute("aria-label", `${move.name}を拡大表示`);
      zoomBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openZoomModal(move.name, move.image, move.note, move);
      });
      captionRow.appendChild(zoomBtn);
    }

    captionEl.appendChild(captionRow);
    if (showNote && move.note) captionEl.appendChild(el("div", "move-card-note", move.note));
    cardEl.appendChild(captionEl);
    return cardEl;
  }

  function bindFilterPills(containerId, dataAttr, onChange) {
    const pills = document.querySelectorAll(`#${containerId} .filter-pill`);
    pills.forEach((pill) => {
      pill.addEventListener("click", () => {
        const value = pill.dataset[dataAttr] || "all";
        pills.forEach((p) => p.classList.toggle("is-active", p.dataset[dataAttr] === value));
        onChange(value);
      });
    });
  }

  // =========================================================================
  // View Switching, Mode Selection & Turn Order Roulette
  // =========================================================================
  function selectMode(modeName) {
    if (!["normal", "both", "2on2"].includes(modeName)) return;
    activeMode = modeName;
    setupPlayer = "p1";
    battleCardsPlayer = "p1";
    midBattleOpponentEdit = false;
    setupStep = "pokemon";
    switchView("setup");
  }

  function selectSetupPlayer(playerKey) {
    setupPlayer = playerKey === "p2" && hasDualSetupTabs() ? "p2" : "p1";
    setupStep = "pokemon";
    renderSetupView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openOpponentSetupMidBattle() {
    if (!isBothMode()) return;
    midBattleOpponentEdit = true;
    setupPlayer = "p2";
    setupStep = "pokemon";
    switchView("setup");
  }

  function applyOpponentSetupMidBattle() {
    const prevP2 = state.battle.p2;
    const nextP2 = buildBattlePlayerFromSetup(state.catalog, state.setupP2, "p2");
    const damageTaken = Math.max(0, prevP2.initialHp - prevP2.hp);
    nextP2.hp = Math.max(0, nextP2.initialHp - damageTaken);
    state.battle.p2 = nextP2;
    midBattleOpponentEdit = false;
    battleCardsPlayer = "p2";
    saveState();
    switchView("battle");
  }

  function switchView(viewName) {
    activeView = viewName === "home" || viewName === "battle" ? viewName : "setup";
    if (activeView !== "setup") midBattleOpponentEdit = false;
    if (!hasDualSetupTabs()) {
      setupPlayer = "p1";
      battleCardsPlayer = "p1";
    }

    const isHome = activeView === "home";
    const isSetup = activeView === "setup";
    const isBattle = activeView === "battle";

    const headerEl = $("app-header");
    if (headerEl) headerEl.hidden = isHome;
    const homeEl = $("view-home");
    if (homeEl) homeEl.hidden = !isHome;
    $("view-setup").hidden = !isSetup;
    $("view-battle").hidden = !isBattle;

    const tabSetup = $("tab-setup");
    const tabBattle = $("tab-battle");
    tabSetup.classList.toggle("is-active", isSetup);
    tabSetup.setAttribute("aria-selected", String(isSetup));
    tabBattle.classList.toggle("is-active", isBattle);
    tabBattle.setAttribute("aria-selected", String(isBattle));

    if (isHome) {
      closeTurnRoulette();
      closePokeRoulette();
      renderHomeHistoryCount();
      return;
    }
    if (isSetup) renderSetupView();
    else renderBattleView();
  }

  function handleSetupReadyClick() {
    if (midBattleOpponentEdit && isBothMode()) {
      applyOpponentSetupMidBattle();
      return;
    }
    if (hasDualSetupTabs()) {
      const otherKey = setupPlayer === "p1" ? "p2" : "p1";
      if (!getSetupFor(otherKey).pokemonId) {
        selectSetupPlayer(otherKey);
        return;
      }
    }
    startBattleFromSetup();
  }

  function startBattleFromSetup() {
    if (midBattleOpponentEdit && isBothMode()) {
      applyOpponentSetupMidBattle();
      return;
    }
    resetBattleStatesFromSetup();
    battleCardsPlayer = "p1";
    saveState();
    switchView("battle");
  }

  function setBattleStandby(isStandby) {
    state.battle.standby = Boolean(isStandby);
    saveState();
    renderBattleView();
  }

  function closeTurnRoulette() {
    if (turnRouletteTimer) {
      clearTimeout(turnRouletteTimer);
      turnRouletteTimer = null;
    }
    turnRoulettePhase = "idle";
    const overlay = $("turn-roulette-overlay");
    if (overlay) overlay.hidden = true;
  }

  function rollTurnOrder() {
    if (turnRoulettePhase === "rolling") return;
    closeTurnRoulette();
    restartAnimation($(is2on2Mode() ? "btn-roll-turn-2on2" : "btn-roll-turn"), "is-rolling");

    const winner = Math.random() < 0.5 ? "p1" : "p2";
    const overlay = $("turn-roulette-overlay");
    const card = overlay?.querySelector(".turn-roulette-card");
    const statusEl = $("turn-roulette-status");
    const centerEl = $("turn-roulette-center");
    const resultEl = $("turn-roulette-result");
    const hintEl = $("turn-roulette-hint");
    const slotP1 = overlay?.querySelector('[data-slot="p1"]');
    const slotP2 = overlay?.querySelector('[data-slot="p2"]');

    if (!overlay || !slotP1 || !slotP2) {
      state.battle.firstPlayer = winner;
      saveState();
      renderTurnBadges({ animate: true });
      return;
    }

    turnRoulettePhase = "rolling";
    card.classList.remove("is-decided");
    statusEl.textContent = "先攻・後攻 抽選中...";
    centerEl.textContent = "🎲";
    centerEl.classList.add("is-spinning");
    resultEl.hidden = true;
    resultEl.textContent = "";
    hintEl.hidden = true;
    slotP1.classList.remove("is-active", "is-winner");
    slotP2.classList.remove("is-active", "is-winner");
    overlay.hidden = false;

    const delays =
      Math.random() < 0.5
        ? [65, 70, 80, 90, 105, 125, 150, 185, 230]
        : [60, 65, 70, 80, 90, 105, 125, 150, 185, 230];
    let current = (delays.length - 1) % 2 === 0 ? winner : winner === "p1" ? "p2" : "p1";

    runDeceleratingRoulette(delays, {
      setTimer: (id) => {
        turnRouletteTimer = id;
      },
      onTick: () => {
        slotP1.classList.toggle("is-active", current === "p1");
        slotP2.classList.toggle("is-active", current === "p2");
        current = current === "p1" ? "p2" : "p1";
      },
      onFinish: () => {
        turnRoulettePhase = "decided";
        state.battle.firstPlayer = winner;
        saveState();

        card.classList.add("is-decided");
        statusEl.textContent = "✨ 先攻決定！";
        centerEl.classList.remove("is-spinning");
        centerEl.textContent = winner === "p1" ? "◀" : "▶";
        slotP1.classList.remove("is-active");
        slotP2.classList.remove("is-active");
        (winner === "p1" ? slotP1 : slotP2).classList.add("is-winner");
        resultEl.textContent = winner === "p1" ? "自分 が先攻！" : "相手 が先攻！";
        resultEl.hidden = false;
        hintEl.hidden = false;
        renderTurnBadges({ animate: true });
      }
    });
  }

  function swapTurnOrder() {
    state.battle.firstPlayer = state.battle.firstPlayer === "p1" ? "p2" : "p1";
    saveState();
    renderTurnBadges({ animate: true });
  }

  function renderTurnBadges({ animate = false } = {}) {
    const first = state.battle.firstPlayer || "p1";
    for (const key of ["p1", "p2"]) {
      document.querySelectorAll(`.score-side[data-player="${key}"]`).forEach((sideEl) => {
        const badge = sideEl.querySelector('[data-role="turn-badge"]');
        const isFirst = first === key;
        if (badge) {
          badge.textContent = isFirst ? "先行" : "後攻";
          badge.classList.toggle("is-first", isFirst);
          badge.classList.remove("is-first-flash");
          if (animate && isFirst) restartAnimation(badge, "is-first-flash");
        }
        sideEl.classList.remove("is-turn-flash");
        if (animate && isFirst) restartAnimation(sideEl, "is-turn-flash");
      });
    }
  }

  // =========================================================================
  // Setup Screen & Random Pokemon Roulette
  // =========================================================================
  function renderSetupPlayerTabs() {
    const bar = $("setup-player-bar");
    if (!bar) return;
    const showTabs = hasDualSetupTabs();
    bar.hidden = !showTabs;
    if (!showTabs) return;

    const twoMode = is2on2Mode();
    const label1 = $("setup-tab-p1-label");
    const label2 = $("setup-tab-p2-label");
    if (label1) label1.textContent = twoMode ? "1体目" : "自分";
    if (label2) label2.textContent = twoMode ? "2体目" : "相手（任意）";

    document.querySelectorAll("#setup-player-tabs .player-switch-tab").forEach((tab) => {
      const isActive = tab.dataset.setupPlayer === setupPlayer;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    const formatSub = (slot, emptyLabel) => {
      const poke = findPokemonById(slot.pokemonId);
      if (poke) return `${poke.name} (${slot.moveIds.length}枚)`;
      return slot.moveIds.length > 0 ? `技 ${slot.moveIds.length}枚` : emptyLabel;
    };
    const p1Sub = $("setup-tab-p1-sub");
    const p2Sub = $("setup-tab-p2-sub");
    if (p1Sub) p1Sub.textContent = formatSub(getSetupFor("p1"), "未選択");
    if (p2Sub) p2Sub.textContent = formatSub(getSetupFor("p2"), twoMode ? "未選択" : "未設定");

    const quickBtn = $("btn-setup-quick-battle");
    if (quickBtn) quickBtn.textContent = midBattleOpponentEdit ? "対戦へ反映" : "対戦へ ▶";
  }

  function renderSetupView() {
    renderSetupPlayerTabs();
    renderSetupSummary();
    renderSetupStep();
    renderSetupPokemonGrid();
    renderSetupMovesGrid();
  }

  function renderSetupStep() {
    $("setup-step-pokemon").hidden = setupStep !== "pokemon";
    $("setup-step-moves").hidden = setupStep !== "moves";
  }

  function goToSetupStep(step) {
    setupStep = step === "moves" ? "moves" : "pokemon";
    renderSetupStep();
    renderSetupPlayerTabs();
    renderSetupSummary();
    if (setupStep === "moves") renderSetupMovesGrid();
    else renderSetupPokemonGrid();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderSetupSummary() {
    const currentSetup = getSetupFor(setupPlayer);
    const isP2 = setupPlayer === "p2";
    const twoMode = is2on2Mode();
    const poke = findPokemonById(currentSetup.pokemonId);
    const pokeName = poke
      ? poke.name
      : twoMode
        ? `${isP2 ? "2体目" : "1体目"} 未選択`
        : isP2
          ? "相手ポケモン未設定"
          : "ポケモン未選択";
    const moveCount = currentSetup.moveIds.length;

    $("setup-poke-name").textContent = pokeName;
    $("setup-hp").textContent = `HP ${poke ? poke.hp : DEFAULT_HP}`;
    $("setup-moves-count").textContent = `技 ${moveCount} / ${MAX_MOVES}枚`;
    $("setup-moves-poke-name").textContent = pokeName;
    $("setup-moves-selected-pill").textContent = `選択中: ${moveCount} / ${MAX_MOVES}枚`;

    const clearOppBtn = $("btn-clear-opponent-poke");
    if (clearOppBtn) clearOppBtn.hidden = !(isBothMode() && isP2 && Boolean(currentSetup.pokemonId));

    const startBtn = $("btn-start-battle");
    if (startBtn) startBtn.textContent = midBattleOpponentEdit ? "対戦へ反映" : "準備完了";

    const fallbackLabel = twoMode ? (isP2 ? "2体目" : "1体目") : isP2 ? "相手" : "自分";
    renderAvatarInto($("setup-avatar"), poke?.image || "", poke?.name || fallbackLabel);
    renderAvatarInto($("setup-moves-avatar"), poke?.image || "", poke?.name || fallbackLabel);
  }

  function getFilteredSetupPokemonList() {
    const query = pokemonSearchQuery.trim().toLowerCase();
    return state.catalog.pokemon.filter((poke) => {
      if (poke.selectableAtStart === false) return false;
      const catMatch = activePokemonCategory === "all" || poke.categories.includes(activePokemonCategory);
      const queryMatch =
        !query || poke.name.toLowerCase().includes(query) || poke.note.toLowerCase().includes(query);
      return catMatch && queryMatch;
    });
  }

  function applyPokemonSelectionToSetup(poke) {
    const currentSetup = getSetupFor(setupPlayer);
    currentSetup.pokemonId = poke.id;
    currentSetup.moveIds = currentSetup.moveIds.filter((moveId) => {
      const move = findMoveById(moveId);
      return move ? isMoveUsableByPokemon(move, poke) : false;
    });
    saveState();
    goToSetupStep("moves");
  }

  function closePokeRoulette() {
    if (pokeRouletteTimer) {
      clearTimeout(pokeRouletteTimer);
      pokeRouletteTimer = null;
    }
    pokeRoulettePhase = "idle";
    pokeRouletteWinner = null;
    const overlay = $("poke-roulette-overlay");
    if (overlay) overlay.hidden = true;
  }

  function confirmRandomPokemon() {
    if (!pokeRouletteWinner) return;
    const chosen = pokeRouletteWinner;
    closePokeRoulette();
    applyPokemonSelectionToSetup(chosen);
  }

  function rollRandomPokemon() {
    if (pokeRoulettePhase === "rolling") return;
    const pool = getFilteredSetupPokemonList();
    if (pool.length === 0) {
      showToast("条件に一致するポケモンがありません。絞り込みを解除してください。");
      return;
    }

    closePokeRoulette();
    const winner = pool[Math.floor(Math.random() * pool.length)];
    pokeRouletteWinner = winner;

    const overlay = $("poke-roulette-overlay");
    const card = overlay?.querySelector(".poke-roulette-card");
    const statusEl = $("poke-roulette-status");
    const avatarEl = $("poke-roulette-avatar");
    const nameEl = $("poke-roulette-name");
    const hpEl = $("poke-roulette-hp");
    const actionsEl = $("poke-roulette-actions");
    if (!overlay || !card || !avatarEl) {
      confirmRandomPokemon();
      return;
    }

    pokeRoulettePhase = "rolling";
    card.classList.remove("is-decided");
    statusEl.textContent = "ポケモン抽選中...";
    hpEl.textContent = "";
    actionsEl.hidden = true;
    overlay.hidden = false;

    const showCandidate = (poke) => {
      renderAvatarInto(avatarEl, poke.image, poke.name, 4);
      nameEl.textContent = poke.name;
      restartAnimation(avatarEl, "is-tick");
    };

    const delays = [55, 60, 65, 75, 85, 100, 120, 145, 175, 210, 260];
    let lastId = null;

    runDeceleratingRoulette(delays, {
      setTimer: (id) => {
        pokeRouletteTimer = id;
      },
      onTick: () => {
        let pick = pool[Math.floor(Math.random() * pool.length)];
        if (pool.length > 1 && pick.id === lastId) {
          pick = pool[(pool.indexOf(pick) + 1) % pool.length];
        }
        lastId = pick.id;
        showCandidate(pick);
      },
      onFinish: () => {
        pokeRoulettePhase = "decided";
        showCandidate(winner);
        card.classList.add("is-decided");
        statusEl.textContent = "✨ キミに決めた！ ✨";
        hpEl.textContent = `初期HP ${winner.hp}`;
        actionsEl.hidden = false;
      }
    });
  }

  function createRandomPokemonTile() {
    const card = el("article", "pokemon-card is-image-only is-random-tile");
    card.title = "ランダムに選ぶ";
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-label", "ポケモンをランダムに選ぶ");
    card.addEventListener("click", rollRandomPokemon);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        rollRandomPokemon();
      }
    });

    const media = el("div", "pokemon-random-media");
    media.appendChild(el("span", "pokemon-random-mark", "？"));
    media.appendChild(el("span", "pokemon-random-label", "ランダム"));
    card.appendChild(media);
    return card;
  }

  function renderSetupPokemonGrid() {
    const gridEl = $("setup-pokemon-grid");
    const currentSetup = getSetupFor(setupPlayer);
    const list = getFilteredSetupPokemonList();

    if (list.length === 0) {
      renderEmptyMessage(gridEl, "条件に一致するポケモンが見つかりません。");
      return;
    }

    gridEl.innerHTML = "";
    list.forEach((poke) => {
      const cardEl = el("article", "pokemon-card is-image-only");
      if (poke.id === currentSetup.pokemonId) cardEl.classList.add("is-selected");
      cardEl.title = `${poke.name}（HP ${poke.hp}）`;
      cardEl.setAttribute("aria-label", poke.name);
      cardEl.addEventListener("click", () => applyPokemonSelectionToSetup(poke));

      const mediaEl = el("div", "pokemon-card-media");
      if (poke.image) {
        const img = el("img");
        img.src = poke.image;
        img.alt = poke.name;
        img.loading = "lazy";
        img.onerror = () => {
          mediaEl.innerHTML = "";
          mediaEl.appendChild(createPlaceholderElement("ポケモン", poke.name, ""));
        };
        mediaEl.appendChild(img);
      } else {
        mediaEl.appendChild(createPlaceholderElement("ポケモン", poke.name, ""));
      }
      cardEl.appendChild(mediaEl);
      gridEl.appendChild(cardEl);
    });

    gridEl.appendChild(createRandomPokemonTile());
  }

  function renderSetupMovesGrid() {
    const gridEl = $("setup-moves-grid");
    const currentSetup = getSetupFor(setupPlayer);
    const selectedPoke = findPokemonById(currentSetup.pokemonId);
    const list = getUsableMovesForPokemon(selectedPoke);

    if (list.length === 0) {
      renderEmptyMessage(gridEl, `${selectedPoke ? selectedPoke.name : "選択ポケモン"} 用の技カードがありません。`);
      return;
    }

    gridEl.innerHTML = "";
    list.forEach((move) => {
      const selectedIdx = currentSetup.moveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      gridEl.appendChild(
        createSelectableMoveCard(move, {
          isSelected,
          badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
          showNote: true,
          onClick: () => {
            const changed = toggleMoveSelection(
              currentSetup.moveIds,
              move.id,
              `技カードは${MAX_MOVES}種類まで選択できます（選択中の技を外してから選んでください）`
            );
            if (!changed) return;
            saveState();
            renderSetupPlayerTabs();
            renderSetupSummary();
            renderSetupMovesGrid();
          }
        })
      );
    });
  }

  // =========================================================================
  // Battle Screen: HP Logic & Animations (No Upper Cap on Healing)
  // =========================================================================
  const getBattlePanel = (playerKey) =>
    document.querySelector(`#top-scoreboard .score-side[data-player="${playerKey}"]`);

  const get2on2UnitCard = (side, index) =>
    document.querySelector(
      `#top-scoreboard-2on2 .unit-2on2-card[data-unit-side="${side}"][data-unit-index="${index}"]`
    );

  function applyHpDisplay(containerEl, player) {
    if (!containerEl || !player) return;
    containerEl.classList.toggle("is-zero", player.hp === 0);

    const hpEl = containerEl.querySelector('[data-role="hp-current"]');
    if (hpEl) {
      hpEl.textContent = String(player.hp);
      hpEl.classList.toggle("is-zero", player.hp === 0);
      hpEl.classList.toggle("is-overhealed", player.hp > player.initialHp);
    }

    const statusEl = containerEl.querySelector('[data-role="hp-status"]');
    if (statusEl) {
      statusEl.className = "score-hp-badge";
      if (player.hp === 0) {
        statusEl.textContent = "ひんし";
        statusEl.classList.add("ko");
        statusEl.hidden = false;
      } else {
        statusEl.hidden = true;
      }
    }
  }

  function playHpEffectOnContainer(containerEl, frameKey, fromHp, toHp, { isEvolution = false } = {}) {
    if (!containerEl) return;

    const hpEl = containerEl.querySelector('[data-role="hp-current"]');
    const floatEl = containerEl.querySelector('[data-role="hp-delta-float"]');
    const diff = toHp - fromHp;

    if (hpAnimFrames[frameKey]) {
      cancelAnimationFrame(hpAnimFrames[frameKey]);
      hpAnimFrames[frameKey] = null;
    }

    if (isEvolution) restartAnimation(containerEl, "is-evolving");

    if (floatEl && diff !== 0) {
      floatEl.className = "hp-delta-float";
      void floatEl.offsetWidth;
      const sign = diff > 0 ? `+${diff}` : String(diff);
      floatEl.textContent = isEvolution && diff > 0 ? `${sign} ✨` : sign;
      floatEl.classList.add(
        isEvolution && diff > 0 ? "is-evolve-burst" : diff > 0 ? "is-up" : "is-down"
      );
    }

    if (hpEl && diff !== 0) {
      hpEl.classList.remove("is-hp-up", "is-hp-down");
      void hpEl.offsetWidth;
      hpEl.classList.add(diff > 0 ? "is-hp-up" : "is-hp-down");
    }

    if (isEvolution && hpEl && diff !== 0) {
      const duration = 620;
      const startTime = performance.now();
      hpEl.textContent = String(fromHp);

      const step = (now) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        hpEl.textContent = String(Math.round(fromHp + diff * eased));
        if (t < 1) {
          hpAnimFrames[frameKey] = requestAnimationFrame(step);
        } else {
          hpEl.textContent = String(toHp);
          hpAnimFrames[frameKey] = null;
        }
      };
      hpAnimFrames[frameKey] = requestAnimationFrame(step);
    }
  }

  function mutateHp(target, delta, containerEl, frameKey, onRender) {
    if (!target) return;
    const amount = Math.trunc(Number(delta));
    if (!Number.isFinite(amount) || amount === 0) return;

    const prevHp = target.hp;
    const nextHp = Math.max(0, prevHp + amount);
    if (nextHp === prevHp) return;

    target.hp = nextHp;
    saveState();
    onRender();
    playHpEffectOnContainer(containerEl, frameKey, prevHp, nextHp);
  }

  function stepFixedOpponentEvolution(opp, containerEl, frameKey, onRender) {
    if (!opp) return;
    const nextStage = OPPONENT_EVO_STAGES.find((stage) => opp.initialHp < stage);
    if (!nextStage) return;

    const diff = nextStage - opp.initialHp;
    const prevHp = opp.hp;
    const nextHp = Math.max(0, prevHp + diff);
    opp.initialHp = nextStage;
    opp.hp = nextHp;
    saveState();
    onRender();
    playHpEffectOnContainer(containerEl, frameKey, prevHp, nextHp, { isEvolution: diff > 0 });
  }

  // =========================================================================
  // Battle Screen: Move Card Operations (P1, P2, & 2on2)
  // =========================================================================
  const getActiveBattleCardsPlayerKey = () =>
    hasDualSetupTabs() && battleCardsPlayer === "p2" ? "p2" : "p1";

  function getActiveBattleCardsOwner() {
    return is2on2Mode()
      ? state.battle2on2.p1[getActive2on2UnitIndex()]
      : state.battle[getActiveBattleCardsPlayerKey()];
  }

  function updateActiveBattleCard(cardId, mutator) {
    const cards = getActiveBattleCardsOwner()?.cards;
    const card = Array.isArray(cards) ? cards.find((c) => c.id === cardId) : null;
    if (!card || mutator(card) === false) return;
    saveState();
    renderBattleCards();
  }

  function resetBattleCardsFlag(flag) {
    const cards = getActiveBattleCardsOwner()?.cards || [];
    if (!cards.some((c) => c[flag])) return;
    cards.forEach((c) => {
      c[flag] = false;
    });
    saveState();
    renderBattleCards();
  }

  // =========================================================================
  // Battle Screen Rendering
  // =========================================================================
  function toggleOpponentFlip() {
    state.battle.opponentFlipped = !state.battle.opponentFlipped;
    saveState();
    renderOpponentOrientation();
  }

  function renderOpponentOrientation() {
    const isFlipped = state.battle.opponentFlipped !== false;
    document.querySelectorAll('.score-side[data-player="p2"]').forEach((p2Panel) => {
      p2Panel.querySelectorAll(".score-hp-center").forEach((node) => {
        node.classList.toggle("is-flipped", isFlipped);
      });
      p2Panel.querySelector('[data-role="turn-badge"]')?.classList.toggle("is-flipped", isFlipped);

      const flipBtn = p2Panel.querySelector('[data-action="toggle-opponent-flip"]');
      if (flipBtn) {
        flipBtn.classList.toggle("is-active", isFlipped);
        flipBtn.setAttribute("aria-pressed", String(isFlipped));
        flipBtn.title = isFlipped
          ? "相手HP：反転中（タップで正方向へ）"
          : "相手HP：正方向（タップで反転へ）";
      }
    });
  }

  function renderBattleHeader(playerKey) {
    const panel = getBattlePanel(playerKey);
    const player = state.battle[playerKey];
    if (!panel || !player) return;

    if (playerKey === "p1") {
      const nameLabel = panel.querySelector('[data-role="player-name-label"]');
      if (nameLabel) nameLabel.textContent = player.name;

      const evolveBtn = panel.querySelector('[data-action="open-evolve"]');
      const nextEvo = getNextEvolutionPokemon(player.pokemonId);
      if (evolveBtn) {
        evolveBtn.hidden = !nextEvo;
        if (nextEvo) {
          evolveBtn.textContent = "進化";
          evolveBtn.title = `${nextEvo.name} に進化する`;
        }
      }

      const avatarBtn = panel.querySelector('[data-role="poke-avatar"]');
      avatarBtn.dataset.zoomUrl = player.pokemonImage || "";
      renderAvatarInto(avatarBtn, player.pokemonImage, player.name, 2);
      return;
    }

    const both = isBothMode();
    const hasPoke = both && Boolean(player.pokemonId);
    const avatarBtn = panel.querySelector('[data-role="poke-avatar"]');
    const stageTag = panel.querySelector('[data-role="opp-stage-tag"]');
    const nameLabel = panel.querySelector('[data-role="player-name-label"]');

    if (avatarBtn) {
      avatarBtn.hidden = !both;
      avatarBtn.dataset.zoomUrl = hasPoke ? player.pokemonImage || "" : "";
      if (both) {
        if (hasPoke) {
          avatarBtn.title = `${player.name} の画像を拡大表示`;
          renderAvatarInto(avatarBtn, player.pokemonImage, player.name, 2);
        } else {
          avatarBtn.title = "相手のポケモンを設定する";
          avatarBtn.textContent = "＋";
        }
      }
    }
    if (stageTag) stageTag.hidden = hasPoke;
    if (nameLabel) {
      nameLabel.hidden = !hasPoke;
      if (hasPoke) nameLabel.textContent = player.name;
    }
  }

  function renderBattleHp(playerKey) {
    const panel = getBattlePanel(playerKey);
    const player = state.battle[playerKey];
    applyHpDisplay(panel, player);

    if (playerKey === "p2" && panel) {
      const stageTag = panel.querySelector('[data-role="opp-stage-tag"]');
      if (stageTag) stageTag.textContent = `基準${player.initialHp}`;

      const oppEvoBtn = panel.querySelector('[data-action="opponent-evolve"]');
      if (oppEvoBtn) {
        if (isBothMode() && player.pokemonId) {
          const nextEvo = getNextEvolutionPokemon(player.pokemonId);
          oppEvoBtn.hidden = !nextEvo;
          oppEvoBtn.disabled = false;
          if (nextEvo) {
            oppEvoBtn.textContent = "進化";
            oppEvoBtn.title = `${nextEvo.name} に進化する`;
          }
        } else {
          oppEvoBtn.hidden = false;
          const canEvolve = player.initialHp < OPPONENT_EVO_STAGES[OPPONENT_EVO_STAGES.length - 1];
          oppEvoBtn.disabled = !canEvolve;
          oppEvoBtn.textContent = canEvolve ? "進化" : "進化済";
          oppEvoBtn.title = "相手の基準HPを進化（+30）";
        }
      }
    }

    renderKoRecordBar();
  }

  function render2on2Scoreboard() {
    const activeIdx = getActive2on2UnitIndex();
    const maxOppStage = OPPONENT_EVO_STAGES[OPPONENT_EVO_STAGES.length - 1];

    [0, 1].forEach((idx) => {
      const unit = state.battle2on2.p1[idx];
      const cardEl = get2on2UnitCard("p1", idx);
      if (unit && cardEl) {
        cardEl.classList.toggle("is-active", idx === activeIdx);
        applyHpDisplay(cardEl, unit);

        const avatarBtn = cardEl.querySelector('[data-role="unit-avatar"]');
        if (avatarBtn) {
          avatarBtn.dataset.zoomUrl = unit.pokemonImage || "";
          renderAvatarInto(avatarBtn, unit.pokemonImage, unit.name || `${idx + 1}体目`, 2);
        }
        const nameEl = cardEl.querySelector('[data-role="unit-name"]');
        if (nameEl) nameEl.textContent = unit.pokemonId ? unit.name : `${idx + 1}体目`;

        const evoBtn = cardEl.querySelector('[data-action="unit-evolve"]');
        const nextEvo = getNextEvolutionPokemon(unit.pokemonId);
        if (evoBtn) {
          evoBtn.hidden = !nextEvo;
          if (nextEvo) evoBtn.title = `${nextEvo.name} に進化する`;
        }
      }

      const opp = state.battle2on2.p2[idx];
      const oppCard = get2on2UnitCard("p2", idx);
      if (opp && oppCard) {
        applyHpDisplay(oppCard, opp);

        const stageTag = oppCard.querySelector('[data-role="opp-stage-tag"]');
        if (stageTag) stageTag.textContent = `相手${idx + 1} (${opp.initialHp})`;

        const evoBtn = oppCard.querySelector('[data-action="unit-opp-evolve"]');
        if (evoBtn) {
          const canEvolve = opp.initialHp < maxOppStage;
          evoBtn.disabled = !canEvolve;
          evoBtn.textContent = canEvolve ? "進化" : "進化済";
        }
      }
    });
  }

  function renderBattleView() {
    const isStandby = Boolean(state.battle.standby);
    const standbyEl = $("battle-standby");
    const activeEl = $("battle-active");
    if (standbyEl) standbyEl.hidden = !isStandby;
    if (activeEl) activeEl.hidden = isStandby;

    const metaPill = $("standby-meta-pill");
    if (metaPill) {
      if (is2on2Mode()) {
        const total =
          (state.battle2on2.p1[0]?.cards?.length || 0) + (state.battle2on2.p1[1]?.cards?.length || 0);
        metaPill.textContent = `2体合計 ${total}枚セット済み`;
      } else {
        metaPill.textContent = `技カード ${state.battle.p1.cards.length}枚セット済み`;
      }
    }
    if (isStandby) return;

    const twoMode = is2on2Mode();
    const sb1v1 = $("top-scoreboard");
    const sb2on2 = $("top-scoreboard-2on2");
    if (sb1v1) sb1v1.hidden = twoMode;
    if (sb2on2) sb2on2.hidden = !twoMode;

    renderOpponentOrientation();
    renderTurnBadges();
    if (twoMode) {
      render2on2Scoreboard();
    } else {
      renderBattleHeader("p1");
      renderBattleHeader("p2");
      renderBattleHp("p1");
      renderBattleHp("p2");
    }
    renderKoRecordBar();
    renderBattleCards();
  }

  function renderBattleCardsTabs(showTabs, twoMode, activeKey) {
    const tabsEl = $("battle-cards-tabs");
    if (!tabsEl) return;
    tabsEl.hidden = !showTabs;
    if (!showTabs) return;

    const label1 = $("bct-label-p1");
    const label2 = $("bct-label-p2");
    if (twoMode) {
      const [u0, u1] = state.battle2on2.p1;
      if (label1) label1.textContent = u0?.pokemonId ? `1: ${u0.name}` : "1体目";
      if (label2) label2.textContent = u1?.pokemonId ? `2: ${u1.name}` : "2体目";
    } else {
      if (label1) label1.textContent = "自分の技";
      if (label2) label2.textContent = "相手の技";
    }

    tabsEl.querySelectorAll(".battle-cards-tab").forEach((tab) => {
      const isActive = tab.dataset.battleCardsPlayer === activeKey;
      tab.classList.toggle("is-active", isActive);
      tab.classList.toggle("is-2on2", twoMode);
      tab.setAttribute("aria-selected", String(isActive));
    });

    const lists = twoMode
      ? [state.battle2on2.p1[0]?.cards || [], state.battle2on2.p1[1]?.cards || []]
      : [state.battle.p1.cards || [], state.battle.p2.cards || []];
    ["p1", "p2"].forEach((key, idx) => {
      const badge = $(`bct-count-${key}`);
      if (badge) {
        const list = lists[idx];
        badge.textContent = `${list.filter((c) => !c.used && !c.sealed).length}/${list.length}`;
      }
    });
  }

  function createBattleCardRow(card, cardIndex, activeKey, unitIndex) {
    const rowEl = el("div", "waza-row");

    // Left: Mid-battle single swap button
    const changeBtn = el("button", "btn-waza-change", "変更");
    changeBtn.type = "button";
    changeBtn.title = `「${card.name}」を別の技カードに変更`;
    changeBtn.setAttribute("aria-label", `${card.name}を変更`);
    changeBtn.addEventListener("click", () => openSwapMoveModal(activeKey, cardIndex, unitIndex));
    rowEl.appendChild(changeBtn);

    // Center: 2:1 Move Card (1-tap use / restore / unseal)
    const cardEl = el("article", "waza-card");
    if (card.used) cardEl.classList.add("is-used");
    else if (card.sealed) cardEl.classList.add("is-sealed");
    cardEl.setAttribute("aria-disabled", String(card.used || card.sealed));
    cardEl.addEventListener("click", () => {
      updateActiveBattleCard(card.id, (c) => {
        if (c.used) c.used = false;
        else if (c.sealed) c.sealed = false;
        else c.used = true;
      });
    });

    if (card.image) {
      const img = el("img", "waza-card-img");
      img.src = card.image;
      img.alt = card.name;
      img.loading = "lazy";
      img.onerror = () => {
        cardEl.innerHTML = "";
        cardEl.appendChild(createPlaceholderElement("わざカード", card.name, card.note));
      };
      cardEl.appendChild(img);
    } else {
      cardEl.appendChild(createPlaceholderElement("わざカード", card.name, card.note));
    }

    if (card.used || card.sealed) {
      const overlay = el("div", "card-used-overlay");
      overlay.appendChild(
        el("span", card.used ? "used-stamp" : "sealed-stamp", card.used ? "使用済み" : "🔒 伏せ中")
      );
      cardEl.appendChild(overlay);
    }
    rowEl.appendChild(cardEl);

    // Right: Stacked [拡大] and [伏せ] buttons
    const sideActions = el("div", "waza-side-actions");

    const zoomBtn = el("button", "btn-waza-side zoom", "拡大");
    zoomBtn.type = "button";
    zoomBtn.disabled = !card.image;
    zoomBtn.addEventListener("click", () => {
      if (card.image) {
        openZoomModal(card.name, card.image, card.note, findMoveById(card.catalogMoveId));
      }
    });

    const sealBtn = el("button", `btn-waza-side seal${card.sealed ? " is-active" : ""}`, card.sealed ? "解除" : "伏せ");
    sealBtn.type = "button";
    sealBtn.disabled = card.used;
    sealBtn.addEventListener("click", () => {
      updateActiveBattleCard(card.id, (c) => {
        if (c.used) return false;
        c.sealed = !c.sealed;
      });
    });

    sideActions.appendChild(zoomBtn);
    sideActions.appendChild(sealBtn);
    rowEl.appendChild(sideActions);
    return rowEl;
  }

  function renderBattleCards() {
    const section = document.querySelector(".waza-stack-section");
    const both = isBothMode();
    const twoMode = is2on2Mode();
    const activeKey = getActiveBattleCardsPlayerKey();
    const unitIndex = twoMode ? getActive2on2UnitIndex() : null;
    const player = getActiveBattleCardsOwner();
    const cards = Array.isArray(player?.cards) ? player.cards : [];

    section.classList.toggle("is-vs-mode", both);
    section.classList.toggle("is-2on2-mode", twoMode);
    section.dataset.player = activeKey;
    renderBattleCardsTabs(both || twoMode, twoMode, activeKey);

    const counterEl = section.querySelector('[data-role="moves-counter"]');
    const gridEl = section.querySelector('[data-role="cards-grid"]');
    const unsealAllBtn = section.querySelector('[data-action="unseal-all-cards"]');

    const total = cards.length;
    const sealedCount = cards.filter((c) => c.sealed && !c.used).length;
    const remaining = cards.filter((c) => !c.used && !c.sealed).length;
    counterEl.textContent =
      sealedCount > 0
        ? `使用可能: ${remaining} / ${total}（🔒伏せ: ${sealedCount}）`
        : `残り技: ${remaining} / ${total}`;
    if (unsealAllBtn) unsealAllBtn.hidden = sealedCount === 0;

    const inlineActions = $("waza-inline-actions");
    const editMovesBtn = $("btn-add-battle-card");
    const editOppBtn = $("btn-edit-opponent-setup");
    if (inlineActions && editMovesBtn && editOppBtn) {
      const showOppEdit = both && activeKey === "p2";
      editMovesBtn.hidden = !both;
      editOppBtn.hidden = !showOppEdit;
      editOppBtn.textContent = player?.pokemonId ? "相手ポケモン変更" : "相手ポケモン設定";
      inlineActions.hidden = !both && !showOppEdit;
    }

    if (total === 0) {
      renderEmptyMessage(
        gridEl,
        both && activeKey === "p2"
          ? "相手の技カードは未登録です。下の「わざカードを変更」からいつでも選択できます。"
          : "技カードが選択されていません。「ポケモン・技選択」タブから技を選んでください。"
      );
      return;
    }

    gridEl.innerHTML = "";
    cards.forEach((card, cardIndex) => {
      gridEl.appendChild(createBattleCardRow(card, cardIndex, activeKey, unitIndex));
    });
  }

  // =========================================================================
  // VS Mode Battle History & Discord Emoji Export
  // =========================================================================
  function getPokemonEmojiByName(name) {
    const normalized = EMOJI_NAME_ALIASES[name] || name;
    const found = emojiCatalog.pokemon.find((p) => p.name === normalized);
    return found ? found.emoji : `[${name}]`;
  }

  function formatHistoryDiscordLine(entry) {
    const sym = emojiCatalog.symbols || {};
    const firstSym = entry.firstPlayer === "p1" ? sym.first || "" : sym.second || "";
    const secondSym = entry.firstPlayer === "p1" ? sym.second || "" : sym.first || "";
    const resultSym =
      entry.result === "win" ? sym["vs-win-lose"] || "◯vs✕" : sym["vs-lose-win"] || "✕vs◯";
    return `${firstSym}${getPokemonEmojiByName(entry.p1EndName)}${resultSym}${getPokemonEmojiByName(entry.p2EndName)}${secondSym}`;
  }

  function formatPokemonEvolutionLabel(startName, endName) {
    return startName && endName && startName !== endName ? `${startName} → ${endName}` : endName || startName;
  }

  async function copyTextToClipboard(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch {
      showToast("コピーに失敗しました（テキストを選択してコピーしてください）");
    }
  }

  function renderHomeHistoryCount() {
    const countEl = $("home-history-count");
    if (countEl) countEl.textContent = `${state?.history?.length || 0}件`;
  }

  function recordCurrentBattleToHistory(result) {
    const { p1, p2 } = state.battle;
    state.history.unshift({
      id: `hist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      firstPlayer: state.battle.firstPlayer === "p2" ? "p2" : "p1",
      result: result === "lose" ? "lose" : "win",
      p1StartName: p1.startName || p1.name || "自分",
      p1EndName: p1.name || "自分",
      p2StartName: p2.startName || p2.name || "相手",
      p2EndName: p2.name || "相手"
    });
    state.battle.historyRecorded = true;
    saveState();
    renderKoRecordBar();
    renderHomeHistoryCount();
    showToast("対戦履歴に記録しました");
  }

  function renderKoRecordBar() {
    const bar = $("ko-record-bar");
    const labelEl = $("ko-record-label");
    const actionsEl = $("ko-record-actions");
    if (!bar || !labelEl || !actionsEl) return;

    const p1Zero = state.battle.p1.hp === 0;
    const p2Zero = state.battle.p2.hp === 0;
    const shouldShow = isBothMode() && !state.battle.historyRecorded && (p1Zero || p2Zero);
    bar.hidden = !shouldShow;
    if (!shouldShow) return;

    const addBtn = (text, result, isLose = false) => {
      const btn = el("button", `btn-ko-record${isLose ? " is-lose" : ""}`, text);
      btn.type = "button";
      btn.addEventListener("click", () => recordCurrentBattleToHistory(result));
      actionsEl.appendChild(btn);
    };

    actionsEl.innerHTML = "";
    if (p2Zero && !p1Zero) {
      labelEl.textContent = "🏆 勝利！";
      addBtn("📝 履歴に記録", "win");
    } else if (p1Zero && !p2Zero) {
      labelEl.textContent = "💦 敗北";
      addBtn("📝 履歴に記録", "lose", true);
    } else {
      labelEl.textContent = "⚔️ 決着";
      addBtn("🏆 勝ちで記録", "win");
      addBtn("💦 負けで記録", "lose", true);
    }
  }

  const historyModal = $("history-modal");

  function openHistoryModal() {
    renderHistoryModal();
    if (historyModal) historyModal.hidden = false;
  }

  function closeHistoryModal() {
    if (historyModal) historyModal.hidden = true;
  }

  function renderHistoryModal() {
    const listEl = $("history-list");
    const toolbarEl = $("history-toolbar");
    if (!listEl) return;

    const history = Array.isArray(state?.history) ? state.history : [];
    if (toolbarEl) toolbarEl.hidden = history.length === 0;

    if (history.length === 0) {
      renderEmptyMessage(
        listEl,
        "まだ対戦履歴がありません。対戦記録モードでどちらかのHPが0になると記録できます。"
      );
      return;
    }

    listEl.innerHTML = "";
    history.forEach((entry) => {
      const item = el("article", "history-item");
      const top = el("div", "history-item-top");
      const badges = el("div", "history-badges");

      badges.appendChild(
        el(
          "span",
          `history-result-badge ${entry.result === "win" ? "is-win" : "is-lose"}`,
          entry.result === "win" ? "勝ち" : "負け"
        )
      );
      badges.appendChild(
        el(
          "span",
          `history-order-badge${entry.firstPlayer === "p1" ? " is-first" : ""}`,
          entry.firstPlayer === "p1" ? "自分：先攻" : "自分：後攻"
        )
      );

      const actions = el("div", "history-item-actions");
      const discordLine = formatHistoryDiscordLine(entry);

      const copyBtn = el("button", "btn-mini", "📋 コピー");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", () => {
        copyTextToClipboard(`${discordLine}\n`, "Discord絵文字をコピーしました");
      });

      const delBtn = el("button", "btn-mini btn-danger-mini", "✕");
      delBtn.type = "button";
      delBtn.title = "この履歴を削除";
      delBtn.addEventListener("click", () => {
        state.history = state.history.filter((h) => h.id !== entry.id);
        saveState();
        renderHomeHistoryCount();
        renderHistoryModal();
      });

      actions.append(copyBtn, delBtn);
      top.append(badges, actions);
      item.appendChild(top);

      const matchup = el("div", "history-matchup");
      matchup.append(
        el("span", "history-side is-p1", formatPokemonEvolutionLabel(entry.p1StartName, entry.p1EndName)),
        el("span", "history-vs", "VS"),
        el("span", "history-side is-p2", formatPokemonEvolutionLabel(entry.p2StartName, entry.p2EndName))
      );
      item.append(matchup, el("div", "history-emoji-code", discordLine));
      listEl.appendChild(item);
    });
  }

  // =========================================================================
  // Evolution Modal (Fixed +Diff HP Bonus, Supports P1, P2, & 2on2)
  // =========================================================================
  const evolveModal = $("evolve-modal");
  const evolveResetUsedCheckbox = $("evolve-reset-used");
  const evolveMovesGrid = $("evolve-moves-grid");

  function getEvolveTargetPlayer() {
    return evolveUnitIndex !== null ? state.battle2on2.p1[evolveUnitIndex] : state.battle[evolvePlayerKey];
  }

  function openEvolveModal(playerKey = "p1", unitIndex = null) {
    evolvePlayerKey = playerKey === "p2" ? "p2" : "p1";
    evolveUnitIndex = Number.isInteger(unitIndex) ? unitIndex : null;
    const player = getEvolveTargetPlayer();
    const nextEvo = getNextEvolutionPokemon(player?.pokemonId);
    if (!nextEvo) return;

    evolveTargetPokemonId = nextEvo.id;
    evolveSelectedMoveIds = (player.cards || [])
      .map((c) => c.catalogMoveId)
      .filter((id) => {
        const move = findMoveById(id);
        return move ? isMoveUsableByPokemon(move, nextEvo) : false;
      })
      .slice(0, MAX_MOVES);

    $("evolve-modal-title").textContent =
      evolveUnitIndex !== null
        ? `${evolveUnitIndex + 1}体目のポケモンを進化させる`
        : evolvePlayerKey === "p2"
          ? "相手のポケモンを進化させる"
          : "ポケモンを進化させる";
    $("evolve-from-name").textContent = player.name;
    $("evolve-from-hp").textContent = `現在HP ${player.hp} / 初期HP ${player.initialHp}`;
    $("evolve-to-name").textContent = nextEvo.name;
    $("evolve-to-hp").textContent = `進化後の初期HP ${nextEvo.hp}`;

    const diff = nextEvo.hp - player.initialHp;
    $("evolve-hp-before").textContent = `HP ${player.hp}`;
    $("evolve-hp-after").textContent = `HP ${Math.max(0, player.hp + diff)}`;
    $("evolve-hp-diff-pill").textContent = `${diff >= 0 ? `+${diff}` : diff} UP!`;

    evolveResetUsedCheckbox.checked = true;
    renderAvatarInto($("evolve-from-avatar"), player.pokemonImage, player.name);
    renderAvatarInto($("evolve-to-avatar"), nextEvo.image, nextEvo.name);
    renderEvolveMovesGrid();
    evolveModal.hidden = false;
  }

  function closeEvolveModal() {
    evolveModal.hidden = true;
    evolveUnitIndex = null;
    evolveTargetPokemonId = null;
    evolveSelectedMoveIds = [];
  }

  function renderEvolveMovesGrid() {
    const nextEvo = findPokemonById(evolveTargetPokemonId);
    const list = getUsableMovesForPokemon(nextEvo);
    const count = evolveSelectedMoveIds.length;
    const isOptionalMoves = evolveUnitIndex === null && evolvePlayerKey === "p2";

    $("evolve-moves-count").textContent = isOptionalMoves
      ? `選択中: ${count} / ${MAX_MOVES}枚（任意）`
      : `選択中: ${count} / ${MAX_MOVES}枚`;
    $("evolve-modal-confirm").disabled = !isOptionalMoves && count !== MAX_MOVES;

    if (list.length === 0) {
      renderEmptyMessage(evolveMovesGrid, `${nextEvo ? nextEvo.name : "進化先"} 用の技カードがありません。`);
      return;
    }

    evolveMovesGrid.innerHTML = "";
    list.forEach((move) => {
      const selectedIdx = evolveSelectedMoveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      evolveMovesGrid.appendChild(
        createSelectableMoveCard(move, {
          isSelected,
          badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
          onClick: () => {
            const changed = toggleMoveSelection(
              evolveSelectedMoveIds,
              move.id,
              `進化後の技カードは${MAX_MOVES}枚まで選択できます（選択中の技を外してから選んでください）`
            );
            if (changed) renderEvolveMovesGrid();
          }
        })
      );
    });
  }

  function confirmEvolution() {
    if (!evolveTargetPokemonId) return;
    const isOptionalMoves = evolveUnitIndex === null && evolvePlayerKey === "p2";
    if (!isOptionalMoves && evolveSelectedMoveIds.length !== MAX_MOVES) {
      showToast(`進化するには技カードを${MAX_MOVES}枚選択してください`);
      return;
    }

    const key = evolvePlayerKey;
    const unitIdx = evolveUnitIndex;
    const player = getEvolveTargetPlayer();
    const nextEvo = findPokemonById(evolveTargetPokemonId);
    if (!player || !nextEvo) return;

    const prevHp = player.hp;
    const nextHp = Math.max(0, prevHp + (nextEvo.hp - player.initialHp));
    const resetUsed = evolveResetUsedCheckbox.checked;
    const prevUsedMap = new Map(
      (player.cards || []).filter((c) => c.catalogMoveId).map((c) => [c.catalogMoveId, Boolean(c.used)])
    );

    player.pokemonId = nextEvo.id;
    player.name = nextEvo.name;
    player.pokemonImage = nextEvo.image;
    player.initialHp = nextEvo.hp;
    player.hp = nextHp;
    const prefix = unitIdx !== null ? `p1-${unitIdx}-evo` : `${key}-evo`;
    player.cards = evolveSelectedMoveIds
      .map(findMoveById)
      .filter(Boolean)
      .map((m, idx) =>
        makeBattleCard(m, `${prefix}-${idx}`, { used: resetUsed ? false : prevUsedMap.get(m.id) })
      );

    saveState();
    closeEvolveModal();
    if (unitIdx !== null) {
      render2on2Scoreboard();
      renderBattleCards();
      setTimeout(
        () =>
          playHpEffectOnContainer(get2on2UnitCard("p1", unitIdx), `p1-${unitIdx}`, prevHp, nextHp, {
            isEvolution: true
          }),
        90
      );
    } else {
      renderBattleHeader(key);
      renderBattleHp(key);
      renderBattleCards();
      setTimeout(
        () => playHpEffectOnContainer(getBattlePanel(key), key, prevHp, nextHp, { isEvolution: true }),
        90
      );
    }
  }

  // =========================================================================
  // Swap / Multi-Select Move Cards Modal
  // =========================================================================
  const swapMoveModal = $("swap-move-modal");
  const swapMovesGrid = $("swap-moves-grid");

  function getSwapTargetPlayer() {
    return swapUnitIndex !== null ? state.battle2on2.p1[swapUnitIndex] : state.battle[swapPlayerKey];
  }

  function openSwapMoveModal(playerKey = "p1", cardIndex = -1, unitIndex = null) {
    swapPlayerKey = playerKey === "p2" ? "p2" : "p1";
    swapUnitIndex = Number.isInteger(unitIndex) ? unitIndex : null;
    const player = getSwapTargetPlayer();
    const cards = Array.isArray(player?.cards) ? player.cards : [];
    const isMultiMode = cardIndex < 0;
    if (!isMultiMode && !cards[cardIndex]) return;

    swapMode = isMultiMode ? "multi" : "single";
    swapCardIndex = isMultiMode ? -1 : cardIndex;
    swapSelectedMoveIds = isMultiMode
      ? cards.map((c) => c.catalogMoveId).filter(Boolean).slice(0, MAX_MOVES)
      : [];

    const titleEl = $("swap-move-modal-title");
    if (titleEl) {
      titleEl.textContent =
        swapUnitIndex !== null
          ? `${swapUnitIndex + 1}体目のわざカードを変更`
          : swapPlayerKey === "p2"
            ? "相手のわざカードを変更"
            : "わざカードを変更";
    }

    $("swap-move-current").textContent = isMultiMode
      ? "使用するわざカードをタップして選択（最大4枚）"
      : `変更元：「${cards[cardIndex].name}」 → 入れ替える技をタップ`;
    const multiBar = $("swap-multi-bar");
    const multiFooter = $("swap-multi-footer");
    if (multiBar) multiBar.hidden = !isMultiMode;
    if (multiFooter) multiFooter.hidden = !isMultiMode;

    renderSwapMovesGrid();
    swapMoveModal.hidden = false;
  }

  function closeSwapMoveModal() {
    swapMoveModal.hidden = true;
    swapUnitIndex = null;
    swapCardIndex = -1;
    swapMode = "single";
    swapSelectedMoveIds = [];
  }

  function confirmSwapMultiMoves() {
    const player = getSwapTargetPlayer();
    if (!player) return;
    const prevByMoveId = new Map(
      (player.cards || []).filter((c) => c.catalogMoveId).map((c) => [c.catalogMoveId, c])
    );
    const prefix = swapUnitIndex !== null ? `p1-${swapUnitIndex}` : swapPlayerKey;
    player.cards = swapSelectedMoveIds
      .map(findMoveById)
      .filter(Boolean)
      .map((move, idx) => {
        const prev = prevByMoveId.get(move.id);
        return makeBattleCard(move, `${prefix}-edit-${idx}`, {
          used: prev ? Boolean(prev.used) : false,
          sealed: prev ? Boolean(prev.sealed) : false
        });
      });
    saveState();
    closeSwapMoveModal();
    renderBattleCards();
  }

  function renderSwapMovesGrid() {
    const player = getSwapTargetPlayer();
    const cards = Array.isArray(player?.cards) ? player.cards : [];
    const isMultiMode = swapMode === "multi";
    const targetCard = isMultiMode ? null : cards[swapCardIndex];
    if (!isMultiMode && !targetCard) return;

    const currentPoke = findPokemonById(player.pokemonId);
    const list = getUsableMovesForPokemon(currentPoke);

    if (isMultiMode) {
      const countEl = $("swap-multi-count");
      if (countEl) countEl.textContent = `選択中: ${swapSelectedMoveIds.length} / ${MAX_MOVES}枚`;
    }

    if (list.length === 0) {
      renderEmptyMessage(swapMovesGrid, `${currentPoke ? currentPoke.name : "現在のポケモン"} 用の技カードがありません。`);
      return;
    }

    const otherEquippedIds = isMultiMode
      ? new Set()
      : new Set(
          cards
            .filter((_, idx) => idx !== swapCardIndex)
            .map((c) => c.catalogMoveId)
            .filter(Boolean)
        );

    swapMovesGrid.innerHTML = "";
    list.forEach((move) => {
      if (isMultiMode) {
        const selectedIdx = swapSelectedMoveIds.indexOf(move.id);
        const isSelected = selectedIdx !== -1;
        swapMovesGrid.appendChild(
          createSelectableMoveCard(move, {
            isSelected,
            badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
            onClick: () => {
              const changed = toggleMoveSelection(
                swapSelectedMoveIds,
                move.id,
                `技カードは${MAX_MOVES}種類まで選択できます（選択中の技を外してから選んでください）`
              );
              if (changed) renderSwapMovesGrid();
            }
          })
        );
        return;
      }

      const isCurrent = Boolean(targetCard && move.id === targetCard.catalogMoveId);
      const isInOtherSlot = otherEquippedIds.has(move.id);
      swapMovesGrid.appendChild(
        createSelectableMoveCard(move, {
          isSelected: isCurrent,
          isDimmed: isInOtherSlot,
          badgeText: isCurrent ? "現在" : isInOtherSlot ? "設定済" : "",
          badgeClass: isCurrent ? "card-selected-badge" : "card-equipped-badge",
          onClick: () => {
            if (isInOtherSlot) {
              showToast(`「${move.name}」はすでに別の枠にセットされています`);
              return;
            }
            if (!Array.isArray(player.cards)) player.cards = [];
            const prefix = swapUnitIndex !== null ? `p1-${swapUnitIndex}` : swapPlayerKey;
            player.cards[swapCardIndex] = makeBattleCard(move, `${prefix}-swap`);
            saveState();
            closeSwapMoveModal();
            renderBattleCards();
          }
        })
      );
    });
  }

  // =========================================================================
  // Zoom Preview Modal (with Move Card Details)
  // =========================================================================
  const zoomModal = $("zoom-modal");
  const zoomImage = $("zoom-image");
  const zoomNote = $("zoom-note");

  function getZoomDetailsEl() {
    let detailsEl = $("zoom-details");
    if (!detailsEl && zoomModal) {
      const body = zoomModal.querySelector(".zoom-body");
      if (body) {
        detailsEl = el("div", "zoom-details");
        detailsEl.id = "zoom-details";
        detailsEl.hidden = true;
        if (zoomNote && zoomNote.parentNode === body) body.insertBefore(detailsEl, zoomNote);
        else body.appendChild(detailsEl);
      }
    }
    return detailsEl;
  }

  function formatEnergyCost(costArr) {
    if (!Array.isArray(costArr) || costArr.length === 0) return "";
    const counts = new Map();
    costArr.forEach((c) => counts.set(c, (counts.get(c) || 0) + 1));
    return [...counts.entries()].map(([k, v]) => `${k}×${v}`).join(" / ");
  }

  function renderZoomMoveDetails(move) {
    const zoomDetails = getZoomDetailsEl();
    if (!zoomDetails) return false;

    zoomDetails.innerHTML = "";
    const hasMeta = Boolean(move && (move.type || move.cost?.length || move.damage));
    const hasEffect = Boolean(move?.effect);
    const hasPoseEffects = Array.isArray(move?.poseEffects) && move.poseEffects.length > 0;
    if (!hasMeta && !hasEffect && !hasPoseEffects) {
      zoomDetails.hidden = true;
      return false;
    }

    if (hasMeta) {
      const chips = el("div", "zoom-meta-chips");
      if (move.type) chips.appendChild(el("span", "zoom-chip", `タイプ: ${move.type}`));
      const costText = formatEnergyCost(move.cost);
      if (costText) chips.appendChild(el("span", "zoom-chip", `コスト: ${costText}`));
      if (move.damage) chips.appendChild(el("span", "zoom-chip damage", `ダメージ: ${move.damage}`));
      zoomDetails.appendChild(chips);
    }

    if (hasEffect) {
      const block = el("div", "zoom-effect-block");
      block.append(el("span", "zoom-effect-label", "ワザ効果"), el("p", "zoom-effect-text", move.effect));
      zoomDetails.appendChild(block);
    }

    if (hasPoseEffects) {
      const block = el("div", "zoom-effect-block");
      block.appendChild(el("span", "zoom-effect-label", "キャラコロ向き・効果"));

      move.poseEffects.forEach((pe) => {
        const item = el("div", "zoom-pose-item");
        if (pe.poses?.length) {
          const tags = el("div", "zoom-pose-tags");
          pe.poses.forEach((pose) => tags.appendChild(el("span", "zoom-pose-tag", pose)));
          item.appendChild(tags);
        }
        item.appendChild(el("p", "zoom-effect-text", pe.text));
        block.appendChild(item);
      });
      zoomDetails.appendChild(block);
    }

    zoomDetails.hidden = false;
    return true;
  }

  function openZoomModal(name, imageUrl, note, moveObj = null) {
    if (!zoomModal) return;
    const titleEl = $("zoom-title");
    if (titleEl) titleEl.textContent = name;
    if (zoomImage) {
      zoomImage.src = imageUrl;
      zoomImage.alt = name;
    }
    const showedDetails = renderZoomMoveDetails(moveObj);
    if (zoomNote) {
      const resolvedNote = showedDetails ? "" : String(note || "").trim();
      zoomNote.textContent = resolvedNote;
      zoomNote.hidden = !resolvedNote;
    }
    zoomModal.hidden = false;
  }

  function closeZoomModal() {
    if (!zoomModal) return;
    zoomModal.hidden = true;
    if (zoomImage) zoomImage.src = "";
    const zoomDetails = $("zoom-details");
    if (zoomDetails) {
      zoomDetails.innerHTML = "";
      zoomDetails.hidden = true;
    }
    if (zoomNote) {
      zoomNote.textContent = "";
      zoomNote.hidden = true;
    }
  }

  // =========================================================================
  // Event Binding
  // =========================================================================
  function bindHomeAndHistoryEvents() {
    document.querySelectorAll("#mode-list .mode-card[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!btn.disabled) selectMode(btn.dataset.mode);
      });
    });

    $("btn-open-history")?.addEventListener("click", openHistoryModal);
    $("history-modal-close")?.addEventListener("click", closeHistoryModal);
    historyModal?.addEventListener("click", (e) => {
      if (e.target === historyModal) closeHistoryModal();
    });
    $("btn-copy-all-history")?.addEventListener("click", () => {
      if (!state.history.length) return;
      const lines = [...state.history].reverse().map(formatHistoryDiscordLine);
      copyTextToClipboard(`${lines.join("\n")}\n`, `${lines.length}件のDiscord絵文字をコピーしました`);
    });
    $("btn-clear-history")?.addEventListener("click", () => {
      if (!state.history.length || !window.confirm("保存されている対戦履歴をすべて削除しますか？")) return;
      state.history = [];
      saveState();
      renderHomeHistoryCount();
      renderHistoryModal();
    });

    $("btn-back-home")?.addEventListener("click", () => switchView("home"));
    document.querySelectorAll(".view-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });
    $("btn-reset-match").addEventListener("click", () => {
      if (!window.confirm("進化前の元のポケモン・技カードと初期HPにリセットしますか？")) return;
      resetBattleStatesFromSetup();
      saveState();
      if (activeView === "battle") renderBattleView();
    });
  }

  function bindSetupEvents() {
    document.querySelectorAll("#setup-player-tabs .player-switch-tab").forEach((tab) => {
      tab.addEventListener("click", () => selectSetupPlayer(tab.dataset.setupPlayer));
    });
    $("btn-setup-quick-battle")?.addEventListener("click", startBattleFromSetup);
    $("btn-clear-opponent-poke")?.addEventListener("click", () => {
      state.setupP2.pokemonId = null;
      state.setupP2.moveIds = [];
      saveState();
      renderSetupView();
    });

    $("btn-start-battle").addEventListener("click", handleSetupReadyClick);
    $("btn-goto-moves").addEventListener("click", () => goToSetupStep("moves"));
    $("btn-back-to-pokemon").addEventListener("click", () => goToSetupStep("pokemon"));
    $("pokemon-search-input").addEventListener("input", (e) => {
      pokemonSearchQuery = e.target.value || "";
      renderSetupPokemonGrid();
    });
    $("btn-clear-selected-moves").addEventListener("click", () => {
      getSetupFor(setupPlayer).moveIds = [];
      saveState();
      renderSetupPlayerTabs();
      renderSetupSummary();
      renderSetupMovesGrid();
    });

    bindFilterPills("pokemon-category-pills", "pokeCategory", (val) => {
      activePokemonCategory = val;
      renderSetupPokemonGrid();
    });

    $("poke-roulette-close")?.addEventListener("click", closePokeRoulette);
    $("btn-poke-roulette-confirm")?.addEventListener("click", confirmRandomPokemon);
    $("btn-poke-roulette-retry")?.addEventListener("click", rollRandomPokemon);
    $("poke-roulette-overlay")?.addEventListener("click", (e) => {
      if (e.target.id === "poke-roulette-overlay" && pokeRoulettePhase === "decided") {
        closePokeRoulette();
      }
    });
  }

  function bindBattleEvents() {
    for (const key of ["p1", "p2"]) {
      const panel = getBattlePanel(key);
      panel?.querySelectorAll("[data-hp-delta]").forEach((btn) => {
        btn.addEventListener("click", () =>
          mutateHp(state.battle[key], Number(btn.dataset.hpDelta), panel, key, () => renderBattleHp(key))
        );
      });
    }

    const p1Panel = getBattlePanel("p1");
    const p1Avatar = p1Panel.querySelector('[data-role="poke-avatar"]');
    p1Avatar.addEventListener("click", () => {
      if (p1Avatar.dataset.zoomUrl) {
        openZoomModal(state.battle.p1.name, p1Avatar.dataset.zoomUrl, `初期HP: ${state.battle.p1.initialHp}`);
      }
    });
    p1Panel.querySelector('[data-action="open-evolve"]').addEventListener("click", () => openEvolveModal("p1"));

    $("btn-swap-turn").addEventListener("click", swapTurnOrder);
    $("btn-roll-turn").addEventListener("click", rollTurnOrder);
    $("turn-roulette-overlay").addEventListener("click", () => {
      if (turnRoulettePhase === "decided") closeTurnRoulette();
    });

    const p2Panel = getBattlePanel("p2");
    const p2Avatar = p2Panel.querySelector('[data-role="poke-avatar"]');
    p2Avatar?.addEventListener("click", () => {
      if (!isBothMode()) return;
      if (state.battle.p2.pokemonId && p2Avatar.dataset.zoomUrl) {
        openZoomModal(state.battle.p2.name, p2Avatar.dataset.zoomUrl, `初期HP: ${state.battle.p2.initialHp}`);
      } else {
        openOpponentSetupMidBattle();
      }
    });
    p2Panel.querySelector('[data-action="opponent-evolve"]').addEventListener("click", () => {
      if (isBothMode() && state.battle.p2.pokemonId) {
        openEvolveModal("p2");
        return;
      }
      stepFixedOpponentEvolution(state.battle.p2, p2Panel, "p2", () => renderBattleHp("p2"));
    });
    p2Panel.querySelector('[data-action="toggle-opponent-flip"]')?.addEventListener("click", toggleOpponentFlip);

    document.querySelectorAll("#battle-cards-tabs .battle-cards-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        battleCardsPlayer = tab.dataset.battleCardsPlayer === "p2" ? "p2" : "p1";
        if (is2on2Mode()) render2on2Scoreboard();
        renderBattleCards();
      });
    });
    $("btn-add-battle-card")?.addEventListener("click", () => {
      openSwapMoveModal(getActiveBattleCardsPlayerKey(), -1, is2on2Mode() ? getActive2on2UnitIndex() : null);
    });
    $("btn-edit-opponent-setup")?.addEventListener("click", openOpponentSetupMidBattle);

    $("btn-reveal-battle").addEventListener("click", () => setBattleStandby(false));
    $("btn-standby-back-setup").addEventListener("click", () => {
      goToSetupStep("moves");
      switchView("setup");
    });

    const wazaSection = document.querySelector(".waza-stack-section");
    wazaSection.querySelector('[data-action="hide-battle"]').addEventListener("click", () => setBattleStandby(true));
    wazaSection
      .querySelector('[data-action="unseal-all-cards"]')
      .addEventListener("click", () => resetBattleCardsFlag("sealed"));
    wazaSection
      .querySelector('[data-action="restore-all-cards"]')
      .addEventListener("click", () => resetBattleCardsFlag("used"));
  }

  function bind2on2ScoreboardEvents() {
    $("btn-swap-turn-2on2")?.addEventListener("click", swapTurnOrder);
    $("btn-roll-turn-2on2")?.addEventListener("click", rollTurnOrder);
    document
      .querySelector('#top-scoreboard-2on2 [data-action="toggle-opponent-flip"]')
      ?.addEventListener("click", toggleOpponentFlip);

    document.querySelectorAll("#top-scoreboard-2on2 .unit-2on2-card").forEach((cardEl) => {
      const side = cardEl.dataset.unitSide;
      const idx = Number(cardEl.dataset.unitIndex);

      if (side === "p1") {
        cardEl.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          battleCardsPlayer = idx === 1 ? "p2" : "p1";
          render2on2Scoreboard();
          renderBattleCards();
        });
        cardEl.querySelector('[data-role="unit-avatar"]')?.addEventListener("click", (e) => {
          e.stopPropagation();
          const unit = state.battle2on2.p1[idx];
          if (unit?.pokemonImage) openZoomModal(unit.name, unit.pokemonImage, `初期HP: ${unit.initialHp}`);
        });
        cardEl.querySelector('[data-action="unit-evolve"]')?.addEventListener("click", (e) => {
          e.stopPropagation();
          openEvolveModal("p1", idx);
        });
      } else if (side === "p2") {
        cardEl.querySelector('[data-action="unit-opp-evolve"]')?.addEventListener("click", (e) => {
          e.stopPropagation();
          stepFixedOpponentEvolution(state.battle2on2.p2[idx], cardEl, `p2-${idx}`, render2on2Scoreboard);
        });
      }

      cardEl.querySelectorAll("[data-unit-hp-delta]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          mutateHp(
            state.battle2on2[side][idx],
            Number(btn.dataset.unitHpDelta),
            cardEl,
            `${side}-${idx}`,
            render2on2Scoreboard
          );
        });
      });
    });
  }

  function bindModalEvents() {
    $("evolve-modal-close").addEventListener("click", closeEvolveModal);
    $("evolve-modal-cancel").addEventListener("click", closeEvolveModal);
    $("evolve-modal-confirm").addEventListener("click", confirmEvolution);
    $("btn-evolve-clear-moves").addEventListener("click", () => {
      evolveSelectedMoveIds = [];
      renderEvolveMovesGrid();
    });
    evolveModal.addEventListener("click", (e) => {
      if (e.target === evolveModal) closeEvolveModal();
    });

    $("swap-move-modal-close").addEventListener("click", closeSwapMoveModal);
    $("swap-multi-cancel")?.addEventListener("click", closeSwapMoveModal);
    $("swap-multi-confirm")?.addEventListener("click", confirmSwapMultiMoves);
    $("btn-swap-multi-clear")?.addEventListener("click", () => {
      swapSelectedMoveIds = [];
      renderSwapMovesGrid();
    });
    swapMoveModal.addEventListener("click", (e) => {
      if (e.target === swapMoveModal) closeSwapMoveModal();
    });

    $("zoom-close").addEventListener("click", closeZoomModal);
    zoomModal.addEventListener("click", (e) => {
      if (e.target === zoomModal) closeZoomModal();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (pokeRoulettePhase === "decided") closePokeRoulette();
      else if (turnRoulettePhase === "decided") closeTurnRoulette();
      else if (!zoomModal.hidden) closeZoomModal();
      else if (historyModal && !historyModal.hidden) closeHistoryModal();
      else if (!swapMoveModal.hidden) closeSwapMoveModal();
      else if (!evolveModal.hidden) closeEvolveModal();
    });
  }

  function bindAllEvents() {
    bindHomeAndHistoryEvents();
    bindSetupEvents();
    bindBattleEvents();
    bind2on2ScoreboardEvents();
    bindModalEvents();
  }

  // =========================================================================
  // Boot
  // =========================================================================
  async function init() {
    let jsonCatalog = null;
    try {
      jsonCatalog = await fetchCatalogFromJson();
    } catch {
      showToast("JSONの読み込みに失敗しました。ローカルサーバー経由で開いてください。");
    }
    state = loadState(jsonCatalog);
    bindAllEvents();
    switchView("home");
  }

  /* PWA（一時停止中：再開時はコメントアウトを解除し、下の解除処理を削除・コメントアウト）
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (window.location.protocol !== "https:" && window.location.protocol !== "http:") return;
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Ignore registration errors in unsupported environments
      });
    });
  }
  */

  // 登録済みの Service Worker とキャッシュが残っている場合に自動解除
  function unregisterServiceWorkers() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => regs.forEach((reg) => reg.unregister()))
      .catch(() => {});
    if ("caches" in window) {
      caches
        .keys()
        .then((keys) => keys.filter((k) => k.startsWith("plahojo-")).forEach((k) => caches.delete(k)))
        .catch(() => {});
    }
  }

  init();
  // registerServiceWorker();
  unregisterServiceWorkers();
})();
