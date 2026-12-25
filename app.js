(() => {
  "use strict";

  const STORAGE_KEY = "plakoro_helper_state_v8";
  const POKEMON_JSON_PATH = "data/pokemon.json";
  const MOVES_JSON_PATH = "data/moves.json";
  const EMOJI_JSON_PATH = "data/emoji.json";
  const MAX_MOVES = 4;
  const DEFAULT_HP = 120;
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
  let evolvePlayerKey = "p1"; // "p1" | "p2"
  let evolveUnitIndex = null; // null (1v1) | 0 | 1 (2on2)
  let evolveTargetPokemonId = null;
  let evolveSelectedMoveIds = [];
  let swapPlayerKey = "p1"; // "p1" | "p2"
  let swapUnitIndex = null; // null (1v1) | 0 | 1 (2on2)
  let swapCardIndex = -1; // >= 0 = single replace mode
  let swapMode = "single"; // "single" | "multi"
  let swapSelectedMoveIds = [];

  // Active HP count-up animation frames
  const hpAnimFrames = { p1: null, p2: null, "p1-0": null, "p1-1": null, "p2-0": null, "p2-1": null };

  // Turn-order roulette animation state
  let turnRouletteTimer = null;
  let turnRoulettePhase = "idle"; // "idle" | "rolling" | "decided"

  // Random Pokemon roulette animation state
  let pokeRouletteTimer = null;
  let pokeRoulettePhase = "idle"; // "idle" | "rolling" | "decided"
  let pokeRouletteWinner = null;

  // =========================================================================
  // Utilities & Lookup Helpers
  // =========================================================================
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
    if (!current || !current.evolvesTo) return null;
    return findPokemonById(current.evolvesTo);
  }

  function isMoveUsableByPokemon(move, pokemonObj) {
    if (!pokemonObj) return true;
    if (!Array.isArray(move.pokemon) || move.pokemon.length === 0) return true;
    return move.pokemon.includes(pokemonObj.id) || move.pokemon.includes(pokemonObj.name);
  }

  function showToast(message) {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 2400);
  }

  function restartAnimation(el, className) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }

  // =========================================================================
  // JSON Catalog Loading & State Persistence
  // =========================================================================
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
    if (emojiRes && emojiRes.ok) {
      try {
        const parsedEmoji = await emojiRes.json();
        emojiCatalog = {
          pokemon: Array.isArray(parsedEmoji?.pokemon) ? parsedEmoji.pokemon : [],
          symbols: parsedEmoji?.symbols || {}
        };
      } catch {
        // keep empty fallback
      }
    }
    const pokeArr = Array.isArray(pokeData) ? pokeData : pokeData?.pokemon;
    const moveArr = Array.isArray(moveData) ? moveData : moveData?.moves;

    return {
      pokemon: normalizePokemonList(pokeArr),
      moves: normalizeMovesList(moveArr)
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

  function isBothMode() {
    return activeMode === "both";
  }

  function is2on2Mode() {
    return activeMode === "2on2";
  }

  function hasDualSetupTabs() {
    return isBothMode() || is2on2Mode();
  }

  function getSetupFor(playerKey) {
    if (is2on2Mode()) {
      return playerKey === "p2" ? state.setup2on2[1] : state.setup2on2[0];
    }
    return playerKey === "p2" ? state.setupP2 : state.setup;
  }

  function getActive2on2UnitIndex() {
    return battleCardsPlayer === "p2" ? 1 : 0;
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

  function buildMyBattleStateFromSetup(catalog, setup) {
    return buildBattlePlayerFromSetup(catalog, setup, "p1");
  }

  function buildDefaultOpponentState(initialHp = DEFAULT_HP) {
    const hp = normalizePositiveInt(initialHp, DEFAULT_HP);
    return { name: "相手", startName: "相手", pokemonId: null, pokemonImage: "", initialHp: hp, hp, cards: [] };
  }

  function buildDefaultState(catalogInput) {
    const catalog = catalogInput || { pokemon: [], moves: [] };
    const starters = catalog.pokemon.filter((p) => p.selectableAtStart !== false);
    const firstPoke = starters[0] || null;
    const setup = {
      pokemonId: firstPoke ? firstPoke.id : null,
      moveIds: catalog.moves
        .filter((m) => isMoveUsableByPokemon(m, firstPoke))
        .slice(0, MAX_MOVES)
        .map((m) => m.id)
    };
    const setupP2 = {
      pokemonId: null,
      moveIds: []
    };
    const setup2on2 = [
      {
        pokemonId: firstPoke ? firstPoke.id : null,
        moveIds: catalog.moves
          .filter((m) => isMoveUsableByPokemon(m, firstPoke))
          .slice(0, MAX_MOVES)
          .map((m) => m.id)
      },
      {
        pokemonId: null,
        moveIds: []
      }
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
        p1: buildMyBattleStateFromSetup(catalog, setup),
        p2: buildDefaultOpponentState(DEFAULT_HP)
      },
      battle2on2: {
        p1: [
          buildBattlePlayerFromSetup(catalog, setup2on2[0], "p1-0"),
          buildBattlePlayerFromSetup(catalog, setup2on2[1], "p1-1")
        ],
        p2: [
          buildDefaultOpponentState(DEFAULT_HP),
          buildDefaultOpponentState(DEFAULT_HP)
        ]
      }
    };
  }

  function hydrateBattlePlayer(raw, catalog, fallbackPlayer, idPrefix, defaultName) {
    if (!raw || typeof raw !== "object") return fallbackPlayer;
    const initialHp = normalizePositiveInt(raw.initialHp, DEFAULT_HP);
    const hp = Number.isFinite(Number(raw.hp)) ? Math.max(0, Math.floor(Number(raw.hp))) : initialHp;
    const matchedPoke = raw.pokemonId ? catalog.pokemon.find((pk) => pk.id === raw.pokemonId) : null;
    const rawCards = Array.isArray(raw.cards) ? raw.cards : [];
    const name = typeof raw.name === "string" ? raw.name : defaultName;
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

      const sSrc = parsed?.setup;
      const validPokeId =
        sSrc && catalog.pokemon.some((pk) => pk.id === sSrc.pokemonId && pk.selectableAtStart !== false)
          ? sSrc.pokemonId
          : fallback.setup.pokemonId;
      const validMoveIds = Array.isArray(sSrc?.moveIds)
        ? sSrc.moveIds.filter((id) => catalog.moves.some((m) => m.id === id)).slice(0, MAX_MOVES)
        : fallback.setup.moveIds;
      const setup = { pokemonId: validPokeId, moveIds: validMoveIds };

      const s2Src = parsed?.setupP2;
      const validP2PokeId =
        s2Src?.pokemonId && catalog.pokemon.some((pk) => pk.id === s2Src.pokemonId && pk.selectableAtStart !== false)
          ? s2Src.pokemonId
          : null;
      const validP2MoveIds = Array.isArray(s2Src?.moveIds)
        ? s2Src.moveIds.filter((id) => catalog.moves.some((m) => m.id === id)).slice(0, MAX_MOVES)
        : [];
      const setupP2 = { pokemonId: validP2PokeId, moveIds: validP2MoveIds };

      const raw2on2 = Array.isArray(parsed?.setup2on2) ? parsed.setup2on2 : [];
      const setup2on2 = [0, 1].map((idx) => {
        const src = raw2on2[idx];
        const pid =
          src?.pokemonId && catalog.pokemon.some((pk) => pk.id === src.pokemonId && pk.selectableAtStart !== false)
            ? src.pokemonId
            : idx === 0
              ? fallback.setup2on2[0].pokemonId
              : null;
        const mids = Array.isArray(src?.moveIds)
          ? src.moveIds.filter((id) => catalog.moves.some((m) => m.id === id)).slice(0, MAX_MOVES)
          : idx === 0
            ? fallback.setup2on2[0].moveIds
            : [];
        return { pokemonId: pid, moveIds: mids };
      });

      const p1 = hydrateBattlePlayer(
        parsed?.battle?.p1,
        catalog,
        buildMyBattleStateFromSetup(catalog, setup),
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

      const firstPlayer = parsed?.battle?.firstPlayer === "p2" ? "p2" : "p1";
      const standby = Boolean(parsed?.battle?.standby);
      const opponentFlipped = parsed?.battle?.opponentFlipped !== false;
      const historyRecorded = Boolean(parsed?.battle?.historyRecorded);
      const history = normalizeHistoryList(parsed?.history);
      return {
        catalog,
        setup,
        setupP2,
        setup2on2,
        history,
        battle: { firstPlayer, standby, opponentFlipped, historyRecorded, p1, p2 },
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
      // ignore storage errors
    }
  }

  // =========================================================================
  // Shared DOM Builders (Placeholders, Avatars, Selectable Move Cards, Pills)
  // =========================================================================
  function createPlaceholderElement(tagText, name, note) {
    const wrap = document.createElement("div");
    wrap.className = "move-card-placeholder";

    const tag = document.createElement("span");
    tag.className = "placeholder-tag";
    tag.textContent = tagText;
    wrap.appendChild(tag);

    const title = document.createElement("div");
    title.className = "placeholder-title";
    title.textContent = name;
    wrap.appendChild(title);

    if (note) {
      const noteEl = document.createElement("div");
      noteEl.className = "placeholder-note";
      noteEl.textContent = note;
      wrap.appendChild(noteEl);
    }
    return wrap;
  }

  function renderAvatarInto(containerEl, imageUrl, fallbackName, fallbackLen = 3) {
    if (!containerEl) return;
    containerEl.innerHTML = "";
    if (imageUrl) {
      const img = document.createElement("img");
      img.src = imageUrl;
      img.alt = fallbackName;
      img.onerror = () => {
        containerEl.textContent = fallbackName.slice(0, fallbackLen);
      };
      containerEl.appendChild(img);
      return;
    }
    containerEl.textContent = fallbackName.slice(0, fallbackLen);
  }

  function createSelectableMoveCard(move, { badgeText = "", badgeClass = "card-selected-badge", isSelected = false, isDimmed = false, showNote = false, onClick }) {
    const cardEl = document.createElement("article");
    cardEl.className = "move-card";
    if (isSelected) cardEl.classList.add("is-selected");
    if (isDimmed) cardEl.classList.add("is-used");
    cardEl.addEventListener("click", onClick);

    if (badgeText) {
      const badge = document.createElement("span");
      badge.className = badgeClass;
      badge.textContent = badgeText;
      cardEl.appendChild(badge);
    }

    let zoomBtn = null;
    const mediaEl = document.createElement("div");
    mediaEl.className = "move-card-media";
    if (move.image) {
      const img = document.createElement("img");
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

    const captionEl = document.createElement("div");
    captionEl.className = "move-card-caption";
    const captionRow = document.createElement("div");
    captionRow.className = "move-card-caption-row";

    const nameEl = document.createElement("div");
    nameEl.className = "move-card-name";
    nameEl.textContent = move.name;
    nameEl.title = move.name;
    captionRow.appendChild(nameEl);

    if (move.image) {
      zoomBtn = document.createElement("button");
      zoomBtn.type = "button";
      zoomBtn.className = "card-zoom-inline-btn";
      zoomBtn.title = "拡大表示";
      zoomBtn.setAttribute("aria-label", `${move.name}を拡大表示`);
      zoomBtn.textContent = "🔍";
      zoomBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openZoomModal(move.name, move.image, move.note, move);
      });
      captionRow.appendChild(zoomBtn);
    }

    captionEl.appendChild(captionRow);

    if (showNote && move.note) {
      const noteEl = document.createElement("div");
      noteEl.className = "move-card-note";
      noteEl.textContent = move.note;
      captionEl.appendChild(noteEl);
    }
    cardEl.appendChild(captionEl);

    return cardEl;
  }

  function setActiveFilterPill(containerId, dataAttr, value) {
    document.querySelectorAll(`#${containerId} .filter-pill`).forEach((el) => {
      el.classList.toggle("is-active", el.dataset[dataAttr] === value);
    });
  }

  function bindFilterPills(containerId, dataAttr, onChange) {
    document.querySelectorAll(`#${containerId} .filter-pill`).forEach((pill) => {
      pill.addEventListener("click", () => {
        const value = pill.dataset[dataAttr] || "all";
        setActiveFilterPill(containerId, dataAttr, value);
        onChange(value);
      });
    });
  }

  // =========================================================================
  // View Switching & Mode Selection
  // =========================================================================
  function selectMode(modeName) {
    if (modeName !== "normal" && modeName !== "both" && modeName !== "2on2") return;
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
    // Preserve current damage taken if opponent already took damage
    const damageTaken = Math.max(0, prevP2.initialHp - prevP2.hp);
    nextP2.hp = Math.max(0, nextP2.initialHp - damageTaken);
    state.battle.p2 = nextP2;
    midBattleOpponentEdit = false;
    battleCardsPlayer = "p2";
    saveState();
    switchView("battle");
  }

  function switchView(viewName) {
    if (viewName === "home") activeView = "home";
    else if (viewName === "battle") activeView = "battle";
    else activeView = "setup";

    if (activeView !== "setup") midBattleOpponentEdit = false;
    if (!hasDualSetupTabs()) {
      setupPlayer = "p1";
      battleCardsPlayer = "p1";
    }

    const isHome = activeView === "home";
    const isSetup = activeView === "setup";
    const isBattle = activeView === "battle";

    const headerEl = document.getElementById("app-header");
    if (headerEl) headerEl.hidden = isHome;

    const homeEl = document.getElementById("view-home");
    if (homeEl) homeEl.hidden = !isHome;
    document.getElementById("view-setup").hidden = !isSetup;
    document.getElementById("view-battle").hidden = !isBattle;

    const tabSetup = document.getElementById("tab-setup");
    const tabBattle = document.getElementById("tab-battle");
    tabSetup.classList.toggle("is-active", isSetup);
    tabSetup.setAttribute("aria-selected", String(isSetup));
    tabBattle.classList.toggle("is-active", isBattle);
    tabBattle.setAttribute("aria-selected", String(isBattle));

    if (isHome) {
      closeTurnRoulette();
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
    if (isBothMode()) {
      if (setupPlayer === "p1" && !state.setupP2.pokemonId) {
        selectSetupPlayer("p2");
        return;
      }
      if (setupPlayer === "p2" && !state.setup.pokemonId) {
        selectSetupPlayer("p1");
        return;
      }
    }
    if (is2on2Mode()) {
      if (setupPlayer === "p1" && !state.setup2on2[1].pokemonId) {
        selectSetupPlayer("p2");
        return;
      }
      if (setupPlayer === "p2" && !state.setup2on2[0].pokemonId) {
        selectSetupPlayer("p1");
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
    if (is2on2Mode()) {
      state.battle2on2.p1 = [
        buildBattlePlayerFromSetup(state.catalog, state.setup2on2[0], "p1-0"),
        buildBattlePlayerFromSetup(state.catalog, state.setup2on2[1], "p1-1")
      ];
      state.battle2on2.p2 = [
        buildDefaultOpponentState(DEFAULT_HP),
        buildDefaultOpponentState(DEFAULT_HP)
      ];
    } else {
      state.battle.p1 = buildBattlePlayerFromSetup(state.catalog, state.setup, "p1");
      state.battle.p2 = isBothMode()
        ? buildBattlePlayerFromSetup(state.catalog, state.setupP2, "p2")
        : buildDefaultOpponentState(DEFAULT_HP);
    }
    state.battle.standby = false;
    state.battle.historyRecorded = false;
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
    const overlay = document.getElementById("turn-roulette-overlay");
    if (overlay) overlay.hidden = true;
  }

  function rollTurnOrder() {
    if (turnRoulettePhase === "rolling") return;
    closeTurnRoulette();
    restartAnimation(document.getElementById("btn-roll-turn"), "is-rolling");

    const winner = Math.random() < 0.5 ? "p1" : "p2";
    const overlay = document.getElementById("turn-roulette-overlay");
    const card = overlay?.querySelector(".turn-roulette-card");
    const statusEl = document.getElementById("turn-roulette-status");
    const centerEl = document.getElementById("turn-roulette-center");
    const resultEl = document.getElementById("turn-roulette-result");
    const hintEl = document.getElementById("turn-roulette-hint");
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

    // Decelerating intervals ending on the chosen winner (randomize parity so start side is unpredictable)
    const delays =
      Math.random() < 0.5
        ? [65, 70, 80, 90, 105, 125, 150, 185, 230]
        : [60, 65, 70, 80, 90, 105, 125, 150, 185, 230];
    // Ensure total ticks land cleanly on `winner`
    const startWithWinner = (delays.length - 1) % 2 === 0;
    let current = startWithWinner ? winner : winner === "p1" ? "p2" : "p1";
    let stepIdx = 0;

    const tick = () => {
      slotP1.classList.toggle("is-active", current === "p1");
      slotP2.classList.toggle("is-active", current === "p2");

      if (stepIdx >= delays.length - 1) {
        // Finalize on winner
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
        return;
      }

      const waitMs = delays[stepIdx];
      stepIdx += 1;
      current = current === "p1" ? "p2" : "p1";
      turnRouletteTimer = setTimeout(tick, waitMs);
    };

    tick();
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
  // Setup Screen (2-Step Wizard: Pokemon -> Move Cards, Supports P1 & P2)
  // =========================================================================
  function renderSetupPlayerTabs() {
    const bar = document.getElementById("setup-player-bar");
    if (!bar) return;
    const showTabs = hasDualSetupTabs();
    bar.hidden = !showTabs;
    if (!showTabs) return;

    const twoMode = is2on2Mode();
    const label1 = document.getElementById("setup-tab-p1-label");
    const label2 = document.getElementById("setup-tab-p2-label");
    if (label1) label1.textContent = twoMode ? "1体目" : "自分";
    if (label2) label2.textContent = twoMode ? "2体目" : "相手（任意）";

    document.querySelectorAll("#setup-player-tabs .player-switch-tab").forEach((tab) => {
      const isActive = tab.dataset.setupPlayer === setupPlayer;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    const s1 = getSetupFor("p1");
    const s2 = getSetupFor("p2");
    const p1Poke = findPokemonById(s1.pokemonId);
    const p2Poke = findPokemonById(s2.pokemonId);
    const p1Sub = document.getElementById("setup-tab-p1-sub");
    const p2Sub = document.getElementById("setup-tab-p2-sub");
    if (p1Sub) p1Sub.textContent = p1Poke ? `${p1Poke.name} (${s1.moveIds.length}枚)` : "未選択";
    if (p2Sub) {
      p2Sub.textContent = p2Poke
        ? `${p2Poke.name} (${s2.moveIds.length}枚)`
        : s2.moveIds.length > 0
          ? `技 ${s2.moveIds.length}枚`
          : twoMode
            ? "未選択"
            : "未設定";
    }

    const quickBtn = document.getElementById("btn-setup-quick-battle");
    if (quickBtn) {
      quickBtn.textContent = midBattleOpponentEdit ? "対戦へ反映" : "対戦へ ▶";
    }
  }

  function renderSetupView() {
    renderSetupPlayerTabs();
    renderSetupSummary();
    renderSetupStep();
    renderSetupPokemonGrid();
    renderSetupMovesGrid();
  }

  function renderSetupStep() {
    document.getElementById("setup-step-pokemon").hidden = setupStep !== "pokemon";
    document.getElementById("setup-step-moves").hidden = setupStep !== "moves";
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

    document.getElementById("setup-poke-name").textContent = pokeName;
    document.getElementById("setup-hp").textContent = `HP ${poke ? poke.hp : DEFAULT_HP}`;
    document.getElementById("setup-moves-count").textContent = `技 ${moveCount} / ${MAX_MOVES}枚`;
    document.getElementById("setup-moves-poke-name").textContent = pokeName;
    document.getElementById("setup-moves-selected-pill").textContent = `選択中: ${moveCount} / ${MAX_MOVES}枚`;

    const clearOppBtn = document.getElementById("btn-clear-opponent-poke");
    if (clearOppBtn) {
      clearOppBtn.hidden = !(isBothMode() && isP2 && Boolean(currentSetup.pokemonId));
    }

    const startBtn = document.getElementById("btn-start-battle");
    if (startBtn) {
      startBtn.textContent = midBattleOpponentEdit ? "対戦へ反映" : "準備完了";
    }

    const fallbackLabel = twoMode ? (isP2 ? "2体目" : "1体目") : isP2 ? "相手" : "自分";
    renderAvatarInto(document.getElementById("setup-avatar"), poke?.image || "", poke?.name || fallbackLabel);
    renderAvatarInto(document.getElementById("setup-moves-avatar"), poke?.image || "", poke?.name || fallbackLabel);
  }

  function getFilteredSetupPokemonList() {
    const query = pokemonSearchQuery.trim().toLowerCase();
    return state.catalog.pokemon.filter((poke) => {
      if (poke.selectableAtStart === false) return false;
      const catMatch =
        activePokemonCategory === "all" || poke.categories.includes(activePokemonCategory);
      const queryMatch =
        !query ||
        poke.name.toLowerCase().includes(query) ||
        poke.note.toLowerCase().includes(query);
      return catMatch && queryMatch;
    });
  }

  function closePokeRoulette() {
    if (pokeRouletteTimer) {
      clearTimeout(pokeRouletteTimer);
      pokeRouletteTimer = null;
    }
    pokeRoulettePhase = "idle";
    pokeRouletteWinner = null;
    const overlay = document.getElementById("poke-roulette-overlay");
    if (overlay) overlay.hidden = true;
  }

  function confirmRandomPokemon() {
    if (!pokeRouletteWinner) return;
    const poke = pokeRouletteWinner;
    const currentSetup = getSetupFor(setupPlayer);
    currentSetup.pokemonId = poke.id;
    currentSetup.moveIds = currentSetup.moveIds.filter((moveId) => {
      const move = findMoveById(moveId);
      return move ? isMoveUsableByPokemon(move, poke) : false;
    });
    saveState();
    closePokeRoulette();
    goToSetupStep("moves");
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

    const overlay = document.getElementById("poke-roulette-overlay");
    const card = overlay?.querySelector(".poke-roulette-card");
    const statusEl = document.getElementById("poke-roulette-status");
    const avatarEl = document.getElementById("poke-roulette-avatar");
    const nameEl = document.getElementById("poke-roulette-name");
    const hpEl = document.getElementById("poke-roulette-hp");
    const actionsEl = document.getElementById("poke-roulette-actions");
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

    const delays = [55, 60, 65, 75, 85, 100, 120, 145, 175, 210, 260];
    let stepIdx = 0;
    let lastId = null;

    const showCandidate = (poke) => {
      renderAvatarInto(avatarEl, poke.image, poke.name, 4);
      nameEl.textContent = poke.name;
      avatarEl.classList.remove("is-tick");
      void avatarEl.offsetWidth;
      avatarEl.classList.add("is-tick");
    };

    const tick = () => {
      if (stepIdx >= delays.length - 1) {
        pokeRoulettePhase = "decided";
        showCandidate(winner);
        card.classList.add("is-decided");
        statusEl.textContent = "✨ キミに決めた！ ✨";
        hpEl.textContent = `初期HP ${winner.hp}`;
        actionsEl.hidden = false;
        return;
      }

      let pick = pool[Math.floor(Math.random() * pool.length)];
      if (pool.length > 1 && pick.id === lastId) {
        pick = pool[(pool.indexOf(pick) + 1) % pool.length];
      }
      lastId = pick.id;
      showCandidate(pick);

      const waitMs = delays[stepIdx];
      stepIdx += 1;
      pokeRouletteTimer = setTimeout(tick, waitMs);
    };

    tick();
  }

  function renderSetupPokemonGrid() {
    const gridEl = document.getElementById("setup-pokemon-grid");
    const currentSetup = getSetupFor(setupPlayer);
    const list = getFilteredSetupPokemonList();

    gridEl.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = "条件に一致するポケモンが見つかりません。";
      gridEl.appendChild(empty);
      return;
    }

    list.forEach((poke) => {
      const cardEl = document.createElement("article");
      cardEl.className = "pokemon-card is-image-only";
      if (poke.id === currentSetup.pokemonId) cardEl.classList.add("is-selected");
      cardEl.title = `${poke.name}（HP ${poke.hp}）`;
      cardEl.setAttribute("aria-label", poke.name);

      cardEl.addEventListener("click", () => {
        currentSetup.pokemonId = poke.id;
        currentSetup.moveIds = currentSetup.moveIds.filter((moveId) => {
          const move = findMoveById(moveId);
          return move ? isMoveUsableByPokemon(move, poke) : false;
        });
        saveState();
        goToSetupStep("moves");
      });

      const mediaEl = document.createElement("div");
      mediaEl.className = "pokemon-card-media";
      if (poke.image) {
        const img = document.createElement("img");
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

    // Random selection tile at the end of the grid
    const randomCard = document.createElement("article");
    randomCard.className = "pokemon-card is-image-only is-random-tile";
    randomCard.title = "ランダムに選ぶ";
    randomCard.setAttribute("role", "button");
    randomCard.setAttribute("tabindex", "0");
    randomCard.setAttribute("aria-label", "ポケモンをランダムに選ぶ");
    randomCard.addEventListener("click", rollRandomPokemon);
    randomCard.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        rollRandomPokemon();
      }
    });

    const randomMedia = document.createElement("div");
    randomMedia.className = "pokemon-random-media";
    const randomMark = document.createElement("span");
    randomMark.className = "pokemon-random-mark";
    randomMark.textContent = "？";
    const randomLabel = document.createElement("span");
    randomLabel.className = "pokemon-random-label";
    randomLabel.textContent = "ランダム";
    randomMedia.appendChild(randomMark);
    randomMedia.appendChild(randomLabel);
    randomCard.appendChild(randomMedia);
    gridEl.appendChild(randomCard);
  }

  function renderSetupMovesGrid() {
    const gridEl = document.getElementById("setup-moves-grid");
    const currentSetup = getSetupFor(setupPlayer);
    const selectedPoke = findPokemonById(currentSetup.pokemonId);

    const list = selectedPoke
      ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, selectedPoke))
      : state.catalog.moves;

    gridEl.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${selectedPoke ? selectedPoke.name : "選択ポケモン"} 用の技カードがありません。`;
      gridEl.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const selectedIdx = currentSetup.moveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      gridEl.appendChild(
        createSelectableMoveCard(move, {
          isSelected,
          badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
          showNote: true,
          onClick: () => {
            const arr = currentSetup.moveIds;
            const pos = arr.indexOf(move.id);
            if (pos === -1) {
              if (arr.length >= MAX_MOVES) {
                showToast(`技カードは${MAX_MOVES}種類まで選択できます（選択中の技を外してから選んでください）`);
                return;
              }
              arr.push(move.id);
            } else {
              arr.splice(pos, 1);
            }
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
  function getBattlePanel(playerKey) {
    return document.querySelector(`#top-scoreboard .score-side[data-player="${playerKey}"]`);
  }

  function get2on2UnitCard(side, index) {
    return document.querySelector(
      `#top-scoreboard-2on2 .unit-2on2-card[data-unit-side="${side}"][data-unit-index="${index}"]`
    );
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

    if (isEvolution) {
      restartAnimation(containerEl, "is-evolving");
    }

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

  function playHpEffect(playerKey, fromHp, toHp, opts = {}) {
    playHpEffectOnContainer(getBattlePanel(playerKey), playerKey, fromHp, toHp, opts);
  }

  function change2on2Hp(side, index, delta) {
    const unit = state.battle2on2?.[side]?.[index];
    if (!unit) return;
    const amount = Math.trunc(Number(delta));
    if (!Number.isFinite(amount) || amount === 0) return;

    const prevHp = unit.hp;
    const nextHp = Math.max(0, prevHp + amount);
    if (nextHp === prevHp) return;

    unit.hp = nextHp;
    saveState();
    render2on2Scoreboard();
    playHpEffectOnContainer(get2on2UnitCard(side, index), `${side}-${index}`, prevHp, nextHp);
  }

  function evolve2on2OpponentHp(index, nextInitial) {
    const opp = state.battle2on2?.p2?.[index];
    if (!opp) return;
    const normalized = normalizePositiveInt(nextInitial, opp.initialHp);
    const diff = normalized - opp.initialHp;
    if (diff === 0) return;

    const prevHp = opp.hp;
    const nextHp = Math.max(0, prevHp + diff);
    opp.initialHp = normalized;
    opp.hp = nextHp;
    saveState();
    render2on2Scoreboard();
    playHpEffectOnContainer(get2on2UnitCard("p2", index), `p2-${index}`, prevHp, nextHp, {
      isEvolution: diff > 0
    });
  }

  function changeHp(playerKey, delta) {
    const player = state.battle[playerKey];
    const amount = Math.trunc(Number(delta));
    if (!Number.isFinite(amount) || amount === 0) return;

    const prevHp = player.hp;
    const nextHp = Math.max(0, prevHp + amount);
    if (nextHp === prevHp) return;

    player.hp = nextHp;
    saveState();
    renderBattleHp(playerKey);
    playHpEffect(playerKey, prevHp, nextHp);
  }

  function evolveOpponentHp(nextInitial) {
    const opp = state.battle.p2;
    const normalized = normalizePositiveInt(nextInitial, opp.initialHp);
    const diff = normalized - opp.initialHp;
    if (diff === 0) return;

    const prevHp = opp.hp;
    const nextHp = Math.max(0, prevHp + diff);
    opp.initialHp = normalized;
    opp.hp = nextHp;
    saveState();
    renderBattleHp("p2");
    playHpEffect("p2", prevHp, nextHp, { isEvolution: diff > 0 });
  }

  // =========================================================================
  // Battle Screen: Move Card 1-Tap Use / Restore / Seal (P1, P2, & 2on2)
  // =========================================================================
  function getActiveBattleCardsPlayerKey() {
    return hasDualSetupTabs() && battleCardsPlayer === "p2" ? "p2" : "p1";
  }

  function getActiveBattleCardsOwner() {
    if (is2on2Mode()) {
      return state.battle2on2.p1[getActive2on2UnitIndex()];
    }
    return state.battle[getActiveBattleCardsPlayerKey()];
  }

  function updateActiveBattleCard(cardId, mutator) {
    const owner = getActiveBattleCardsOwner();
    if (!owner || !Array.isArray(owner.cards)) return;
    const card = owner.cards.find((c) => c.id === cardId);
    if (!card) return;
    if (mutator(card) === false) return;
    saveState();
    renderBattleCards();
  }

  function unsealAllBattleCards() {
    const owner = getActiveBattleCardsOwner();
    const cards = owner?.cards || [];
    if (!cards.some((c) => c.sealed)) return;
    cards.forEach((c) => {
      c.sealed = false;
    });
    saveState();
    renderBattleCards();
  }

  function restoreAllBattleCards() {
    const owner = getActiveBattleCardsOwner();
    const cards = owner?.cards || [];
    if (!cards.some((c) => c.used)) return;
    cards.forEach((c) => {
      c.used = false;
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
      p2Panel.querySelectorAll(".score-hp-center").forEach((el) => {
        el.classList.toggle("is-flipped", isFlipped);
      });
      const turnBadge = p2Panel.querySelector('[data-role="turn-badge"]');
      if (turnBadge) turnBadge.classList.toggle("is-flipped", isFlipped);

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

  function render2on2Scoreboard() {
    const activeIdx = getActive2on2UnitIndex();

    [0, 1].forEach((idx) => {
      const unit = state.battle2on2.p1[idx];
      const cardEl = get2on2UnitCard("p1", idx);
      if (!unit || !cardEl) return;

      cardEl.classList.toggle("is-active", idx === activeIdx);
      cardEl.classList.toggle("is-zero", unit.hp === 0);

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

      const hpEl = cardEl.querySelector('[data-role="hp-current"]');
      if (hpEl) {
        hpEl.textContent = String(unit.hp);
        hpEl.classList.toggle("is-zero", unit.hp === 0);
        hpEl.classList.toggle("is-overhealed", unit.hp > unit.initialHp);
      }
      const statusEl = cardEl.querySelector('[data-role="hp-status"]');
      if (statusEl) {
        statusEl.className = "score-hp-badge";
        if (unit.hp === 0) {
          statusEl.textContent = "ひんし";
          statusEl.classList.add("ko");
          statusEl.hidden = false;
        } else {
          statusEl.hidden = true;
        }
      }
    });

    [0, 1].forEach((idx) => {
      const opp = state.battle2on2.p2[idx];
      const cardEl = get2on2UnitCard("p2", idx);
      if (!opp || !cardEl) return;

      cardEl.classList.toggle("is-zero", opp.hp === 0);

      const stageTag = cardEl.querySelector('[data-role="opp-stage-tag"]');
      if (stageTag) stageTag.textContent = `相手${idx + 1} (${opp.initialHp})`;

      const evoBtn = cardEl.querySelector('[data-action="unit-opp-evolve"]');
      if (evoBtn) {
        const canEvolve = opp.initialHp < 180;
        evoBtn.disabled = !canEvolve;
        evoBtn.textContent = canEvolve ? "進化" : "進化済";
      }

      const hpEl = cardEl.querySelector('[data-role="hp-current"]');
      if (hpEl) {
        hpEl.textContent = String(opp.hp);
        hpEl.classList.toggle("is-zero", opp.hp === 0);
        hpEl.classList.toggle("is-overhealed", opp.hp > opp.initialHp);
      }
      const statusEl = cardEl.querySelector('[data-role="hp-status"]');
      if (statusEl) {
        statusEl.className = "score-hp-badge";
        if (opp.hp === 0) {
          statusEl.textContent = "ひんし";
          statusEl.classList.add("ko");
          statusEl.hidden = false;
        } else {
          statusEl.hidden = true;
        }
      }
    });
  }

  function renderBattleView() {
    const isStandby = Boolean(state.battle.standby);
    const standbyEl = document.getElementById("battle-standby");
    const activeEl = document.getElementById("battle-active");
    if (standbyEl) standbyEl.hidden = !isStandby;
    if (activeEl) activeEl.hidden = isStandby;

    const metaPill = document.getElementById("standby-meta-pill");
    if (metaPill) {
      if (is2on2Mode()) {
        const total2on2 =
          (state.battle2on2.p1[0]?.cards?.length || 0) + (state.battle2on2.p1[1]?.cards?.length || 0);
        metaPill.textContent = `2体合計 ${total2on2}枚セット済み`;
      } else {
        metaPill.textContent = `技カード ${state.battle.p1.cards.length}枚セット済み`;
      }
    }
    if (isStandby) return;

    const twoMode = is2on2Mode();
    const sb1v1 = document.getElementById("top-scoreboard");
    const sb2on2 = document.getElementById("top-scoreboard-2on2");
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

    // p2 (Opponent)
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
    if (stageTag) {
      stageTag.hidden = hasPoke;
    }
    if (nameLabel) {
      nameLabel.hidden = !hasPoke;
      if (hasPoke) nameLabel.textContent = player.name;
    }
  }

  function renderBattleHp(playerKey) {
    const panel = getBattlePanel(playerKey);
    const player = state.battle[playerKey];
    const hpEl = panel.querySelector('[data-role="hp-current"]');
    const statusEl = panel.querySelector('[data-role="hp-status"]');

    hpEl.textContent = String(player.hp);
    hpEl.classList.toggle("is-zero", player.hp === 0);
    hpEl.classList.toggle("is-overhealed", player.hp > player.initialHp);
    panel.classList.toggle("is-zero", player.hp === 0);

    statusEl.className = "score-hp-badge";
    if (player.hp === 0) {
      statusEl.textContent = "ひんし";
      statusEl.classList.add("ko");
      statusEl.hidden = false;
    } else {
      statusEl.hidden = true;
    }

    if (playerKey === "p2") {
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
          const canEvolve = player.initialHp < 180;
          oppEvoBtn.disabled = !canEvolve;
          oppEvoBtn.textContent = canEvolve ? "進化" : "進化済";
          oppEvoBtn.title = "相手の基準HPを進化（+30）";
        }
      }
    }

    renderKoRecordBar();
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
    const p1Emoji = getPokemonEmojiByName(entry.p1EndName);
    const p2Emoji = getPokemonEmojiByName(entry.p2EndName);
    return `${firstSym}${p1Emoji}${resultSym}${p2Emoji}${secondSym}`;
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
    const countEl = document.getElementById("home-history-count");
    if (countEl) {
      countEl.textContent = `${state?.history?.length || 0}件`;
    }
  }

  function recordCurrentBattleToHistory(result) {
    const p1 = state.battle.p1;
    const p2 = state.battle.p2;
    const entry = {
      id: `hist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      firstPlayer: state.battle.firstPlayer === "p2" ? "p2" : "p1",
      result: result === "lose" ? "lose" : "win",
      p1StartName: p1.startName || p1.name || "自分",
      p1EndName: p1.name || "自分",
      p2StartName: p2.startName || p2.name || "相手",
      p2EndName: p2.name || "相手"
    };
    state.history.unshift(entry);
    state.battle.historyRecorded = true;
    saveState();
    renderKoRecordBar();
    renderHomeHistoryCount();
    showToast("対戦履歴に記録しました");
  }

  function renderKoRecordBar() {
    const bar = document.getElementById("ko-record-bar");
    const labelEl = document.getElementById("ko-record-label");
    const actionsEl = document.getElementById("ko-record-actions");
    if (!bar || !labelEl || !actionsEl) return;

    const p1Zero = state.battle.p1.hp === 0;
    const p2Zero = state.battle.p2.hp === 0;
    const shouldShow = isBothMode() && !state.battle.historyRecorded && (p1Zero || p2Zero);
    bar.hidden = !shouldShow;
    if (!shouldShow) return;

    actionsEl.innerHTML = "";
    if (p2Zero && !p1Zero) {
      labelEl.textContent = "🏆 勝利！";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-ko-record";
      btn.textContent = "📝 履歴に記録";
      btn.addEventListener("click", () => recordCurrentBattleToHistory("win"));
      actionsEl.appendChild(btn);
    } else if (p1Zero && !p2Zero) {
      labelEl.textContent = "💦 敗北";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-ko-record is-lose";
      btn.textContent = "📝 履歴に記録";
      btn.addEventListener("click", () => recordCurrentBattleToHistory("lose"));
      actionsEl.appendChild(btn);
    } else {
      labelEl.textContent = "⚔️ 決着";
      const winBtn = document.createElement("button");
      winBtn.type = "button";
      winBtn.className = "btn-ko-record";
      winBtn.textContent = "🏆 勝ちで記録";
      winBtn.addEventListener("click", () => recordCurrentBattleToHistory("win"));

      const loseBtn = document.createElement("button");
      loseBtn.type = "button";
      loseBtn.className = "btn-ko-record is-lose";
      loseBtn.textContent = "💦 負けで記録";
      loseBtn.addEventListener("click", () => recordCurrentBattleToHistory("lose"));

      actionsEl.appendChild(winBtn);
      actionsEl.appendChild(loseBtn);
    }
  }

  const historyModal = document.getElementById("history-modal");

  function openHistoryModal() {
    renderHistoryModal();
    if (historyModal) historyModal.hidden = false;
  }

  function closeHistoryModal() {
    if (historyModal) historyModal.hidden = true;
  }

  function renderHistoryModal() {
    const listEl = document.getElementById("history-list");
    const toolbarEl = document.getElementById("history-toolbar");
    if (!listEl) return;

    const history = Array.isArray(state?.history) ? state.history : [];
    if (toolbarEl) toolbarEl.hidden = history.length === 0;

    listEl.innerHTML = "";
    if (history.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = "まだ対戦履歴がありません。対戦記録モードでどちらかのHPが0になると記録できます。";
      listEl.appendChild(empty);
      return;
    }

    history.forEach((entry) => {
      const item = document.createElement("article");
      item.className = "history-item";

      const top = document.createElement("div");
      top.className = "history-item-top";

      const badges = document.createElement("div");
      badges.className = "history-badges";

      const resBadge = document.createElement("span");
      resBadge.className = `history-result-badge ${entry.result === "win" ? "is-win" : "is-lose"}`;
      resBadge.textContent = entry.result === "win" ? "勝ち" : "負け";
      badges.appendChild(resBadge);

      const orderBadge = document.createElement("span");
      orderBadge.className = `history-order-badge ${entry.firstPlayer === "p1" ? "is-first" : ""}`;
      orderBadge.textContent = entry.firstPlayer === "p1" ? "自分：先攻" : "自分：後攻";
      badges.appendChild(orderBadge);

      const actions = document.createElement("div");
      actions.className = "history-item-actions";

      const discordLine = formatHistoryDiscordLine(entry);
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-mini";
      copyBtn.textContent = "📋 コピー";
      copyBtn.addEventListener("click", () => {
        copyTextToClipboard(`${discordLine}\n`, "Discord絵文字をコピーしました");
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-mini btn-danger-mini";
      delBtn.textContent = "✕";
      delBtn.title = "この履歴を削除";
      delBtn.addEventListener("click", () => {
        state.history = state.history.filter((h) => h.id !== entry.id);
        saveState();
        renderHomeHistoryCount();
        renderHistoryModal();
      });

      actions.appendChild(copyBtn);
      actions.appendChild(delBtn);
      top.appendChild(badges);
      top.appendChild(actions);
      item.appendChild(top);

      const matchup = document.createElement("div");
      matchup.className = "history-matchup";

      const p1Side = document.createElement("span");
      p1Side.className = "history-side is-p1";
      p1Side.textContent = formatPokemonEvolutionLabel(entry.p1StartName, entry.p1EndName);

      const vsEl = document.createElement("span");
      vsEl.className = "history-vs";
      vsEl.textContent = "VS";

      const p2Side = document.createElement("span");
      p2Side.className = "history-side is-p2";
      p2Side.textContent = formatPokemonEvolutionLabel(entry.p2StartName, entry.p2EndName);

      matchup.appendChild(p1Side);
      matchup.appendChild(vsEl);
      matchup.appendChild(p2Side);
      item.appendChild(matchup);

      const codeEl = document.createElement("div");
      codeEl.className = "history-emoji-code";
      codeEl.textContent = discordLine;
      item.appendChild(codeEl);

      listEl.appendChild(item);
    });
  }

  function renderBattleCards() {
    const section = document.querySelector(".waza-stack-section");
    const both = isBothMode();
    const twoMode = is2on2Mode();
    const showTabs = both || twoMode;
    const activeKey = getActiveBattleCardsPlayerKey();
    const unitIndex = twoMode ? getActive2on2UnitIndex() : null;
    const player = getActiveBattleCardsOwner();
    const cards = Array.isArray(player?.cards) ? player.cards : [];

    section.classList.toggle("is-vs-mode", both);
    section.classList.toggle("is-2on2-mode", twoMode);
    section.dataset.player = activeKey;

    // Dual-player / 2on2 battle cards switcher
    const tabsEl = document.getElementById("battle-cards-tabs");
    if (tabsEl) {
      tabsEl.hidden = !showTabs;
      if (showTabs) {
        const label1 = document.getElementById("bct-label-p1");
        const label2 = document.getElementById("bct-label-p2");
        if (twoMode) {
          const u0 = state.battle2on2.p1[0];
          const u1 = state.battle2on2.p1[1];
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

        const listP1 = twoMode ? state.battle2on2.p1[0]?.cards || [] : state.battle.p1.cards || [];
        const listP2 = twoMode ? state.battle2on2.p1[1]?.cards || [] : state.battle.p2.cards || [];
        const b1 = document.getElementById("bct-count-p1");
        const b2 = document.getElementById("bct-count-p2");
        if (b1) b1.textContent = `${listP1.filter((c) => !c.used && !c.sealed).length}/${listP1.length}`;
        if (b2) b2.textContent = `${listP2.filter((c) => !c.used && !c.sealed).length}/${listP2.length}`;
      }
    }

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

    // Inline edit moves / opponent setup actions (VS mode)
    const inlineActions = document.getElementById("waza-inline-actions");
    const editMovesBtn = document.getElementById("btn-add-battle-card");
    const editOppBtn = document.getElementById("btn-edit-opponent-setup");
    if (inlineActions && editMovesBtn && editOppBtn) {
      const showEditMoves = both;
      const showOppEdit = both && activeKey === "p2";
      editMovesBtn.hidden = !showEditMoves;
      editOppBtn.hidden = !showOppEdit;
      editOppBtn.textContent = player?.pokemonId ? "相手ポケモン変更" : "相手ポケモン設定";
      inlineActions.hidden = !showEditMoves && !showOppEdit;
    }

    gridEl.innerHTML = "";
    if (total === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "cards-empty";
      emptyEl.textContent =
        both && activeKey === "p2"
          ? "相手の技カードは未登録です。下の「わざカードを変更」からいつでも選択できます。"
          : "技カードが選択されていません。「ポケモン・技選択」タブから技を選んでください。";
      gridEl.appendChild(emptyEl);
      return;
    }

    cards.forEach((card, cardIndex) => {
      const rowEl = document.createElement("div");
      rowEl.className = "waza-row";

      // Left: Mid-battle swap button
      const changeBtn = document.createElement("button");
      changeBtn.type = "button";
      changeBtn.className = "btn-waza-change";
      changeBtn.textContent = "変更";
      changeBtn.title = `「${card.name}」を別の技カードに変更`;
      changeBtn.setAttribute("aria-label", `${card.name}を変更`);
      changeBtn.addEventListener("click", () => openSwapMoveModal(activeKey, cardIndex, unitIndex));
      rowEl.appendChild(changeBtn);

      // Center: 2:1 Move Card (1-tap anywhere to use / restore / unseal)
      const cardEl = document.createElement("article");
      cardEl.className = "waza-card";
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
        const img = document.createElement("img");
        img.className = "waza-card-img";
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
        const overlay = document.createElement("div");
        overlay.className = "card-used-overlay";
        const stamp = document.createElement("span");
        stamp.className = card.used ? "used-stamp" : "sealed-stamp";
        stamp.textContent = card.used ? "使用済み" : "🔒 伏せ中";
        overlay.appendChild(stamp);
        cardEl.appendChild(overlay);
      }
      rowEl.appendChild(cardEl);

      // Right: Stacked [拡大] and [伏せ] buttons
      const sideActions = document.createElement("div");
      sideActions.className = "waza-side-actions";

      const zoomBtn = document.createElement("button");
      zoomBtn.type = "button";
      zoomBtn.className = "btn-waza-side zoom";
      zoomBtn.textContent = "拡大";
      zoomBtn.disabled = !card.image;
      zoomBtn.addEventListener("click", () => {
        if (card.image) {
          const catalogMove = findMoveById(card.catalogMoveId);
          openZoomModal(card.name, card.image, card.note, catalogMove);
        }
      });

      const sealBtn = document.createElement("button");
      sealBtn.type = "button";
      sealBtn.className = "btn-waza-side seal";
      if (card.sealed) sealBtn.classList.add("is-active");
      sealBtn.textContent = card.sealed ? "解除" : "伏せ";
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

      gridEl.appendChild(rowEl);
    });
  }

  // =========================================================================
  // Evolution Modal (Fixed +Diff HP Bonus, Supports P1 & P2)
  // =========================================================================
  const evolveModal = document.getElementById("evolve-modal");
  const evolveResetUsedCheckbox = document.getElementById("evolve-reset-used");
  const evolveMovesGrid = document.getElementById("evolve-moves-grid");

  function getEvolveTargetPlayer() {
    if (evolveUnitIndex !== null) {
      return state.battle2on2.p1[evolveUnitIndex];
    }
    return state.battle[evolvePlayerKey];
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

    document.getElementById("evolve-modal-title").textContent =
      evolveUnitIndex !== null
        ? `${evolveUnitIndex + 1}体目のポケモンを進化させる`
        : evolvePlayerKey === "p2"
          ? "相手のポケモンを進化させる"
          : "ポケモンを進化させる";
    document.getElementById("evolve-from-name").textContent = player.name;
    document.getElementById("evolve-from-hp").textContent = `現在HP ${player.hp} / 初期HP ${player.initialHp}`;
    document.getElementById("evolve-to-name").textContent = nextEvo.name;
    document.getElementById("evolve-to-hp").textContent = `進化後の初期HP ${nextEvo.hp}`;

    const diff = nextEvo.hp - player.initialHp;
    const nextHpPreview = Math.max(0, player.hp + diff);
    document.getElementById("evolve-hp-before").textContent = `HP ${player.hp}`;
    document.getElementById("evolve-hp-after").textContent = `HP ${nextHpPreview}`;
    document.getElementById("evolve-hp-diff-pill").textContent = `${diff >= 0 ? `+${diff}` : diff} UP!`;

    evolveResetUsedCheckbox.checked = true;
    renderAvatarInto(document.getElementById("evolve-from-avatar"), player.pokemonImage, player.name);
    renderAvatarInto(document.getElementById("evolve-to-avatar"), nextEvo.image, nextEvo.name);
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
    const list = nextEvo
      ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, nextEvo))
      : state.catalog.moves;

    const count = evolveSelectedMoveIds.length;
    const isOptionalMoves = evolvePlayerKey === "p2";
    document.getElementById("evolve-moves-count").textContent = isOptionalMoves
      ? `選択中: ${count} / ${MAX_MOVES}枚（任意）`
      : `選択中: ${count} / ${MAX_MOVES}枚`;
    document.getElementById("evolve-modal-confirm").disabled = !isOptionalMoves && count !== MAX_MOVES;

    evolveMovesGrid.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${nextEvo ? nextEvo.name : "進化先"} 用の技カードがありません。`;
      evolveMovesGrid.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const selectedIdx = evolveSelectedMoveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      evolveMovesGrid.appendChild(
        createSelectableMoveCard(move, {
          isSelected,
          badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
          onClick: () => {
            const pos = evolveSelectedMoveIds.indexOf(move.id);
            if (pos === -1) {
              if (evolveSelectedMoveIds.length >= MAX_MOVES) {
                showToast(`進化後の技カードは${MAX_MOVES}枚まで選択できます（選択中の技を外してから選んでください）`);
                return;
              }
              evolveSelectedMoveIds.push(move.id);
            } else {
              evolveSelectedMoveIds.splice(pos, 1);
            }
            renderEvolveMovesGrid();
          }
        })
      );
    });
  }

  function confirmEvolution() {
    if (!evolveTargetPokemonId) return;
    if (evolveUnitIndex === null && evolvePlayerKey !== "p2" && evolveSelectedMoveIds.length !== MAX_MOVES) {
      showToast(`進化するには技カードを${MAX_MOVES}枚選択してください`);
      return;
    }
    if (evolveUnitIndex !== null && evolveSelectedMoveIds.length !== MAX_MOVES) {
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
      setTimeout(() => playHpEffect(key, prevHp, nextHp, { isEvolution: true }), 90);
    }
  }

  // =========================================================================
  // Swap / Add Single Move Modal (Mid-Battle Correction & Optional Add)
  // =========================================================================
  const swapMoveModal = document.getElementById("swap-move-modal");
  const swapMovesGrid = document.getElementById("swap-moves-grid");

  function getSwapTargetPlayer() {
    if (swapUnitIndex !== null) {
      return state.battle2on2.p1[swapUnitIndex];
    }
    return state.battle[swapPlayerKey];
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

    const titleEl = document.getElementById("swap-move-modal-title");
    if (titleEl) {
      titleEl.textContent =
        swapUnitIndex !== null
          ? `${swapUnitIndex + 1}体目のわざカードを変更`
          : swapPlayerKey === "p2"
            ? "相手のわざカードを変更"
            : "わざカードを変更";
    }

    const currentBar = document.getElementById("swap-move-current");
    const multiBar = document.getElementById("swap-multi-bar");
    const multiFooter = document.getElementById("swap-multi-footer");
    if (isMultiMode) {
      currentBar.textContent = "使用するわざカードをタップして選択（最大4枚）";
      if (multiBar) multiBar.hidden = false;
      if (multiFooter) multiFooter.hidden = false;
    } else {
      currentBar.textContent = `変更元：「${cards[cardIndex].name}」 → 入れ替える技をタップ`;
      if (multiBar) multiBar.hidden = true;
      if (multiFooter) multiFooter.hidden = true;
    }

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
    const list = currentPoke
      ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, currentPoke))
      : state.catalog.moves;

    if (isMultiMode) {
      const countEl = document.getElementById("swap-multi-count");
      if (countEl) countEl.textContent = `選択中: ${swapSelectedMoveIds.length} / ${MAX_MOVES}枚`;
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
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${currentPoke ? currentPoke.name : "現在のポケモン"} 用の技カードがありません。`;
      swapMovesGrid.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      if (isMultiMode) {
        const selectedIdx = swapSelectedMoveIds.indexOf(move.id);
        const isSelected = selectedIdx !== -1;
        swapMovesGrid.appendChild(
          createSelectableMoveCard(move, {
            isSelected,
            badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
            onClick: () => {
              const pos = swapSelectedMoveIds.indexOf(move.id);
              if (pos === -1) {
                if (swapSelectedMoveIds.length >= MAX_MOVES) {
                  showToast(`技カードは${MAX_MOVES}種類まで選択できます（選択中の技を外してから選んでください）`);
                  return;
                }
                swapSelectedMoveIds.push(move.id);
              } else {
                swapSelectedMoveIds.splice(pos, 1);
              }
              renderSwapMovesGrid();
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
  const zoomModal = document.getElementById("zoom-modal");
  const zoomImage = document.getElementById("zoom-image");
  const zoomNote = document.getElementById("zoom-note");

  function getZoomDetailsEl() {
    let el = document.getElementById("zoom-details");
    if (!el && zoomModal) {
      const body = zoomModal.querySelector(".zoom-body");
      if (body) {
        el = document.createElement("div");
        el.id = "zoom-details";
        el.className = "zoom-details";
        el.hidden = true;
        if (zoomNote && zoomNote.parentNode === body) {
          body.insertBefore(el, zoomNote);
        } else {
          body.appendChild(el);
        }
      }
    }
    return el;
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
    if (!move) {
      zoomDetails.hidden = true;
      return false;
    }

    const hasMeta = Boolean(move.type || (move.cost && move.cost.length) || move.damage);
    const hasEffect = Boolean(move.effect);
    const hasPoseEffects = Array.isArray(move.poseEffects) && move.poseEffects.length > 0;
    if (!hasMeta && !hasEffect && !hasPoseEffects) {
      zoomDetails.hidden = true;
      return false;
    }

    if (hasMeta) {
      const chips = document.createElement("div");
      chips.className = "zoom-meta-chips";

      if (move.type) {
        const chip = document.createElement("span");
        chip.className = "zoom-chip";
        chip.textContent = `タイプ: ${move.type}`;
        chips.appendChild(chip);
      }
      const costText = formatEnergyCost(move.cost);
      if (costText) {
        const chip = document.createElement("span");
        chip.className = "zoom-chip";
        chip.textContent = `コスト: ${costText}`;
        chips.appendChild(chip);
      }
      if (move.damage) {
        const chip = document.createElement("span");
        chip.className = "zoom-chip damage";
        chip.textContent = `ダメージ: ${move.damage}`;
        chips.appendChild(chip);
      }
      zoomDetails.appendChild(chips);
    }

    if (hasEffect) {
      const block = document.createElement("div");
      block.className = "zoom-effect-block";
      const label = document.createElement("span");
      label.className = "zoom-effect-label";
      label.textContent = "ワザ効果";
      const p = document.createElement("p");
      p.className = "zoom-effect-text";
      p.textContent = move.effect;
      block.appendChild(label);
      block.appendChild(p);
      zoomDetails.appendChild(block);
    }

    if (hasPoseEffects) {
      const block = document.createElement("div");
      block.className = "zoom-effect-block";
      const label = document.createElement("span");
      label.className = "zoom-effect-label";
      label.textContent = "キャラコロ向き・効果";
      block.appendChild(label);

      move.poseEffects.forEach((pe) => {
        const item = document.createElement("div");
        item.className = "zoom-pose-item";

        if (pe.poses && pe.poses.length > 0) {
          const tags = document.createElement("div");
          tags.className = "zoom-pose-tags";
          pe.poses.forEach((pose) => {
            const tag = document.createElement("span");
            tag.className = "zoom-pose-tag";
            tag.textContent = pose;
            tags.appendChild(tag);
          });
          item.appendChild(tags);
        }

        const p = document.createElement("p");
        p.className = "zoom-effect-text";
        p.textContent = pe.text;
        item.appendChild(p);
        block.appendChild(item);
      });

      zoomDetails.appendChild(block);
    }

    zoomDetails.hidden = false;
    return true;
  }

  function openZoomModal(name, imageUrl, note, moveObj = null) {
    if (!zoomModal) return;
    const titleEl = document.getElementById("zoom-title");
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
    const zoomDetails = document.getElementById("zoom-details");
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
  function bindAllEvents() {
    // Top mode selection, history, & return home
    document.querySelectorAll("#mode-list .mode-card[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        selectMode(btn.dataset.mode);
      });
    });
    document.getElementById("btn-open-history")?.addEventListener("click", openHistoryModal);
    document.getElementById("history-modal-close")?.addEventListener("click", closeHistoryModal);
    historyModal?.addEventListener("click", (e) => {
      if (e.target === historyModal) closeHistoryModal();
    });
    document.getElementById("btn-copy-all-history")?.addEventListener("click", () => {
      if (!state.history.length) return;
      // Copy in chronological order (oldest -> newest) matching battle_result multi-battle output
      const lines = [...state.history].reverse().map(formatHistoryDiscordLine);
      copyTextToClipboard(`${lines.join("\n")}\n`, `${lines.length}件のDiscord絵文字をコピーしました`);
    });
    document.getElementById("btn-clear-history")?.addEventListener("click", () => {
      if (!state.history.length) return;
      if (!window.confirm("保存されている対戦履歴をすべて削除しますか？")) return;
      state.history = [];
      saveState();
      renderHomeHistoryCount();
      renderHistoryModal();
    });
    document.getElementById("btn-back-home")?.addEventListener("click", () => switchView("home"));

    // Header tabs & global reset
    document.querySelectorAll(".view-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });

    document.getElementById("btn-reset-match").addEventListener("click", () => {
      if (!window.confirm("進化前の元のポケモン・技カードと初期HPにリセットしますか？")) {
        return;
      }
      if (is2on2Mode()) {
        state.battle2on2.p1 = [
          buildBattlePlayerFromSetup(state.catalog, state.setup2on2[0], "p1-0"),
          buildBattlePlayerFromSetup(state.catalog, state.setup2on2[1], "p1-1")
        ];
        state.battle2on2.p2 = [
          buildDefaultOpponentState(DEFAULT_HP),
          buildDefaultOpponentState(DEFAULT_HP)
        ];
      } else {
        state.battle.p1 = buildBattlePlayerFromSetup(state.catalog, state.setup, "p1");
        state.battle.p2 = isBothMode()
          ? buildBattlePlayerFromSetup(state.catalog, state.setupP2, "p2")
          : buildDefaultOpponentState(DEFAULT_HP);
      }
      state.battle.standby = false;
      state.battle.historyRecorded = false;
      saveState();
      if (activeView === "battle") renderBattleView();
    });

    // Dual-player setup switcher (VS mode)
    document.querySelectorAll("#setup-player-tabs .player-switch-tab").forEach((tab) => {
      tab.addEventListener("click", () => selectSetupPlayer(tab.dataset.setupPlayer));
    });
    document.getElementById("btn-setup-quick-battle")?.addEventListener("click", startBattleFromSetup);
    document.getElementById("btn-clear-opponent-poke")?.addEventListener("click", () => {
      state.setupP2.pokemonId = null;
      state.setupP2.moveIds = [];
      saveState();
      renderSetupView();
    });

    // Setup wizard events
    document.getElementById("btn-start-battle").addEventListener("click", handleSetupReadyClick);
    document.getElementById("poke-roulette-close")?.addEventListener("click", closePokeRoulette);
    document.getElementById("btn-poke-roulette-confirm")?.addEventListener("click", confirmRandomPokemon);
    document.getElementById("btn-poke-roulette-retry")?.addEventListener("click", rollRandomPokemon);
    document.getElementById("poke-roulette-overlay")?.addEventListener("click", (e) => {
      if (e.target.id === "poke-roulette-overlay" && pokeRoulettePhase === "decided") {
        closePokeRoulette();
      }
    });
    document.getElementById("btn-goto-moves").addEventListener("click", () => goToSetupStep("moves"));
    document.getElementById("btn-back-to-pokemon").addEventListener("click", () => goToSetupStep("pokemon"));
    document.getElementById("pokemon-search-input").addEventListener("input", (e) => {
      pokemonSearchQuery = e.target.value || "";
      renderSetupPokemonGrid();
    });
    document.getElementById("btn-clear-selected-moves").addEventListener("click", () => {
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

    // Battle HP buttons (Player & Opponent)
    for (const key of ["p1", "p2"]) {
      getBattlePanel(key)
        .querySelectorAll("[data-hp-delta]")
        .forEach((btn) => {
          btn.addEventListener("click", () => changeHp(key, Number(btn.dataset.hpDelta)));
        });
    }

    // Player battle header & turn buttons
    const p1Panel = getBattlePanel("p1");
    const avatarBtn = p1Panel.querySelector('[data-role="poke-avatar"]');
    avatarBtn.addEventListener("click", () => {
      if (avatarBtn.dataset.zoomUrl) {
        openZoomModal(state.battle.p1.name, avatarBtn.dataset.zoomUrl, `初期HP: ${state.battle.p1.initialHp}`);
      }
    });
    p1Panel.querySelector('[data-action="open-evolve"]').addEventListener("click", () => openEvolveModal("p1"));

    document.getElementById("btn-swap-turn").addEventListener("click", swapTurnOrder);
    document.getElementById("btn-roll-turn").addEventListener("click", rollTurnOrder);
    document.getElementById("turn-roulette-overlay").addEventListener("click", () => {
      if (turnRoulettePhase === "decided") closeTurnRoulette();
    });

    // Opponent avatar, evolve button, & orientation toggle
    const p2Panel = getBattlePanel("p2");
    const p2AvatarBtn = p2Panel.querySelector('[data-role="poke-avatar"]');
    p2AvatarBtn?.addEventListener("click", () => {
      if (!isBothMode()) return;
      if (state.battle.p2.pokemonId && p2AvatarBtn.dataset.zoomUrl) {
        openZoomModal(state.battle.p2.name, p2AvatarBtn.dataset.zoomUrl, `初期HP: ${state.battle.p2.initialHp}`);
      } else {
        openOpponentSetupMidBattle();
      }
    });
    p2Panel
      .querySelector('[data-action="opponent-evolve"]')
      .addEventListener("click", () => {
        if (isBothMode() && state.battle.p2.pokemonId) {
          openEvolveModal("p2");
          return;
        }
        const current = state.battle.p2.initialHp;
        if (current < 150) evolveOpponentHp(150);
        else if (current < 180) evolveOpponentHp(180);
      });
    p2Panel
      .querySelector('[data-action="toggle-opponent-flip"]')
      ?.addEventListener("click", toggleOpponentFlip);

    // Dual-player / 2on2 battle cards switcher & inline add/setup actions
    document.querySelectorAll("#battle-cards-tabs .battle-cards-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        battleCardsPlayer = tab.dataset.battleCardsPlayer === "p2" ? "p2" : "p1";
        if (is2on2Mode()) render2on2Scoreboard();
        renderBattleCards();
      });
    });
    document.getElementById("btn-add-battle-card")?.addEventListener("click", () => {
      openSwapMoveModal(getActiveBattleCardsPlayerKey(), -1);
    });
    document.getElementById("btn-edit-opponent-setup")?.addEventListener("click", openOpponentSetupMidBattle);

    // 2on2 scoreboard events
    document.getElementById("btn-swap-turn-2on2")?.addEventListener("click", swapTurnOrder);
    document.getElementById("btn-roll-turn-2on2")?.addEventListener("click", rollTurnOrder);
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
          if (unit?.pokemonImage) {
            openZoomModal(unit.name, unit.pokemonImage, `初期HP: ${unit.initialHp}`);
          }
        });
        cardEl.querySelector('[data-action="unit-evolve"]')?.addEventListener("click", (e) => {
          e.stopPropagation();
          openEvolveModal("p1", idx);
        });
      } else if (side === "p2") {
        cardEl.querySelector('[data-action="unit-opp-evolve"]')?.addEventListener("click", (e) => {
          e.stopPropagation();
          const current = state.battle2on2.p2[idx].initialHp;
          if (current < 150) evolve2on2OpponentHp(idx, 150);
          else if (current < 180) evolve2on2OpponentHp(idx, 180);
        });
      }

      cardEl.querySelectorAll("[data-unit-hp-delta]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          change2on2Hp(side, idx, Number(btn.dataset.unitHpDelta));
        });
      });
    });

    // Battle standby cover actions
    document.getElementById("btn-reveal-battle").addEventListener("click", () => setBattleStandby(false));
    document.getElementById("btn-standby-back-setup").addEventListener("click", () => {
      goToSetupStep("moves");
      switchView("setup");
    });

    // Move cards footer actions
    const wazaSection = document.querySelector(".waza-stack-section");
    wazaSection.querySelector('[data-action="hide-battle"]').addEventListener("click", () => setBattleStandby(true));
    wazaSection.querySelector('[data-action="unseal-all-cards"]').addEventListener("click", unsealAllBattleCards);
    wazaSection.querySelector('[data-action="restore-all-cards"]').addEventListener("click", restoreAllBattleCards);

    // Evolution modal events
    document.getElementById("evolve-modal-close").addEventListener("click", closeEvolveModal);
    document.getElementById("evolve-modal-cancel").addEventListener("click", closeEvolveModal);
    document.getElementById("evolve-modal-confirm").addEventListener("click", confirmEvolution);
    document.getElementById("btn-evolve-clear-moves").addEventListener("click", () => {
      evolveSelectedMoveIds = [];
      renderEvolveMovesGrid();
    });
    evolveModal.addEventListener("click", (e) => {
      if (e.target === evolveModal) closeEvolveModal();
    });

    // Swap / Multi-select move modal events
    document.getElementById("swap-move-modal-close").addEventListener("click", closeSwapMoveModal);
    document.getElementById("swap-multi-cancel")?.addEventListener("click", closeSwapMoveModal);
    document.getElementById("swap-multi-confirm")?.addEventListener("click", confirmSwapMultiMoves);
    document.getElementById("btn-swap-multi-clear")?.addEventListener("click", () => {
      swapSelectedMoveIds = [];
      renderSwapMovesGrid();
    });
    swapMoveModal.addEventListener("click", (e) => {
      if (e.target === swapMoveModal) closeSwapMoveModal();
    });

    // Zoom modal & Escape key
    document.getElementById("zoom-close").addEventListener("click", closeZoomModal);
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
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((reg) => reg.unregister());
    }).catch(() => {});
    if ("caches" in window) {
      caches.keys().then((keys) => {
        keys.filter((k) => k.startsWith("plahojo-")).forEach((k) => caches.delete(k));
      }).catch(() => {});
    }
  }

  init();
  // registerServiceWorker();
  unregisterServiceWorkers();
})();
