(() => {
  "use strict";

  const STORAGE_KEY = "plakoro_helper_state_v8";
  const POKEMON_JSON_PATH = "data/pokemon.json";
  const MOVES_JSON_PATH = "data/moves.json";
  const MAX_HP_HISTORY = 30;

  // Application state
  let state = null;

  // UI transient state
  let activeView = "setup"; // "setup" | "battle"
  let setupStep = "pokemon"; // "pokemon" | "moves"
  let activePokemonCategory = "all";
  let pokemonSearchQuery = "";
  let setupMoveFilterMode = "matched"; // "matched" | "all"
  let evolveMoveFilterMode = "matched"; // "matched" | "all"

  // Evolution modal transient state
  let evolveTargetPokemonId = null;
  let evolveSelectedMoveIds = [];

  // Swap single move modal transient state
  let swapCardIndex = -1;
  let swapMoveFilterMode = "matched"; // "matched" | "all"

  // =========================================================================
  // Utilities
  // =========================================================================
  function normalizePositiveInt(value, fallback) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function showToast(message) {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2400);
  }

  // =========================================================================
  // JSON Catalog Loading & State Initialization
  // =========================================================================
  function normalizePokemonList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map((p, idx) => ({
      id: String(p.id || `poke-${idx}`),
      name: String(p.name || `ポケモン ${idx + 1}`),
      hp: normalizePositiveInt(p.hp, 120),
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
        note: String(m.note || "")
      };
    });
  }

  function isMoveUsableByPokemon(move, pokemonObj) {
    if (!pokemonObj) return true;
    if (!Array.isArray(move.pokemon) || move.pokemon.length === 0) return true;
    return move.pokemon.includes(pokemonObj.id) || move.pokemon.includes(pokemonObj.name);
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

  function buildMyBattleStateFromSetup(catalog, setup) {
    const poke = catalog.pokemon.find((p) => p.id === setup.pokemonId) || null;
    const initialHp = poke ? normalizePositiveInt(poke.hp, 120) : 120;
    const cards = setup.moveIds
      .map((moveId) => catalog.moves.find((m) => m.id === moveId))
      .filter(Boolean)
      .map((m, idx) => ({
        id: `p1-battle-${m.id}-${idx}`,
        catalogMoveId: m.id,
        name: m.name,
        image: m.image,
        note: m.note,
        used: false,
        sealed: false
      }));

    return {
      name: poke ? poke.name : "自分",
      pokemonId: poke ? poke.id : null,
      pokemonImage: poke ? poke.image : "",
      initialHp,
      hp: initialHp,
      hpHistory: [],
      selectedCardId: null,
      cards
    };
  }

  function buildDefaultOpponentState(initialHp = 120) {
    const hp = normalizePositiveInt(initialHp, 120);
    return {
      name: "相手",
      initialHp: hp,
      hp,
      hpHistory: []
    };
  }

  function buildDefaultState(catalogInput) {
    const catalog = catalogInput || { pokemon: [], moves: [] };
    const starters = catalog.pokemon.filter((p) => p.selectableAtStart !== false);
    const firstPoke = starters[0] || null;
    const firstPokeId = firstPoke ? firstPoke.id : null;
    const defaultMoves = catalog.moves
      .filter((m) => isMoveUsableByPokemon(m, firstPoke))
      .slice(0, 4)
      .map((m) => m.id);

    const setup = {
      pokemonId: firstPokeId,
      moveIds: defaultMoves
    };

    return {
      catalog,
      setup,
      battle: {
        firstPlayer: "p1",
        p1: buildMyBattleStateFromSetup(catalog, setup),
        p2: buildDefaultOpponentState(120)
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
        ? sSrc.moveIds.filter((id) => catalog.moves.some((m) => m.id === id)).slice(0, 4)
        : fallback.setup.moveIds;
      const setup = { pokemonId: validPokeId, moveIds: validMoveIds };

      const b1 = parsed?.battle?.p1;
      const p1 =
        b1 && Array.isArray(b1.cards)
          ? (() => {
              const initialHp = normalizePositiveInt(b1.initialHp, 120);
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
                hpHistory: Array.isArray(b1.hpHistory) ? b1.hpHistory.slice(-MAX_HP_HISTORY) : [],
                selectedCardId: null,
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
            const initialHp = normalizePositiveInt(b2.initialHp, 120);
            const hp = Number.isFinite(Number(b2.hp)) ? Math.max(0, Math.floor(Number(b2.hp))) : initialHp;
            return {
              name: "相手",
              initialHp,
              hp,
              hpHistory: Array.isArray(b2.hpHistory) ? b2.hpHistory.slice(-MAX_HP_HISTORY) : []
            };
          })()
        : buildDefaultOpponentState(120);

      const firstPlayer = parsed?.battle?.firstPlayer === "p2" ? "p2" : "p1";
      return { catalog, setup, battle: { firstPlayer, p1, p2 } };
    } catch {
      return buildDefaultState(jsonCatalog);
    }
  }

  function saveState() {
    try {
      const serializable = {
        setup: state.setup,
        battle: {
          firstPlayer: state.battle.firstPlayer || "p1",
          p1: {
            name: state.battle.p1.name,
            pokemonId: state.battle.p1.pokemonId,
            pokemonImage: state.battle.p1.pokemonImage,
            initialHp: state.battle.p1.initialHp,
            hp: state.battle.p1.hp,
            hpHistory: state.battle.p1.hpHistory,
            cards: state.battle.p1.cards
          },
          p2: {
            name: "相手",
            initialHp: state.battle.p2.initialHp,
            hp: state.battle.p2.hp,
            hpHistory: state.battle.p2.hpHistory
          }
        }
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // ignore storage errors
    }
  }

  // =========================================================================
  // View Switching
  // =========================================================================
  function switchView(viewName) {
    activeView = viewName === "battle" ? "battle" : "setup";
    const setupEl = document.getElementById("view-setup");
    const battleEl = document.getElementById("view-battle");
    const tabSetup = document.getElementById("tab-setup");
    const tabBattle = document.getElementById("tab-battle");

    setupEl.hidden = activeView !== "setup";
    battleEl.hidden = activeView !== "battle";

    tabSetup.classList.toggle("is-active", activeView === "setup");
    tabSetup.setAttribute("aria-selected", String(activeView === "setup"));
    tabBattle.classList.toggle("is-active", activeView === "battle");
    tabBattle.setAttribute("aria-selected", String(activeView === "battle"));

    if (activeView === "setup") {
      renderSetupView();
    } else {
      renderBattleView();
    }
  }

  function startBattleFromSetup() {
    state.battle.p1 = buildMyBattleStateFromSetup(state.catalog, state.setup);
    state.battle.p2 = buildDefaultOpponentState(120);
    saveState();
    switchView("battle");
    showToast("選択したポケモンと技カードで対戦を開始しました！");
  }

  function rollTurnOrder() {
    const diceBtn = document.getElementById("btn-roll-turn");
    if (diceBtn) {
      diceBtn.classList.remove("is-rolling");
      void diceBtn.offsetWidth;
      diceBtn.classList.add("is-rolling");
    }
    state.battle.firstPlayer = Math.random() < 0.5 ? "p1" : "p2";
    saveState();
    renderTurnBadges();
    showToast(
      state.battle.firstPlayer === "p1"
        ? "🎲 あなたが「先行」です！"
        : "🎲 相手が「先行」です！"
    );
  }

  function swapTurnOrder() {
    state.battle.firstPlayer = state.battle.firstPlayer === "p1" ? "p2" : "p1";
    saveState();
    renderTurnBadges();
    showToast(
      state.battle.firstPlayer === "p1"
        ? "⇄ 先攻・後攻を入れ替えました（あなた：先行）"
        : "⇄ 先攻・後攻を入れ替えました（相手：先行）"
    );
  }

  function renderTurnBadges() {
    const first = state.battle.firstPlayer || "p1";
    const p1Badge = document.querySelector('.score-side[data-player="p1"] [data-role="turn-badge"]');
    const p2Badge = document.querySelector('.score-side[data-player="p2"] [data-role="turn-badge"]');
    if (p1Badge) {
      const isFirst = first === "p1";
      p1Badge.textContent = isFirst ? "先行" : "後攻";
      p1Badge.classList.toggle("is-first", isFirst);
    }
    if (p2Badge) {
      const isFirst = first === "p2";
      p2Badge.textContent = isFirst ? "先行" : "後攻";
      p2Badge.classList.toggle("is-first", isFirst);
    }
  }

  // =========================================================================
  // Setup Screen Rendering & Logic (2-Step Wizard: Pokemon -> Moves)
  // =========================================================================
  function renderSetupView() {
    renderSetupSummary();
    renderSetupStep();
    renderSetupPokemonGrid();
    renderSetupMovesGrid();
  }

  function renderSetupStep() {
    const pokeStepEl = document.getElementById("setup-step-pokemon");
    const movesStepEl = document.getElementById("setup-step-moves");
    if (pokeStepEl) pokeStepEl.hidden = setupStep !== "pokemon";
    if (movesStepEl) movesStepEl.hidden = setupStep !== "moves";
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
    const avatarEl = document.getElementById("setup-avatar");
    const nameEl = document.getElementById("setup-poke-name");
    const hpEl = document.getElementById("setup-hp");
    const movesCountEl = document.getElementById("setup-moves-count");

    const movesAvatarEl = document.getElementById("setup-moves-avatar");
    const movesPokeNameEl = document.getElementById("setup-moves-poke-name");

    const poke = state.catalog.pokemon.find((pk) => pk.id === state.setup.pokemonId) || null;
    const pokeName = poke ? poke.name : "ポケモン未選択";
    nameEl.textContent = pokeName;
    hpEl.textContent = `HP ${poke ? poke.hp : 120}`;
    movesCountEl.textContent = `技 ${state.setup.moveIds.length} / 4枚`;

    renderAvatarInto(avatarEl, poke ? poke.image : "", poke ? poke.name : "自分");
    if (movesAvatarEl) {
      renderAvatarInto(movesAvatarEl, poke ? poke.image : "", poke ? poke.name : "自分");
    }
    if (movesPokeNameEl) {
      movesPokeNameEl.textContent = pokeName;
    }

    document.getElementById("setup-moves-selected-pill").textContent =
      `選択中: ${state.setup.moveIds.length} / 4枚`;
  }

  function renderSetupPokemonGrid() {
    const gridEl = document.getElementById("setup-pokemon-grid");
    const allList = state.catalog.pokemon;
    const query = pokemonSearchQuery.trim().toLowerCase();
    const list = allList.filter((poke) => {
      if (poke.selectableAtStart === false) return false;
      const catMatch =
        activePokemonCategory === "all" ||
        (Array.isArray(poke.categories) && poke.categories.includes(activePokemonCategory));
      const queryMatch =
        !query ||
        poke.name.toLowerCase().includes(query) ||
        (poke.note && poke.note.toLowerCase().includes(query));
      return catMatch && queryMatch;
    });
    const selectedId = state.setup.pokemonId;

    gridEl.innerHTML = "";

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = "条件に一致するポケモンが見つかりません。";
      gridEl.appendChild(empty);
      return;
    }

    list.forEach((poke) => {
      const imageUrl = poke.image;
      const isSelected = poke.id === selectedId;

      const cardEl = document.createElement("article");
      cardEl.className = "pokemon-card is-image-only";
      if (isSelected) cardEl.classList.add("is-selected");
      cardEl.title = `${poke.name}（HP ${poke.hp}）`;
      cardEl.setAttribute("aria-label", poke.name);

      cardEl.addEventListener("click", () => {
        state.setup.pokemonId = poke.id;
        state.setup.moveIds = state.setup.moveIds.filter((moveId) => {
          const move = state.catalog.moves.find((m) => m.id === moveId);
          return move ? isMoveUsableByPokemon(move, poke) : false;
        });
        saveState();
        goToSetupStep("moves");
      });

      const mediaEl = document.createElement("div");
      mediaEl.className = "pokemon-card-media";
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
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
    const selectedPoke =
      state.catalog.pokemon.find((pk) => pk.id === state.setup.pokemonId) || null;

    if (matchedBtn) {
      matchedBtn.textContent = selectedPoke ? `${selectedPoke.name} 用` : "選択ポケモン用";
    }

    const allMoves = state.catalog.moves;
    const list =
      setupMoveFilterMode === "matched" && selectedPoke
        ? allMoves.filter((m) => isMoveUsableByPokemon(m, selectedPoke))
        : allMoves;
    const selectedIds = state.setup.moveIds;

    gridEl.innerHTML = "";

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${selectedPoke ? selectedPoke.name : "選択ポケモン"} 用の技カードがありません（「すべて表示」で確認できます）。`;
      gridEl.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const imageUrl = move.image;
      const selectedIndex = selectedIds.indexOf(move.id);
      const isSelected = selectedIndex !== -1;

      const cardEl = document.createElement("article");
      cardEl.className = "move-card";
      if (isSelected) cardEl.classList.add("is-selected");

      cardEl.addEventListener("click", () => {
        const arr = state.setup.moveIds;
        const pos = arr.indexOf(move.id);
        if (pos === -1) {
          if (arr.length >= 4) {
            showToast("技カードは4種類まで選択できます（選択中の技を外してから選んでください）");
            return;
          }
          arr.push(move.id);
        } else {
          arr.splice(pos, 1);
        }
        saveState();
        renderSetupSummary();
        renderSetupMovesGrid();
      });

      if (isSelected) {
        const badge = document.createElement("span");
        badge.className = "card-selected-badge";
        badge.textContent = `✓ #${selectedIndex + 1}`;
        cardEl.appendChild(badge);
      }

      let zoomBtn = null;
      const mediaEl = document.createElement("div");
      mediaEl.className = "move-card-media";
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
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

      if (imageUrl) {
        zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "card-zoom-inline-btn";
        zoomBtn.title = "拡大表示";
        zoomBtn.setAttribute("aria-label", `${move.name}を拡大表示`);
        zoomBtn.textContent = "🔍";
        zoomBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openZoomModal(move.name, imageUrl, move.note);
        });
        captionRow.appendChild(zoomBtn);
      }

      captionEl.appendChild(captionRow);

      if (move.note) {
        const noteEl = document.createElement("div");
        noteEl.className = "move-card-note";
        noteEl.textContent = move.note;
        captionEl.appendChild(noteEl);
      }
      cardEl.appendChild(captionEl);

      gridEl.appendChild(cardEl);
    });
  }

  // =========================================================================
  // Battle Screen: HP Logic & Visual Effects (No Upper Limit on Healing!)
  // =========================================================================
  const hpAnimFrames = { p1: null, p2: null };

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

    // Panel glow on evolution
    if (isEvolution) {
      panel.classList.remove("is-evolving");
      void panel.offsetWidth;
      panel.classList.add("is-evolving");
    }

    // Floating delta text (+10 / -10 / +30 ✨)
    if (floatEl && diff !== 0) {
      floatEl.className = "hp-delta-float";
      void floatEl.offsetWidth;
      const sign = diff > 0 ? `+${diff}` : String(diff);
      floatEl.textContent = isEvolution && diff > 0 ? `${sign} ✨` : sign;
      if (isEvolution && diff > 0) {
        floatEl.classList.add("is-evolve-burst");
      } else {
        floatEl.classList.add(diff > 0 ? "is-up" : "is-down");
      }
    }

    // HP number pop animation
    if (hpEl && diff !== 0) {
      hpEl.classList.remove("is-hp-up", "is-hp-down");
      void hpEl.offsetWidth;
      hpEl.classList.add(diff > 0 ? "is-hp-up" : "is-hp-down");
    }

    // Smooth count-up / count-down when evolving (after modal closes)
    if (isEvolution && hpEl && diff !== 0) {
      const duration = 620;
      const startTime = performance.now();
      hpEl.textContent = String(fromHp);

      const step = (now) => {
        const t = Math.min(1, (now - startTime) / duration);
        // Ease-out cubic for satisfying deceleration
        const eased = 1 - Math.pow(1 - t, 3);
        const currentVal = Math.round(fromHp + diff * eased);
        hpEl.textContent = String(currentVal);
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

    player.hpHistory.push(prevHp);
    if (player.hpHistory.length > MAX_HP_HISTORY) {
      player.hpHistory.shift();
    }
    player.hp = nextHp;
    saveState();
    renderBattleHp(playerKey);
    playHpEffect(playerKey, prevHp, nextHp, { isEvolution: false });
  }

  function undoHp(playerKey) {
    const player = state.battle[playerKey];
    if (player.hpHistory.length === 0) return;
    player.hp = player.hpHistory.pop();
    saveState();
    renderBattleHp(playerKey);
  }

  function resetHp(playerKey) {
    const player = state.battle[playerKey];
    if (player.hp === player.initialHp) return;
    player.hpHistory.push(player.hp);
    if (player.hpHistory.length > MAX_HP_HISTORY) {
      player.hpHistory.shift();
    }
    player.hp = player.initialHp;
    saveState();
    renderBattleHp(playerKey);
    showToast(`${player.name} のHPを ${player.initialHp} にリセットしました`);
  }

  // =========================================================================
  // Battle Screen: My Move Card 1-Tap Use, Used & Sealed States
  // =========================================================================
  function useBattleCard(cardId) {
    const player = state.battle.p1;
    const card = player.cards.find((c) => c.id === cardId);
    if (!card || card.used || card.sealed) return;

    card.used = true;
    player.selectedCardId = null;
    saveState();
    renderMyBattleCards();
    showToast(`「${card.name}」を使用済みにしました`);
  }

  function toggleSealBattleCard(cardId) {
    const player = state.battle.p1;
    const card = player.cards.find((c) => c.id === cardId);
    if (!card || card.used) return;
    card.sealed = !card.sealed;
    if (card.sealed && player.selectedCardId === cardId) {
      player.selectedCardId = null;
    }
    saveState();
    renderMyBattleCards();
    showToast(card.sealed ? `🔒 「${card.name}」を伏せました` : `🔓 「${card.name}」の伏せを解除しました`);
  }

  function unsealSingleBattleCard(cardId) {
    const player = state.battle.p1;
    const card = player.cards.find((c) => c.id === cardId);
    if (!card || !card.sealed) return;
    card.sealed = false;
    saveState();
    renderMyBattleCards();
    showToast(`🔓 「${card.name}」の伏せを解除しました`);
  }

  function unsealAllBattleCards() {
    const player = state.battle.p1;
    const hadSealed = player.cards.some((c) => c.sealed);
    if (!hadSealed) return;
    player.cards.forEach((c) => {
      c.sealed = false;
    });
    saveState();
    renderMyBattleCards();
    showToast("🔓 すべての伏せを解除しました");
  }

  function restoreSingleBattleCard(cardId) {
    const player = state.battle.p1;
    const card = player.cards.find((c) => c.id === cardId);
    if (!card || !card.used) return;
    card.used = false;
    saveState();
    renderMyBattleCards();
    showToast(`「${card.name}」を復活しました`);
  }

  function restoreAllBattleCards() {
    const player = state.battle.p1;
    const hadUsed = player.cards.some((c) => c.used);
    if (!hadUsed) {
      showToast("使用済みの技はありません");
      return;
    }
    player.cards.forEach((c) => {
      c.used = false;
    });
    saveState();
    renderMyBattleCards();
    showToast("技カードをすべて復活しました");
  }

  // =========================================================================
  // Battle Screen Rendering (Sketch-based Compact Scoreboard + 4 Stacked Cards)
  // =========================================================================
  function getBattlePanel(playerKey) {
    return document.querySelector(`.score-side[data-player="${playerKey}"]`);
  }

  function renderBattleView() {
    renderTurnBadges();
    renderMyBattleHeader();
    renderBattleHp("p1");
    renderBattleHp("p2");
    renderMyBattleCards();
  }

  function getNextEvolutionPokemon(pokemonId) {
    if (!pokemonId) return null;
    const current = state.catalog.pokemon.find((p) => p.id === pokemonId);
    if (!current || !current.evolvesTo) return null;
    return state.catalog.pokemon.find((p) => p.id === current.evolvesTo) || null;
  }

  function renderMyBattleHeader() {
    const panel = getBattlePanel("p1");
    const player = state.battle.p1;

    const nameLabel = panel.querySelector('[data-role="player-name-label"]');
    if (nameLabel) {
      nameLabel.textContent = player.name;
    }

    const evolveBtn = panel.querySelector('[data-action="open-evolve"]');
    const nextEvo = getNextEvolutionPokemon(player.pokemonId);
    if (evolveBtn) {
      if (nextEvo) {
        evolveBtn.hidden = false;
        evolveBtn.textContent = "進化";
        evolveBtn.title = `${nextEvo.name} に進化する`;
      } else {
        evolveBtn.hidden = true;
      }
    }

    const avatarBtn = panel.querySelector('[data-role="poke-avatar"]');
    avatarBtn.innerHTML = "";
    avatarBtn.dataset.zoomUrl = "";

    if (player.pokemonImage) {
      avatarBtn.dataset.zoomUrl = player.pokemonImage;
      const img = document.createElement("img");
      img.src = player.pokemonImage;
      img.alt = player.name;
      img.onerror = () => {
        avatarBtn.dataset.zoomUrl = "";
        avatarBtn.textContent = player.name.slice(0, 2);
      };
      avatarBtn.appendChild(img);
      return;
    }
    avatarBtn.textContent = player.name.slice(0, 2);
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
    } else if (player.hp > player.initialHp) {
      const diff = player.hp - player.initialHp;
      statusEl.textContent = `+${diff}`;
      statusEl.classList.add("overheal");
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

    if (unsealAllBtn) {
      unsealAllBtn.hidden = sealedCount === 0;
    }

    gridEl.innerHTML = "";

    if (player.cards.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "cards-empty";
      emptyEl.textContent = "技カードが選択されていません。「ポケモン・技選択」タブから技を選んでください。";
      gridEl.appendChild(emptyEl);
      return;
    }

    player.cards.forEach((card, cardIndex) => {
      const imageUrl = card.image;
      const isLocked = card.used || card.sealed;

      const rowEl = document.createElement("div");
      rowEl.className = "waza-row";

      // Left: Change/Swap button for mid-battle correction
      const changeBtn = document.createElement("button");
      changeBtn.type = "button";
      changeBtn.className = "btn-waza-change";
      changeBtn.textContent = "変更";
      changeBtn.title = `「${card.name}」を別の技カードに変更`;
      changeBtn.setAttribute("aria-label", `${card.name}を変更`);
      changeBtn.addEventListener("click", () => {
        openSwapMoveModal(cardIndex);
      });
      rowEl.appendChild(changeBtn);

      // Center: Compact 2:1 Move Card (1 tap to mark used)
      const cardEl = document.createElement("article");
      cardEl.className = "waza-card";
      if (card.used) cardEl.classList.add("is-used");
      else if (card.sealed) cardEl.classList.add("is-sealed");
      cardEl.dataset.cardId = card.id;
      cardEl.setAttribute("aria-disabled", String(isLocked));

      cardEl.addEventListener("click", () => {
        if (card.used) {
          restoreSingleBattleCard(card.id);
        } else if (card.sealed) {
          unsealSingleBattleCard(card.id);
        } else {
          useBattleCard(card.id);
        }
      });

      if (imageUrl) {
        const img = document.createElement("img");
        img.className = "waza-card-img";
        img.src = imageUrl;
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

      if (card.used) {
        const overlay = document.createElement("div");
        overlay.className = "card-used-overlay";

        const stamp = document.createElement("span");
        stamp.className = "used-stamp";
        stamp.textContent = "使用済み";
        overlay.appendChild(stamp);

        const restoreBtn = document.createElement("span");
        restoreBtn.className = "btn-restore-single";
        restoreBtn.textContent = "タップで復活";
        overlay.appendChild(restoreBtn);

        cardEl.appendChild(overlay);
      } else if (card.sealed) {
        const overlay = document.createElement("div");
        overlay.className = "card-used-overlay";

        const stamp = document.createElement("span");
        stamp.className = "sealed-stamp";
        stamp.textContent = "🔒 伏せ中";
        overlay.appendChild(stamp);

        const unsealBtn = document.createElement("span");
        unsealBtn.className = "btn-unseal-single";
        unsealBtn.textContent = "🔓 タップで解除";
        overlay.appendChild(unsealBtn);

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
      zoomBtn.disabled = !imageUrl;
      zoomBtn.addEventListener("click", () => {
        if (imageUrl) openZoomModal(card.name, imageUrl, card.note);
      });

      const sealBtn = document.createElement("button");
      sealBtn.type = "button";
      sealBtn.className = "btn-waza-side seal";
      if (card.sealed) sealBtn.classList.add("is-active");
      sealBtn.textContent = card.sealed ? "解除" : "伏せ";
      sealBtn.disabled = card.used;
      sealBtn.addEventListener("click", () => {
        toggleSealBattleCard(card.id);
      });

      sideActions.appendChild(zoomBtn);
      sideActions.appendChild(sealBtn);
      rowEl.appendChild(sideActions);

      gridEl.appendChild(rowEl);
    });
  }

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

  function renderAvatarInto(containerEl, imageUrl, fallbackName) {
    containerEl.innerHTML = "";
    if (imageUrl) {
      const img = document.createElement("img");
      img.src = imageUrl;
      img.alt = fallbackName;
      img.onerror = () => {
        containerEl.textContent = fallbackName.slice(0, 3);
      };
      containerEl.appendChild(img);
      return;
    }
    containerEl.textContent = fallbackName.slice(0, 3);
  }

  // =========================================================================
  // Evolve & Change Moves Modal
  // =========================================================================
  const evolveModal = document.getElementById("evolve-modal");
  const evolveModalTitle = document.getElementById("evolve-modal-title");
  const evolveFromAvatar = document.getElementById("evolve-from-avatar");
  const evolveFromName = document.getElementById("evolve-from-name");
  const evolveFromHp = document.getElementById("evolve-from-hp");
  const evolveToAvatar = document.getElementById("evolve-to-avatar");
  const evolveToName = document.getElementById("evolve-to-name");
  const evolveToHp = document.getElementById("evolve-to-hp");
  const evolveHpBefore = document.getElementById("evolve-hp-before");
  const evolveHpAfter = document.getElementById("evolve-hp-after");
  const evolveHpDiffPill = document.getElementById("evolve-hp-diff-pill");
  const evolveMovesCount = document.getElementById("evolve-moves-count");
  const evolveResetUsedCheckbox = document.getElementById("evolve-reset-used");
  const evolveMovesGrid = document.getElementById("evolve-moves-grid");

  function openEvolveModal() {
    const player = state.battle.p1;
    const nextEvo = getNextEvolutionPokemon(player.pokemonId);
    if (!nextEvo) return;

    evolveTargetPokemonId = nextEvo.id;
    evolveMoveFilterMode = "matched";
    document.querySelectorAll("#evolve-moves-filter-pills .filter-pill").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.evolveMoveFilter === "matched");
    });
    const evolveMatchedBtn = document.getElementById("btn-evolve-filter-matched");
    if (evolveMatchedBtn) {
      evolveMatchedBtn.textContent = `${nextEvo.name} 用`;
    }

    evolveSelectedMoveIds = player.cards
      .map((c) => c.catalogMoveId)
      .filter((id) => {
        const move = state.catalog.moves.find((m) => m.id === id);
        return move ? isMoveUsableByPokemon(move, nextEvo) : false;
      });

    evolveModalTitle.textContent = "ポケモンを進化させる";
    evolveFromName.textContent = player.name;
    evolveFromHp.textContent = `現在HP ${player.hp} / 初期HP ${player.initialHp}`;
    evolveToName.textContent = nextEvo.name;
    evolveToHp.textContent = `進化後の初期HP ${nextEvo.hp}`;

    const diff = nextEvo.hp - player.initialHp;
    const nextHpPreview = Math.max(0, player.hp + diff);
    const diffSign = diff >= 0 ? `+${diff}` : String(diff);
    if (evolveHpBefore) evolveHpBefore.textContent = `HP ${player.hp}`;
    if (evolveHpAfter) evolveHpAfter.textContent = `HP ${nextHpPreview}`;
    if (evolveHpDiffPill) evolveHpDiffPill.textContent = `${diffSign} UP!`;

    evolveResetUsedCheckbox.checked = true;

    renderAvatarInto(evolveFromAvatar, player.pokemonImage, player.name);
    renderAvatarInto(evolveToAvatar, nextEvo.image, nextEvo.name);
    renderEvolveMovesGrid();

    evolveModal.hidden = false;
  }

  function closeEvolveModal() {
    evolveModal.hidden = true;
    evolveTargetPokemonId = null;
    evolveSelectedMoveIds = [];
  }

  function renderEvolveMovesGrid() {
    const nextEvo = state.catalog.pokemon.find((p) => p.id === evolveTargetPokemonId) || null;
    const allMoves = state.catalog.moves;
    const list =
      evolveMoveFilterMode === "matched" && nextEvo
        ? allMoves.filter((m) => isMoveUsableByPokemon(m, nextEvo))
        : allMoves;

    const selectedCount = evolveSelectedMoveIds.length;
    evolveMovesCount.textContent = `選択中: ${selectedCount} / 4枚`;
    const confirmBtn = document.getElementById("evolve-modal-confirm");
    if (confirmBtn) {
      confirmBtn.disabled = selectedCount !== 4;
    }

    evolveMovesGrid.innerHTML = "";

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cards-empty";
      empty.textContent = `${nextEvo ? nextEvo.name : "進化先"} 用の技カードがありません（「すべて表示」で確認できます）。`;
      evolveMovesGrid.appendChild(empty);
      return;
    }

    list.forEach((move) => {
      const imageUrl = move.image;
      const selectedIdx = evolveSelectedMoveIds.indexOf(move.id);
      const isSelected = selectedIdx !== -1;

      const cardEl = document.createElement("article");
      cardEl.className = "move-card";
      if (isSelected) cardEl.classList.add("is-selected");

      cardEl.addEventListener("click", () => {
        const pos = evolveSelectedMoveIds.indexOf(move.id);
        if (pos === -1) {
          if (evolveSelectedMoveIds.length >= 4) {
            showToast("進化後の技カードは4枚まで選択できます（選択中の技を外してから選んでください）");
            return;
          }
          evolveSelectedMoveIds.push(move.id);
        } else {
          evolveSelectedMoveIds.splice(pos, 1);
        }
        renderEvolveMovesGrid();
      });

      if (isSelected) {
        const badge = document.createElement("span");
        badge.className = "card-selected-badge";
        badge.textContent = `✓ #${selectedIdx + 1}`;
        cardEl.appendChild(badge);
      }

      let zoomBtn = null;
      const mediaEl = document.createElement("div");
      mediaEl.className = "move-card-media";
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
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

      if (imageUrl) {
        zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "card-zoom-inline-btn";
        zoomBtn.title = "拡大表示";
        zoomBtn.setAttribute("aria-label", `${move.name}を拡大表示`);
        zoomBtn.textContent = "🔍";
        zoomBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openZoomModal(move.name, imageUrl, move.note);
        });
        captionRow.appendChild(zoomBtn);
      }

      captionEl.appendChild(captionRow);
      cardEl.appendChild(captionEl);

      evolveMovesGrid.appendChild(cardEl);
    });
  }

  function confirmEvolution() {
    if (!evolveTargetPokemonId) return;
    if (evolveSelectedMoveIds.length !== 4) {
      showToast("進化するには技カードを4枚選択してください");
      return;
    }
    const player = state.battle.p1;
    const nextEvo = state.catalog.pokemon.find((p) => p.id === evolveTargetPokemonId);
    if (!nextEvo) return;

    const prevName = player.name;
    const prevInitialHp = player.initialHp;
    const prevHp = player.hp;
    const diff = nextEvo.hp - prevInitialHp;
    const nextHp = Math.max(0, prevHp + diff);

    if (nextHp !== prevHp) {
      player.hpHistory.push(prevHp);
      if (player.hpHistory.length > MAX_HP_HISTORY) {
        player.hpHistory.shift();
      }
    }

    const resetUsed = evolveResetUsedCheckbox.checked;
    const prevUsedMap = new Map();
    player.cards.forEach((c) => {
      if (c.catalogMoveId) prevUsedMap.set(c.catalogMoveId, Boolean(c.used));
    });

    player.pokemonId = nextEvo.id;
    player.name = nextEvo.name;
    player.pokemonImage = nextEvo.image;
    player.initialHp = nextEvo.hp;
    player.hp = nextHp;
    player.selectedCardId = null;
    player.cards = evolveSelectedMoveIds
      .map((moveId) => state.catalog.moves.find((m) => m.id === moveId))
      .filter(Boolean)
      .map((m, idx) => ({
        id: `p1-evo-${m.id}-${Date.now().toString(36)}-${idx}`,
        catalogMoveId: m.id,
        name: m.name,
        image: m.image,
        note: m.note,
        used: resetUsed ? false : Boolean(prevUsedMap.get(m.id)),
        sealed: false
      }));

    saveState();
    closeEvolveModal();
    renderMyBattleHeader();
    renderBattleHp("p1");
    renderMyBattleCards();

    // ウィンドウが閉じて対戦画面に戻った直後にHPカウントアップ＆進化エフェクトを再生
    setTimeout(() => {
      playHpEffect("p1", prevHp, nextHp, { isEvolution: true });
    }, 90);
    showToast(`✨ ${prevName} → ${nextEvo.name} に進化！（HP ${prevHp} → ${nextHp}）`);
  }

  document.getElementById("evolve-modal-close").addEventListener("click", closeEvolveModal);
  document.getElementById("evolve-modal-cancel").addEventListener("click", closeEvolveModal);
  document.getElementById("evolve-modal-confirm").addEventListener("click", confirmEvolution);
  document.getElementById("btn-evolve-clear-moves").addEventListener("click", () => {
    evolveSelectedMoveIds = [];
    renderEvolveMovesGrid();
  });
  document.querySelectorAll("#evolve-moves-filter-pills .filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      evolveMoveFilterMode = pill.dataset.evolveMoveFilter || "matched";
      document.querySelectorAll("#evolve-moves-filter-pills .filter-pill").forEach((el) => {
        el.classList.toggle("is-active", el === pill);
      });
      renderEvolveMovesGrid();
    });
  });
  evolveModal.addEventListener("click", (e) => {
    if (e.target === evolveModal) closeEvolveModal();
  });

  // =========================================================================
  // Swap Single Move Card Modal (Mid-battle correction)
  // =========================================================================
  const swapMoveModal = document.getElementById("swap-move-modal");
  const swapMoveCurrent = document.getElementById("swap-move-current");
  const swapMovesGrid = document.getElementById("swap-moves-grid");

  function openSwapMoveModal(cardIndex) {
    const player = state.battle.p1;
    const targetCard = player.cards[cardIndex];
    if (!targetCard) return;

    swapCardIndex = cardIndex;
    swapMoveFilterMode = "matched";

    const currentPoke =
      state.catalog.pokemon.find((p) => p.id === player.pokemonId) || null;
    const matchedBtn = document.getElementById("btn-swap-filter-matched");
    if (matchedBtn) {
      matchedBtn.textContent = currentPoke ? `${currentPoke.name} 用` : "現在のポケモン用";
    }
    document.querySelectorAll("#swap-moves-filter-pills .filter-pill").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.swapMoveFilter === "matched");
    });

    if (swapMoveCurrent) {
      swapMoveCurrent.textContent = `変更元：「${targetCard.name}」 → 入れ替える技をタップ`;
    }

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

    const currentPoke =
      state.catalog.pokemon.find((p) => p.id === player.pokemonId) || null;
    const allMoves = state.catalog.moves;
    const list =
      swapMoveFilterMode === "matched" && currentPoke
        ? allMoves.filter((m) => isMoveUsableByPokemon(m, currentPoke))
        : allMoves;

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
      const imageUrl = move.image;
      const isCurrent = move.id === targetCard.catalogMoveId;
      const isInOtherSlot = otherEquippedIds.has(move.id);

      const cardEl = document.createElement("article");
      cardEl.className = "move-card";
      if (isCurrent) cardEl.classList.add("is-selected");
      if (isInOtherSlot) cardEl.classList.add("is-used");

      cardEl.addEventListener("click", () => {
        if (isInOtherSlot) {
          showToast(`「${move.name}」はすでに別の枠にセットされています`);
          return;
        }
        applySwapMove(move);
      });

      if (isCurrent) {
        const badge = document.createElement("span");
        badge.className = "card-selected-badge";
        badge.textContent = "現在";
        cardEl.appendChild(badge);
      } else if (isInOtherSlot) {
        const badge = document.createElement("span");
        badge.className = "card-equipped-badge";
        badge.textContent = "設定済";
        cardEl.appendChild(badge);
      }

      let zoomBtn = null;
      const mediaEl = document.createElement("div");
      mediaEl.className = "move-card-media";
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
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

      if (imageUrl) {
        zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "card-zoom-inline-btn";
        zoomBtn.title = "拡大表示";
        zoomBtn.setAttribute("aria-label", `${move.name}を拡大表示`);
        zoomBtn.textContent = "🔍";
        zoomBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openZoomModal(move.name, imageUrl, move.note);
        });
        captionRow.appendChild(zoomBtn);
      }

      captionEl.appendChild(captionRow);
      cardEl.appendChild(captionEl);

      swapMovesGrid.appendChild(cardEl);
    });
  }

  function applySwapMove(move) {
    const player = state.battle.p1;
    const prevCard = player.cards[swapCardIndex];
    if (!prevCard) return;

    const prevName = prevCard.name;
    player.cards[swapCardIndex] = {
      id: `p1-swap-${move.id}-${Date.now().toString(36)}`,
      catalogMoveId: move.id,
      name: move.name,
      image: move.image,
      note: move.note,
      used: false,
      sealed: false
    };

    saveState();
    closeSwapMoveModal();
    renderMyBattleCards();
    showToast(`「${prevName}」を「${move.name}」に変更しました`);
  }

  document.getElementById("swap-move-modal-close").addEventListener("click", closeSwapMoveModal);
  document.querySelectorAll("#swap-moves-filter-pills .filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      swapMoveFilterMode = pill.dataset.swapMoveFilter || "matched";
      document.querySelectorAll("#swap-moves-filter-pills .filter-pill").forEach((el) => {
        el.classList.toggle("is-active", el === pill);
      });
      renderSwapMovesGrid();
    });
  });
  swapMoveModal.addEventListener("click", (e) => {
    if (e.target === swapMoveModal) closeSwapMoveModal();
  });

  // =========================================================================
  // Zoom Preview Modal
  // =========================================================================
  const zoomModal = document.getElementById("zoom-modal");
  const zoomTitle = document.getElementById("zoom-title");
  const zoomImage = document.getElementById("zoom-image");
  const zoomNote = document.getElementById("zoom-note");

  function openZoomModal(name, imageUrl, note) {
    zoomTitle.textContent = name;
    zoomImage.src = imageUrl;
    zoomImage.alt = name;
    zoomNote.textContent = note || "";
    zoomNote.hidden = !note;
    zoomModal.hidden = false;
  }

  function closeZoomModal() {
    zoomModal.hidden = true;
    zoomImage.src = "";
  }

  document.getElementById("zoom-close").addEventListener("click", closeZoomModal);
  zoomModal.addEventListener("click", (e) => {
    if (e.target === zoomModal) closeZoomModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!zoomModal.hidden) closeZoomModal();
      else if (!swapMoveModal.hidden) closeSwapMoveModal();
      else if (!evolveModal.hidden) closeEvolveModal();
    }
  });

  // =========================================================================
  // Event Binding
  // =========================================================================
  function bindSetupEvents() {
    document.getElementById("btn-start-battle").addEventListener("click", startBattleFromSetup);

    document.getElementById("btn-goto-moves").addEventListener("click", () => {
      goToSetupStep("moves");
    });

    document.getElementById("btn-back-to-pokemon").addEventListener("click", () => {
      goToSetupStep("pokemon");
    });

    document.querySelectorAll("#pokemon-category-pills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        activePokemonCategory = pill.dataset.pokeCategory || "all";
        document.querySelectorAll("#pokemon-category-pills .filter-pill").forEach((el) => {
          el.classList.toggle("is-active", el === pill);
        });
        renderSetupPokemonGrid();
      });
    });

    document.getElementById("pokemon-search-input").addEventListener("input", (e) => {
      pokemonSearchQuery = e.target.value || "";
      renderSetupPokemonGrid();
    });

    document.querySelectorAll("#moves-filter-pills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        setupMoveFilterMode = pill.dataset.moveFilter || "matched";
        document.querySelectorAll("#moves-filter-pills .filter-pill").forEach((el) => {
          el.classList.toggle("is-active", el === pill);
        });
        renderSetupMovesGrid();
      });
    });

    document.getElementById("btn-clear-selected-moves").addEventListener("click", () => {
      state.setup.moveIds = [];
      saveState();
      renderSetupSummary();
      renderSetupMovesGrid();
    });
  }

  function updateOpponentInitialHp(nextInitial) {
    const opp = state.battle.p2;
    const normalized = normalizePositiveInt(nextInitial, opp.initialHp);
    const diff = normalized - opp.initialHp;
    if (diff === 0) return;

    const prevHp = opp.hp;
    const nextHp = Math.max(0, prevHp + diff);
    if (nextHp !== prevHp) {
      opp.hpHistory.push(prevHp);
      if (opp.hpHistory.length > MAX_HP_HISTORY) opp.hpHistory.shift();
    }
    opp.initialHp = normalized;
    opp.hp = nextHp;
    saveState();
    renderBattleHp("p2");
    playHpEffect("p2", prevHp, nextHp, { isEvolution: diff > 0 });
    const sign = diff > 0 ? `+${diff}` : String(diff);
    showToast(`✨ 相手が進化！（HP ${prevHp} → ${nextHp} / ${sign}）`);
  }

  function bindHpControls(playerKey) {
    const panel = getBattlePanel(playerKey);
    panel.querySelectorAll("[data-hp-delta]").forEach((btn) => {
      btn.addEventListener("click", () => changeHp(playerKey, Number(btn.dataset.hpDelta)));
    });
  }

  function bindMyBattlePanel() {
    const panel = getBattlePanel("p1");
    const wazaSection = document.querySelector(".waza-stack-section");

    const avatarBtn = panel.querySelector('[data-role="poke-avatar"]');
    avatarBtn.addEventListener("click", () => {
      const url = avatarBtn.dataset.zoomUrl;
      if (url) {
        openZoomModal(state.battle.p1.name, url, `初期HP: ${state.battle.p1.initialHp}`);
      }
    });

    const evolveBtn = panel.querySelector('[data-action="open-evolve"]');
    if (evolveBtn) {
      evolveBtn.addEventListener("click", () => openEvolveModal());
    }

    bindHpControls("p1");

    wazaSection.querySelector('[data-action="unseal-all-cards"]').addEventListener("click", () => {
      unsealAllBattleCards();
    });
    wazaSection.querySelector('[data-action="restore-all-cards"]').addEventListener("click", () => {
      restoreAllBattleCards();
    });

    const swapBtn = document.getElementById("btn-swap-turn");
    if (swapBtn) {
      swapBtn.addEventListener("click", swapTurnOrder);
    }

    const diceBtn = document.getElementById("btn-roll-turn");
    if (diceBtn) {
      diceBtn.addEventListener("click", rollTurnOrder);
    }
  }

  function bindOpponentPanel() {
    bindHpControls("p2");
    const panel = getBattlePanel("p2");
    const oppEvoBtn = panel.querySelector('[data-action="opponent-evolve"]');
    if (oppEvoBtn) {
      oppEvoBtn.addEventListener("click", () => {
        const current = state.battle.p2.initialHp;
        if (current < 150) updateOpponentInitialHp(150);
        else if (current < 180) updateOpponentInitialHp(180);
      });
    }
  }

  // Header navigation & global reset
  document.querySelectorAll(".view-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  });

  document.getElementById("btn-reset-match").addEventListener("click", () => {
    if (!window.confirm("進化前の元のポケモン・技カードと初期HP（120）にリセットしますか？")) {
      return;
    }
    state.battle.p1 = buildMyBattleStateFromSetup(state.catalog, state.setup);
    state.battle.p2 = buildDefaultOpponentState(120);

    saveState();
    if (activeView === "battle") renderBattleView();
    showToast("進化前の元のポケモンと初期HPにリセットしました");
  });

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
    bindSetupEvents();
    bindMyBattlePanel();
    bindOpponentPanel();
    switchView("setup");
  }

  init();
})();
