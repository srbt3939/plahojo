(() => {
  "use strict";

  const STORAGE_KEY = "plakoro_helper_state_v8";
  const POKEMON_JSON_PATH = "data/pokemon.json";
  const MOVES_JSON_PATH = "data/moves.json";
  const MAX_MOVES = 4;
  const DEFAULT_HP = 120;

  // Application state
  let state = null;

  // UI transient state
  let activeView = "setup"; // "setup" | "battle"
  let setupStep = "pokemon"; // "pokemon" | "moves"
  let activePokemonCategory = "all";
  let pokemonSearchQuery = "";
  let setupMoveFilterMode = "matched"; // "matched" | "all"
  let evolveMoveFilterMode = "matched"; // "matched" | "all"
  let swapMoveFilterMode = "matched"; // "matched" | "all"

  // Modal transient state
  let evolveTargetPokemonId = null;
  let evolveSelectedMoveIds = [];
  let swapCardIndex = -1;

  // Active HP count-up animation frames
  const hpAnimFrames = { p1: null, p2: null };

  // Turn-order roulette animation state
  let turnRouletteTimer = null;
  let turnRoulettePhase = "idle"; // "idle" | "rolling" | "decided"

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
    const [pokeRes, moveRes] = await Promise.all([
      fetch(POKEMON_JSON_PATH, { cache: "no-cache" }),
      fetch(MOVES_JSON_PATH, { cache: "no-cache" })
    ]);
    if (!pokeRes.ok) throw new Error(`pokemon.json load failed (${pokeRes.status})`);
    if (!moveRes.ok) throw new Error(`moves.json load failed (${moveRes.status})`);

    const [pokeData, moveData] = await Promise.all([pokeRes.json(), moveRes.json()]);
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

  function buildMyBattleStateFromSetup(catalog, setup) {
    const poke = catalog.pokemon.find((p) => p.id === setup.pokemonId) || null;
    const initialHp = poke ? normalizePositiveInt(poke.hp, DEFAULT_HP) : DEFAULT_HP;
    const cards = setup.moveIds
      .map((moveId) => catalog.moves.find((m) => m.id === moveId))
      .filter(Boolean)
      .map((m, idx) => makeBattleCard(m, `p1-init-${idx}`));

    return {
      name: poke ? poke.name : "自分",
      pokemonId: poke ? poke.id : null,
      pokemonImage: poke ? poke.image : "",
      initialHp,
      hp: initialHp,
      cards
    };
  }

  function buildDefaultOpponentState(initialHp = DEFAULT_HP) {
    const hp = normalizePositiveInt(initialHp, DEFAULT_HP);
    return { name: "相手", initialHp: hp, hp };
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

    return {
      catalog,
      setup,
      battle: {
        firstPlayer: "p1",
        standby: false,
        p1: buildMyBattleStateFromSetup(catalog, setup),
        p2: buildDefaultOpponentState(DEFAULT_HP)
      }
    };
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

      const b1 = parsed?.battle?.p1;
      const p1 =
        b1 && Array.isArray(b1.cards)
          ? (() => {
              const initialHp = normalizePositiveInt(b1.initialHp, DEFAULT_HP);
              const hp = Number.isFinite(Number(b1.hp)) ? Math.max(0, Math.floor(Number(b1.hp))) : initialHp;
              const matchedPoke = b1.pokemonId
                ? catalog.pokemon.find((pk) => pk.id === b1.pokemonId)
                : null;
              return {
                name: typeof b1.name === "string" ? b1.name : "自分",
                pokemonId: b1.pokemonId || null,
                pokemonImage: matchedPoke ? matchedPoke.image : String(b1.pokemonImage || ""),
                initialHp,
                hp,
                cards: b1.cards.map((c, idx) => {
                  const matchedMove = c.catalogMoveId
                    ? catalog.moves.find((m) => m.id === c.catalogMoveId)
                    : null;
                  return {
                    id: String(c.id || `p1-card-${idx}`),
                    catalogMoveId: c.catalogMoveId || null,
                    name: matchedMove ? matchedMove.name : String(c.name || `わざ ${idx + 1}`),
                    image: matchedMove ? matchedMove.image : String(c.image || ""),
                    note: matchedMove ? matchedMove.note : String(c.note || ""),
                    used: Boolean(c.used),
                    sealed: Boolean(c.sealed)
                  };
                })
              };
            })()
          : buildMyBattleStateFromSetup(catalog, setup);

      const b2 = parsed?.battle?.p2;
      const p2 = b2
        ? (() => {
            const initialHp = normalizePositiveInt(b2.initialHp, DEFAULT_HP);
            const hp = Number.isFinite(Number(b2.hp)) ? Math.max(0, Math.floor(Number(b2.hp))) : initialHp;
            return { name: "相手", initialHp, hp };
          })()
        : buildDefaultOpponentState(DEFAULT_HP);

      const firstPlayer = parsed?.battle?.firstPlayer === "p2" ? "p2" : "p1";
      const standby = Boolean(parsed?.battle?.standby);
      return { catalog, setup, battle: { firstPlayer, standby, p1, p2 } };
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
          battle: state.battle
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
  // View Switching & Turn Order
  // =========================================================================
  function switchView(viewName) {
    activeView = viewName === "battle" ? "battle" : "setup";
    const isSetup = activeView === "setup";

    document.getElementById("view-setup").hidden = !isSetup;
    document.getElementById("view-battle").hidden = isSetup;

    const tabSetup = document.getElementById("tab-setup");
    const tabBattle = document.getElementById("tab-battle");
    tabSetup.classList.toggle("is-active", isSetup);
    tabSetup.setAttribute("aria-selected", String(isSetup));
    tabBattle.classList.toggle("is-active", !isSetup);
    tabBattle.setAttribute("aria-selected", String(!isSetup));

    if (isSetup) renderSetupView();
    else renderBattleView();
  }

  function startBattleFromSetup() {
    state.battle.p1 = buildMyBattleStateFromSetup(state.catalog, state.setup);
    state.battle.p2 = buildDefaultOpponentState(DEFAULT_HP);
    state.battle.standby = false;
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
      const sideEl = getBattlePanel(key);
      if (!sideEl) continue;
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
    }
  }

  // =========================================================================
  // Setup Screen (2-Step Wizard: Pokemon -> Move Cards)
  // =========================================================================
  function renderSetupView() {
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
    renderSetupSummary();
    if (setupStep === "moves") renderSetupMovesGrid();
    else renderSetupPokemonGrid();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderSetupSummary() {
    const poke = findPokemonById(state.setup.pokemonId);
    const pokeName = poke ? poke.name : "ポケモン未選択";
    const moveCount = state.setup.moveIds.length;

    document.getElementById("setup-poke-name").textContent = pokeName;
    document.getElementById("setup-hp").textContent = `HP ${poke ? poke.hp : DEFAULT_HP}`;
    document.getElementById("setup-moves-count").textContent = `技 ${moveCount} / ${MAX_MOVES}枚`;
    document.getElementById("setup-moves-poke-name").textContent = pokeName;
    document.getElementById("setup-moves-selected-pill").textContent = `選択中: ${moveCount} / ${MAX_MOVES}枚`;

    renderAvatarInto(document.getElementById("setup-avatar"), poke?.image || "", poke?.name || "自分");
    renderAvatarInto(document.getElementById("setup-moves-avatar"), poke?.image || "", poke?.name || "自分");
  }

  function renderSetupPokemonGrid() {
    const gridEl = document.getElementById("setup-pokemon-grid");
    const query = pokemonSearchQuery.trim().toLowerCase();
    const list = state.catalog.pokemon.filter((poke) => {
      if (poke.selectableAtStart === false) return false;
      const catMatch =
        activePokemonCategory === "all" || poke.categories.includes(activePokemonCategory);
      const queryMatch =
        !query ||
        poke.name.toLowerCase().includes(query) ||
        poke.note.toLowerCase().includes(query);
      return catMatch && queryMatch;
    });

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
      if (poke.id === state.setup.pokemonId) cardEl.classList.add("is-selected");
      cardEl.title = `${poke.name}（HP ${poke.hp}）`;
      cardEl.setAttribute("aria-label", poke.name);

      cardEl.addEventListener("click", () => {
        state.setup.pokemonId = poke.id;
        state.setup.moveIds = state.setup.moveIds.filter((moveId) => {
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
  }

  function renderSetupMovesGrid() {
    const gridEl = document.getElementById("setup-moves-grid");
    const matchedBtn = document.getElementById("btn-move-filter-matched");
    const selectedPoke = findPokemonById(state.setup.pokemonId);

    if (matchedBtn) {
      matchedBtn.textContent = selectedPoke ? `${selectedPoke.name} 用` : "選択ポケモン用";
    }

    const list =
      setupMoveFilterMode === "matched" && selectedPoke
        ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, selectedPoke))
        : state.catalog.moves;

    gridEl.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${selectedPoke ? selectedPoke.name : "選択ポケモン"} 用の技カードがありません（「すべて表示」で確認できます）。`;
      gridEl.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const selectedIdx = state.setup.moveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      gridEl.appendChild(
        createSelectableMoveCard(move, {
          isSelected,
          badgeText: isSelected ? `✓ #${selectedIdx + 1}` : "",
          showNote: true,
          onClick: () => {
            const arr = state.setup.moveIds;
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
    return document.querySelector(`.score-side[data-player="${playerKey}"]`);
  }

  function playHpEffect(playerKey, fromHp, toHp, { isEvolution = false } = {}) {
    const panel = getBattlePanel(playerKey);
    if (!panel) return;

    const hpEl = panel.querySelector('[data-role="hp-current"]');
    const floatEl = panel.querySelector('[data-role="hp-delta-float"]');
    const diff = toHp - fromHp;

    if (hpAnimFrames[playerKey]) {
      cancelAnimationFrame(hpAnimFrames[playerKey]);
      hpAnimFrames[playerKey] = null;
    }

    if (isEvolution) {
      restartAnimation(panel, "is-evolving");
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
          hpAnimFrames[playerKey] = requestAnimationFrame(step);
        } else {
          hpEl.textContent = String(toHp);
          hpAnimFrames[playerKey] = null;
        }
      };
      hpAnimFrames[playerKey] = requestAnimationFrame(step);
    }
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
  // Battle Screen: Move Card 1-Tap Use / Restore / Seal
  // =========================================================================
  function updateMyBattleCard(cardId, mutator) {
    const card = state.battle.p1.cards.find((c) => c.id === cardId);
    if (!card) return;
    if (mutator(card) === false) return;
    saveState();
    renderMyBattleCards();
  }

  function unsealAllBattleCards() {
    if (!state.battle.p1.cards.some((c) => c.sealed)) return;
    state.battle.p1.cards.forEach((c) => {
      c.sealed = false;
    });
    saveState();
    renderMyBattleCards();
  }

  function restoreAllBattleCards() {
    if (!state.battle.p1.cards.some((c) => c.used)) return;
    state.battle.p1.cards.forEach((c) => {
      c.used = false;
    });
    saveState();
    renderMyBattleCards();
  }

  // =========================================================================
  // Battle Screen Rendering
  // =========================================================================
  function renderBattleView() {
    const isStandby = Boolean(state.battle.standby);
    const standbyEl = document.getElementById("battle-standby");
    const activeEl = document.getElementById("battle-active");
    if (standbyEl) standbyEl.hidden = !isStandby;
    if (activeEl) activeEl.hidden = isStandby;

    const metaPill = document.getElementById("standby-meta-pill");
    if (metaPill) {
      metaPill.textContent = `技カード ${state.battle.p1.cards.length}枚セット済み`;
    }
    if (isStandby) return;

    renderTurnBadges();
    renderMyBattleHeader();
    renderBattleHp("p1");
    renderBattleHp("p2");
    renderMyBattleCards();
  }

  function renderMyBattleHeader() {
    const panel = getBattlePanel("p1");
    const player = state.battle.p1;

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
        const canEvolve = player.initialHp < 180;
        oppEvoBtn.disabled = !canEvolve;
        oppEvoBtn.textContent = canEvolve ? "進化" : "進化済";
      }
    }
  }

  function renderMyBattleCards() {
    const section = document.querySelector(".waza-stack-section");
    const player = state.battle.p1;
    const counterEl = section.querySelector('[data-role="moves-counter"]');
    const gridEl = section.querySelector('[data-role="cards-grid"]');
    const unsealAllBtn = section.querySelector('[data-action="unseal-all-cards"]');

    const total = player.cards.length;
    const sealedCount = player.cards.filter((c) => c.sealed && !c.used).length;
    const remaining = player.cards.filter((c) => !c.used && !c.sealed).length;
    counterEl.textContent =
      sealedCount > 0
        ? `使用可能: ${remaining} / ${total}（🔒伏せ: ${sealedCount}）`
        : `残り技: ${remaining} / ${total}`;
    if (unsealAllBtn) unsealAllBtn.hidden = sealedCount === 0;

    gridEl.innerHTML = "";
    if (total === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "cards-empty";
      emptyEl.textContent = "技カードが選択されていません。「ポケモン・技選択」タブから技を選んでください。";
      gridEl.appendChild(emptyEl);
      return;
    }

    player.cards.forEach((card, cardIndex) => {
      const rowEl = document.createElement("div");
      rowEl.className = "waza-row";

      // Left: Mid-battle swap button
      const changeBtn = document.createElement("button");
      changeBtn.type = "button";
      changeBtn.className = "btn-waza-change";
      changeBtn.textContent = "変更";
      changeBtn.title = `「${card.name}」を別の技カードに変更`;
      changeBtn.setAttribute("aria-label", `${card.name}を変更`);
      changeBtn.addEventListener("click", () => openSwapMoveModal(cardIndex));
      rowEl.appendChild(changeBtn);

      // Center: 2:1 Move Card (1-tap anywhere to use / restore / unseal)
      const cardEl = document.createElement("article");
      cardEl.className = "waza-card";
      if (card.used) cardEl.classList.add("is-used");
      else if (card.sealed) cardEl.classList.add("is-sealed");
      cardEl.setAttribute("aria-disabled", String(card.used || card.sealed));

      cardEl.addEventListener("click", () => {
        updateMyBattleCard(card.id, (c) => {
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
        updateMyBattleCard(card.id, (c) => {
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
  // Evolution Modal (Fixed +Diff HP Bonus, 4-Move Requirement)
  // =========================================================================
  const evolveModal = document.getElementById("evolve-modal");
  const evolveResetUsedCheckbox = document.getElementById("evolve-reset-used");
  const evolveMovesGrid = document.getElementById("evolve-moves-grid");

  function openEvolveModal() {
    const player = state.battle.p1;
    const nextEvo = getNextEvolutionPokemon(player.pokemonId);
    if (!nextEvo) return;

    evolveTargetPokemonId = nextEvo.id;
    evolveMoveFilterMode = "matched";
    setActiveFilterPill("evolve-moves-filter-pills", "evolveMoveFilter", "matched");
    document.getElementById("btn-evolve-filter-matched").textContent = `${nextEvo.name} 用`;

    evolveSelectedMoveIds = player.cards
      .map((c) => c.catalogMoveId)
      .filter((id) => {
        const move = findMoveById(id);
        return move ? isMoveUsableByPokemon(move, nextEvo) : false;
      })
      .slice(0, MAX_MOVES);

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
    evolveTargetPokemonId = null;
    evolveSelectedMoveIds = [];
  }

  function renderEvolveMovesGrid() {
    const nextEvo = findPokemonById(evolveTargetPokemonId);
    const list =
      evolveMoveFilterMode === "matched" && nextEvo
        ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, nextEvo))
        : state.catalog.moves;

    const count = evolveSelectedMoveIds.length;
    document.getElementById("evolve-moves-count").textContent = `選択中: ${count} / ${MAX_MOVES}枚`;
    document.getElementById("evolve-modal-confirm").disabled = count !== MAX_MOVES;

    evolveMovesGrid.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${nextEvo ? nextEvo.name : "進化先"} 用の技カードがありません（「すべて表示」で確認できます）。`;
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
    if (evolveSelectedMoveIds.length !== MAX_MOVES) {
      showToast(`進化するには技カードを${MAX_MOVES}枚選択してください`);
      return;
    }

    const player = state.battle.p1;
    const nextEvo = findPokemonById(evolveTargetPokemonId);
    if (!nextEvo) return;

    const prevHp = player.hp;
    const nextHp = Math.max(0, prevHp + (nextEvo.hp - player.initialHp));
    const resetUsed = evolveResetUsedCheckbox.checked;
    const prevUsedMap = new Map(
      player.cards.filter((c) => c.catalogMoveId).map((c) => [c.catalogMoveId, Boolean(c.used)])
    );

    player.pokemonId = nextEvo.id;
    player.name = nextEvo.name;
    player.pokemonImage = nextEvo.image;
    player.initialHp = nextEvo.hp;
    player.hp = nextHp;
    player.cards = evolveSelectedMoveIds
      .map(findMoveById)
      .filter(Boolean)
      .map((m, idx) =>
        makeBattleCard(m, `p1-evo-${idx}`, { used: resetUsed ? false : prevUsedMap.get(m.id) })
      );

    saveState();
    closeEvolveModal();
    renderMyBattleHeader();
    renderBattleHp("p1");
    renderMyBattleCards();

    setTimeout(() => playHpEffect("p1", prevHp, nextHp, { isEvolution: true }), 90);
  }

  // =========================================================================
  // Swap Single Move Modal (Mid-Battle Correction)
  // =========================================================================
  const swapMoveModal = document.getElementById("swap-move-modal");
  const swapMovesGrid = document.getElementById("swap-moves-grid");

  function openSwapMoveModal(cardIndex) {
    const targetCard = state.battle.p1.cards[cardIndex];
    if (!targetCard) return;

    swapCardIndex = cardIndex;
    swapMoveFilterMode = "matched";
    const currentPoke = findPokemonById(state.battle.p1.pokemonId);

    document.getElementById("btn-swap-filter-matched").textContent = currentPoke
      ? `${currentPoke.name} 用`
      : "現在のポケモン用";
    setActiveFilterPill("swap-moves-filter-pills", "swapMoveFilter", "matched");
    document.getElementById("swap-move-current").textContent =
      `変更元：「${targetCard.name}」 → 入れ替える技をタップ`;

    renderSwapMovesGrid();
    swapMoveModal.hidden = false;
  }

  function closeSwapMoveModal() {
    swapMoveModal.hidden = true;
    swapCardIndex = -1;
  }

  function renderSwapMovesGrid() {
    const player = state.battle.p1;
    const targetCard = player.cards[swapCardIndex];
    if (!targetCard) return;

    const currentPoke = findPokemonById(player.pokemonId);
    const list =
      swapMoveFilterMode === "matched" && currentPoke
        ? state.catalog.moves.filter((m) => isMoveUsableByPokemon(m, currentPoke))
        : state.catalog.moves;

    const otherEquippedIds = new Set(
      player.cards
        .filter((_, idx) => idx !== swapCardIndex)
        .map((c) => c.catalogMoveId)
        .filter(Boolean)
    );

    swapMovesGrid.innerHTML = "";
    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${currentPoke ? currentPoke.name : "現在のポケモン"} 用の技カードがありません（「すべて表示」で確認できます）。`;
      swapMovesGrid.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const isCurrent = move.id === targetCard.catalogMoveId;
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
            state.battle.p1.cards[swapCardIndex] = makeBattleCard(move, "p1-swap");
            saveState();
            closeSwapMoveModal();
            renderMyBattleCards();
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
    // Header tabs & global reset
    document.querySelectorAll(".view-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });

    document.getElementById("btn-reset-match").addEventListener("click", () => {
      if (!window.confirm("進化前の元のポケモン・技カードと初期HP（120）にリセットしますか？")) {
        return;
      }
      state.battle.p1 = buildMyBattleStateFromSetup(state.catalog, state.setup);
      state.battle.p2 = buildDefaultOpponentState(DEFAULT_HP);
      state.battle.standby = false;
      saveState();
      if (activeView === "battle") renderBattleView();
    });

    // Setup wizard events
    document.getElementById("btn-start-battle").addEventListener("click", startBattleFromSetup);
    document.getElementById("btn-goto-moves").addEventListener("click", () => goToSetupStep("moves"));
    document.getElementById("btn-back-to-pokemon").addEventListener("click", () => goToSetupStep("pokemon"));
    document.getElementById("pokemon-search-input").addEventListener("input", (e) => {
      pokemonSearchQuery = e.target.value || "";
      renderSetupPokemonGrid();
    });
    document.getElementById("btn-clear-selected-moves").addEventListener("click", () => {
      state.setup.moveIds = [];
      saveState();
      renderSetupSummary();
      renderSetupMovesGrid();
    });

    bindFilterPills("pokemon-category-pills", "pokeCategory", (val) => {
      activePokemonCategory = val;
      renderSetupPokemonGrid();
    });
    bindFilterPills("moves-filter-pills", "moveFilter", (val) => {
      setupMoveFilterMode = val;
      renderSetupMovesGrid();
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
    p1Panel.querySelector('[data-action="open-evolve"]').addEventListener("click", openEvolveModal);

    document.getElementById("btn-swap-turn").addEventListener("click", swapTurnOrder);
    document.getElementById("btn-roll-turn").addEventListener("click", rollTurnOrder);
    document.getElementById("turn-roulette-overlay").addEventListener("click", () => {
      if (turnRoulettePhase === "decided") closeTurnRoulette();
    });

    // Opponent evolve button (120 -> 150 -> 180)
    getBattlePanel("p2")
      .querySelector('[data-action="opponent-evolve"]')
      .addEventListener("click", () => {
        const current = state.battle.p2.initialHp;
        if (current < 150) evolveOpponentHp(150);
        else if (current < 180) evolveOpponentHp(180);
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
    bindFilterPills("evolve-moves-filter-pills", "evolveMoveFilter", (val) => {
      evolveMoveFilterMode = val;
      renderEvolveMovesGrid();
    });
    evolveModal.addEventListener("click", (e) => {
      if (e.target === evolveModal) closeEvolveModal();
    });

    // Swap move modal events
    document.getElementById("swap-move-modal-close").addEventListener("click", closeSwapMoveModal);
    bindFilterPills("swap-moves-filter-pills", "swapMoveFilter", (val) => {
      swapMoveFilterMode = val;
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
      if (turnRoulettePhase === "decided") closeTurnRoulette();
      else if (!zoomModal.hidden) closeZoomModal();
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
    switchView("setup");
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
