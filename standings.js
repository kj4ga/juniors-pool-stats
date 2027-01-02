/* Standings & Stats Page Controller */
(() => {
  const THEME_KEY = "juniors-pool-theme";
  const NAME_DISPLAY_KEY = "juniors-pool-name-display";
  const TZ_KEY = "juniors-pool-timezone";
  const VALID_VIEW_TZS = ["BC", "AB", "ET"];
  const IS_STATIC = Boolean(window.__STATIC_MODE__);
  const LEAF_ICON_SRC = IS_STATIC ? "./icons/canada-leaf.svg" : "/static/icons/canada-leaf.svg?v=3";
  const isMobileDefault = (() => {
    try {
      if (window.matchMedia && window.matchMedia("(max-width: 768px)").matches) return true;
    } catch {
      /* ignore matchMedia errors */
    }
    const ua = String(window.navigator?.userAgent || "");
    return /Android|iPhone|iPod|Mobile/i.test(ua);
  })();
  const defaultTheme =
    window.__DEFAULT_THEME__ === "minimalist"
      ? "minimalist"
      : isMobileDefault
        ? "minimalist"
        : "modern";
  const initialTheme = (() => {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      if (saved === "minimalist" || saved === "modern") return saved;
      return defaultTheme;
    } catch {
      return defaultTheme;
    }
  })();
  const initialPrimaryName = (() => {
    try {
      return window.localStorage.getItem(NAME_DISPLAY_KEY) === "CARD" ? "CARD" : "REPLACEMENT";
    } catch {
      return "REPLACEMENT";
    }
  })();
  const initialSelectedTz = (() => {
    try {
      const saved = String(window.localStorage.getItem(TZ_KEY) || "").toUpperCase();
      if (VALID_VIEW_TZS.includes(saved)) return saved;
    } catch {
      /* ignore storage errors */
    }
    return IS_STATIC ? "BC" : null;
  })();

  const ui = {
    state: null,
    theme: initialTheme,
    primaryName: initialPrimaryName,
    selectedTz: initialSelectedTz,
    expandedManagerId: null,
    tourneyFilter: "ALL",
    posFilter: "ALL",
    searchQuery: "",
    sortBy: "points",
    syncing: false,
    notice: null,
    editingStatsUrl: false,
    statsUrlDraft: "",
    corsProxyDraft: "",
    livePollingPaused: false,
    lastLivePollAt: null,
    nextPollAtMs: null,
    livePollNote: "",
  };
  const DEFAULT_STATS_URL = "https://www.hockey.com/world-juniors/2027/teams/can";
  const LIVE_POLL_INTERVAL_MS = 60 * 1000;
  let countdownTimerId = null;
  let livePollTimerId = null;

  function activeTz(state) {
    if (ui.selectedTz) return ui.selectedTz;
    return IS_STATIC ? "BC" : String(state?.timezone || "BC").toUpperCase();
  }

  const TZ_OFFSETS = {
    BC: "-07:00",
    PCT: "-07:00",
    AB: "-06:00",
    ABT: "-06:00",
    PT: "-08:00",
    PST: "-08:00",
    PDT: "-07:00",
    MT: "-07:00",
    MST: "-07:00",
    MDT: "-06:00",
    CT: "-06:00",
    CST: "-06:00",
    CDT: "-05:00",
    ET: "-05:00",
    EST: "-05:00",
    EDT: "-04:00",
    AT: "-04:00",
    AST: "-04:00",
    ADT: "-03:00",
  };

  function parseNextGameTimestamp(nextGame) {
    if (!nextGame || !nextGame.date) return null;
    if (nextGame.startIso) {
      const parsed = Date.parse(nextGame.startIso);
      if (!Number.isNaN(parsed)) return parsed;
    }
    const rawTime =
      nextGame.timeByTz?.BC ||
      nextGame.timeByTz?.AB ||
      nextGame.timeByTz?.PT ||
      nextGame.timeByTz?.ET ||
      Object.values(nextGame.timeByTz || {})[0] ||
      nextGame.time ||
      "";
    const m = String(rawTime).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)\s*([A-Z]{2,3})?$/i);
    if (!m) return null;
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const ampm = m[3].toUpperCase();
    const tzKey = (m[4] || "BC").toUpperCase();
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
    const offset = TZ_OFFSETS[tzKey] || "-07:00";
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    const ts = Date.parse(`${nextGame.date}T${hh}:${mm}:00${offset}`);
    return Number.isNaN(ts) ? null : ts;
  }

  const POOL_ALT_TZS = ["BC", "AB", "ET"];
  const TZ_TIP_LABELS = { BC: "BC", AB: "AB", ET: "ON (ET)" };

  function formatNextGameTimes(nextGame, selectedTz) {
    const tMap = nextGame?.timeByTz || {};
    const tz = String(selectedTz || "BC").toUpperCase();
    const primary = tMap[tz] || nextGame?.time || "";
    const altKeys = POOL_ALT_TZS.filter((k) => k !== tz && tMap[k]);
    const altValues = altKeys.map((k) =>
      k === "ET" ? tMap[k].replace(/\bET\b/, "ON") : tMap[k]
    );
    const inline =
      primary && altValues.length > 0
        ? `${primary} (${altValues.join(" · ")})`
        : primary;
    const tipLines = POOL_ALT_TZS.filter((k) => tMap[k]).map(
      (k) => `${TZ_TIP_LABELS[k] || k}: ${tMap[k]}`
    );
    return { primary, inline, tip: tipLines.join("\n") };
  }

  function formatCountdown(ms) {
    if (ms <= 0) return "Game On!";
    const totalSec = Math.floor(ms / 1000);
    const days = Math.floor(totalSec / 86400);
    const hrs = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    if (days > 0) return `${days}d ${pad(hrs)}h ${pad(mins)}m ${pad(secs)}s`;
    if (hrs > 0) return `${hrs}h ${pad(mins)}m ${pad(secs)}s`;
    return `${mins}m ${pad(secs)}s`;
  }

  function updateCountdownDOM() {
    const valEl = document.getElementById("kpi-countdown-val");
    const subEl = document.getElementById("kpi-countdown-sub");
    if (!valEl || !ui.state) return;
    const ng = resolveNextGame(ui.state);
    const targetMs = parseNextGameTimestamp(ng);
    if (targetMs === null) {
      valEl.textContent = "TBD";
      if (subEl) subEl.textContent = "Schedule not set";
      return;
    }
    const diff = targetMs - Date.now();
    valEl.textContent = formatCountdown(diff);
    if (subEl) {
      const opp = ng?.opponent ? `vs ${ng.opponent}` : "Next game";
      subEl.textContent = diff > 0 ? `Until puck drop ${opp}` : `Puck dropped ${opp}`;
    }
  }

  function formatTimeLeft(ms) {
    if (ms <= 0) return "Ending soon";
    const totalSec = Math.floor(ms / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    if (hrs > 0) return `~${hrs}h ${mins}m left`;
    if (mins > 0) return `~${mins}m left`;
    return `<1m left`;
  }

  function formatRefreshCountdown(ms) {
    if (ms <= 0) return "Refreshing…";
    const totalSec = Math.ceil(ms / 1000);
    if (totalSec >= 60) {
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      return `Refresh in ${m}m ${String(s).padStart(2, "0")}s`;
    }
    return `Refresh in ${totalSec}s`;
  }

  function updateLiveCountdownsDOM() {
    if (!ui.state) return;
    const live = resolveLiveGame(ui.state);
    if (!live) return;

    const refreshEl = document.getElementById("live-refresh-countdown");
    if (refreshEl) {
      if (ui.livePollingPaused) {
        refreshEl.textContent = "Auto paused";
      } else if (ui.syncing) {
        refreshEl.textContent = "Syncing…";
      } else if (ui.nextPollAtMs) {
        refreshEl.textContent = formatRefreshCountdown(ui.nextPollAtMs - Date.now());
      } else {
        refreshEl.textContent = "Auto 60s";
      }
    }

    const leftEl = document.getElementById("live-game-left");
    if (leftEl) {
      const endMs = getLiveGameEndMs(live);
      if (endMs !== null) {
        leftEl.textContent = formatTimeLeft(endMs - Date.now());
      }
    }
  }

  function ensureCountdownTimer() {
    if (countdownTimerId !== null) return;
    countdownTimerId = window.setInterval(() => {
      if (ui.theme === "modern") updateCountdownDOM();
      updateLiveCountdownsDOM();
    }, 1000);
  }

  function applyThemeClass() {
    document.documentElement.classList.toggle("theme-minimalist", ui.theme === "minimalist");
    const modernBtn = document.getElementById("btn-theme-toggle-modern");
    if (modernBtn) {
      modernBtn.title = ui.theme === "minimalist" ? "Switch to Modern (detailed) view" : "Switch to Minimalist (succinct) view";
    }
  }

  function toggleTheme() {
    ui.theme = ui.theme === "minimalist" ? "modern" : "minimalist";
    try {
      window.localStorage.setItem(THEME_KEY, ui.theme);
    } catch {
      /* ignore storage errors */
    }
    applyThemeClass();
    render();
  }

  applyThemeClass();
  document.getElementById("btn-theme-toggle-modern")?.addEventListener("click", toggleTheme);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function goalieSummary(games) {
    let wins = 0;
    let losses = 0;
    let winGD = 0;
    for (const g of games || []) {
      if (g.isWin) {
        wins += 1;
        winGD += g.isShootout ? 1 : Math.min(3, Math.max(0, g.goalsFor - g.goalsAgainst));
      } else {
        losses += 1;
      }
    }
    return { wins, losses, winGD };
  }

  function playerPoints(p) {
    if (p.position === "F") return p.stats.goals * 2 + p.stats.assists;
    if (p.position === "D") return p.stats.goals * 3 + p.stats.assists;
    return goalieSummary(p.stats.goalieGames).winGD;
  }

  function statLine(p) {
    if (p.position === "G") {
      const g = goalieSummary(p.stats.goalieGames);
      return `${g.wins}W-${g.losses}L · Win GD ${g.winGD >= 0 ? "+" : ""}${g.winGD}`;
    }
    return `${p.stats.gamesPlayed} GP · ${p.stats.goals}G ${p.stats.assists}A`;
  }

  async function loadState() {
    if (window.__POOL_STATE__) {
      ui.state = window.__POOL_STATE__;
      render();
      return;
    }
    const res = await fetch("/api/state", { cache: "no-store" });
    ui.state = await res.json();
    render();
  }

  async function syncStats(opts = {}) {
    if (IS_STATIC || ui.syncing) return;
    const silent = Boolean(opts.silent);
    ui.syncing = true;
    if (!silent) {
      ui.notice = null;
      render();
    }
    try {
      const res = await fetch("/api/sync-iihf", { method: "POST" });
      const data = await res.json();
      if (data.state) ui.state = data.state;
      ui.lastLivePollAt = new Date().toISOString();
      const tLabel = formatUpdatedTime(ui.lastLivePollAt, activeTz(ui.state));
      const n = Number(data.updatedCount || 0);
      ui.livePollNote = data.synced
        ? `Checked ${tLabel} · ${n > 0 ? `+${n} updated` : "up to date"}`
        : `Checked ${tLabel} · feed unavailable`;
      if (!silent) {
        ui.notice = {
          type: data.synced ? "success" : "info",
          text: data.message || "Stats refreshed.",
        };
      }
    } catch {
      ui.livePollNote = "Sync failed (check local server)";
      if (!silent) {
        ui.notice = { type: "error", text: "Failed to contact local API." };
      }
    } finally {
      ui.syncing = false;
      if (!IS_STATIC && !ui.livePollingPaused && ui.state && resolveLiveGame(ui.state)) {
        ui.nextPollAtMs = Date.now() + LIVE_POLL_INTERVAL_MS;
      } else {
        ui.nextPollAtMs = null;
      }
      render();
    }
  }

  function normalizeNameJS(name) {
    return String(name || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function parseRosterTableStatsJS(html) {
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const tagRe = /<[^>]+>/g;
    const statRe = /(\d+)\s*G\s*[·•]\s*(\d+)\s*A\s*[·•]\s*(\d+)\s*PTS/i;
    const parsed = [];
    let rowMatch;
    while ((rowMatch = rowRe.exec(html)) !== null) {
      const rowText = rowMatch[1].replace(tagRe, " ").replace(/\s+/g, " ").trim();
      const statMatch = statRe.exec(rowText);
      if (!statMatch) continue;
      parsed.push({
        normRow: normalizeNameJS(rowText),
        goals: Number(statMatch[1]),
        assists: Number(statMatch[2]),
      });
    }
    return parsed;
  }

  function parseLiveGameMetaJS(html, state) {
    if (!html || !state) return null;
    const plain = String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const mensGoalies = (state.players || []).filter(
      (p) => p.tournament === "MENS_WJC" && p.position === "G"
    );
    let goalsFor = null;
    let goalsAgainst = null;
    let opponent = "";
    let isFinal = false;
    let isShootout = false;
    let period = "";
    let clock = "";

    const finalRe = /([A-Za-z][A-Za-z\s.]{1,24}?)\s+(\d{1,2})\s*,\s*([A-Za-z][A-Za-z\s.]{1,24}?)\s+(\d{1,2})\s*\(Final(?:\s*[-–/]\s*|\s+)?(OT|SO)?\)/i;
    const finalM = finalRe.exec(plain);
    if (finalM) {
      const a = finalM[1].trim();
      const sa = Number(finalM[2]);
      const b = finalM[3].trim();
      const sb = Number(finalM[4]);
      if (a.toLowerCase() === "canada") {
        goalsFor = sa;
        goalsAgainst = sb;
        opponent = b;
      } else if (b.toLowerCase() === "canada") {
        goalsFor = sb;
        goalsAgainst = sa;
        opponent = a;
      }
      if (goalsFor !== null) {
        isFinal = true;
        isShootout = (finalM[5] || "").toUpperCase() === "SO";
        period = "Final";
      }
    } else {
      const liveRe = /\b(?:CAN|Canada)\s*(\d{1,2})\s*[-–:]\s*(\d{1,2})\s*([A-Z]{2,3}|Latvia|Norway|Czechia|Switzerland|Slovakia|USA|Sweden|Finland|Germany)\b|\b([A-Z]{2,3}|Latvia|Norway|Czechia|Switzerland|Slovakia|USA|Sweden|Finland|Germany)\s*(\d{1,2})\s*[-–:]\s*(\d{1,2})\s*(?:CAN|Canada)\b/i;
      const liveM = liveRe.exec(plain);
      if (liveM) {
        if (liveM[1] !== undefined) {
          goalsFor = Number(liveM[1]);
          goalsAgainst = Number(liveM[2]);
          opponent = liveM[3].trim();
        } else {
          opponent = liveM[4].trim();
          goalsAgainst = Number(liveM[5]);
          goalsFor = Number(liveM[6]);
        }
        const win = plain.slice(Math.max(0, liveM.index - 60), liveM.index + liveM[0].length + 100);
        const pm = /\b(1st|2nd|3rd|OT|SO|1st\s+Int|2nd\s+Int|Final)\b(?:\s+(\d{1,2}:\d{2}))?/i.exec(win);
        if (pm) {
          period = pm[1];
          clock = pm[2] || "";
          isFinal = period.toLowerCase() === "final";
          isShootout = period.toLowerCase() === "so";
        }
      }
    }

    const gIdx = plain.toLowerCase().indexOf("goalies");
    const section = gIdx !== -1 ? plain.slice(gIdx, gIdx + 1200) : "";
    let goaliePlayerId = null;
    let goalieName = "";
    let goalieToi = null;
    if (section) {
      let bestScore = -1;
      for (const g of mensGoalies) {
        const escName = String(g.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const gm = new RegExp(`${escName}(?:\\s*(Win|Loss)(?![A-Za-z]))?([\\s\\S]{0,120})`, "i").exec(section);
        if (!gm) continue;
        const dec = (gm[1] || "").toLowerCase();
        const toiM = /(\d{1,2}:\d{2})\s*TOI/i.exec(gm[2] || "");
        const toi = toiM ? toiM[1] : null;
        let rank = dec === "win" || dec === "loss" ? 1000 : 0;
        if (toi) {
          const [mm, ss] = toi.split(":").map(Number);
          rank += mm * 60 + ss;
        }
        if (rank > bestScore) {
          bestScore = rank;
          goaliePlayerId = g.id;
          goalieName = g.name;
          goalieToi = toi;
        }
      }
    }

    if (goalsFor === null && !goaliePlayerId) return null;
    return {
      goalsFor,
      goalsAgainst,
      goalDiff: goalsFor !== null && goalsAgainst !== null ? goalsFor - goalsAgainst : null,
      opponent,
      isFinal,
      isShootout,
      period,
      clock,
      goaliePlayerId,
      goalieName,
      goalieToi,
    };
  }

  function applyTemporaryLiveStats(state, parsedRows, liveGame, liveMeta = null) {
    if (!state || !liveGame) return 0;
    const rows = Array.isArray(parsedRows) ? parsedRows : [];
    const liveDate = String(liveGame.date || "").trim();
    const liveOpp = String(liveGame.opponent || "").trim();
    const nextLiveStats = { ...(liveGame.playerStats || {}) };
    let updatedCount = 0;

    for (const pl of state.players || []) {
      if (pl.tournament !== "MENS_WJC" || pl.position === "G") continue;
      const normFull = normalizeNameJS(pl.name);
      const match = rows.find((r) => r.normRow.includes(normFull));
      if (!match) continue;

      const games = Array.isArray(pl.stats?.skaterGames) ? [...pl.stats.skaterGames] : [];
      const priorGames = liveDate && liveOpp
        ? games.filter((g) => !(String(g.date || "").trim() === liveDate && String(g.opponent || "").trim().toLowerCase() === liveOpp.toLowerCase()))
        : games;
      const priorG = priorGames.reduce((sum, g) => sum + Number(g.goals || 0), 0);
      const priorA = priorGames.reduce((sum, g) => sum + Number(g.assists || 0), 0);
      const liveG = Math.max(0, match.goals - priorG);
      const liveA = Math.max(0, match.assists - priorA);

      if (liveG > 0 || liveA > 0) {
        nextLiveStats[pl.id] = { goals: liveG, assists: liveA };
        if (liveDate && liveOpp) {
          const existingIdx = games.findIndex(
            (g) => String(g.date || "").trim() === liveDate && String(g.opponent || "").trim().toLowerCase() === liveOpp.toLowerCase()
          );
          const entry = {
            id: existingIdx >= 0 ? games[existingIdx].id : `tmp-${pl.id}-${liveDate}`,
            date: liveDate,
            opponent: liveOpp,
            goals: liveG,
            assists: liveA,
            toi: existingIdx >= 0 ? games[existingIdx].toi : null,
            source: "live-js",
          };
          if (existingIdx >= 0) games[existingIdx] = entry;
          else games.push(entry);
          pl.stats.skaterGames = games;
        }
      } else {
        delete nextLiveStats[pl.id];
      }

      if (match.goals !== Number(pl.stats?.goals || 0) || match.assists !== Number(pl.stats?.assists || 0)) {
        pl.stats.goals = match.goals;
        pl.stats.assists = match.assists;
        pl.stats.gamesPlayed = Math.max(games.length, Number(pl.stats.gamesPlayed || 0), 1);
        updatedCount += 1;
      }
    }

    const nextLiveGame = {
      ...liveGame,
      playerStats: nextLiveStats,
    };

    if (liveMeta) {
      if (liveMeta.goalsFor !== null && liveMeta.goalsAgainst !== null) {
        nextLiveGame.goalsFor = liveMeta.goalsFor;
        nextLiveGame.goalsAgainst = liveMeta.goalsAgainst;
        nextLiveGame.goalDiff = liveMeta.goalDiff;
      }
      if (liveMeta.period) nextLiveGame.period = liveMeta.period;
      if (liveMeta.clock) nextLiveGame.clock = liveMeta.clock;
      if (liveMeta.goaliePlayerId) {
        nextLiveGame.goaliePlayerId = liveMeta.goaliePlayerId;
        nextLiveGame.goalieName = liveMeta.goalieName;
        if (liveMeta.goalieToi) nextLiveGame.goalieToi = liveMeta.goalieToi;
        if (liveMeta.isFinal && liveMeta.goalsFor !== null && liveMeta.goalsAgainst !== null) {
          nextLiveStats[liveMeta.goaliePlayerId] = {
            goalsFor: liveMeta.goalsFor,
            goalsAgainst: liveMeta.goalsAgainst,
            goalDiff: liveMeta.goalDiff,
            isWin: liveMeta.goalDiff > 0,
            isShootout: Boolean(liveMeta.isShootout),
          };
          updatedCount += 1;
        }
      }
    }

    state.liveGame = nextLiveGame;
    return updatedCount;
  }

  function buildCorsProxyUrl(sourceUrl, state) {
    const configured = String(state?.corsProxyUrl || "").trim();
    if (configured) {
      const sep = configured.includes("?") ? "&" : "?";
      return `${configured}${sep}url=${encodeURIComponent(sourceUrl)}`;
    }
    if (!IS_STATIC) {
      return `/api/cors-proxy?url=${encodeURIComponent(sourceUrl)}`;
    }
    return null;
  }

  async function fetchLiveHtmlWithFallback(sourceUrl, state) {
    const proxyUrl = buildCorsProxyUrl(sourceUrl, state);
    let proxyFailed = false;
    if (proxyUrl) {
      try {
        const proxyRes = await fetch(proxyUrl, { cache: "no-store", mode: "cors" });
        if (proxyRes.ok) {
          return { html: await proxyRes.text(), via: "proxy", proxyFailed: false };
        }
        proxyFailed = true;
      } catch {
        proxyFailed = true;
      }
    }
    try {
      const directRes = await fetch(sourceUrl, { cache: "no-store", mode: "cors" });
      if (directRes.ok) {
        return { html: await directRes.text(), via: "direct", proxyFailed };
      }
      return { html: null, via: "none", proxyFailed, directBlocked: true };
    } catch {
      return { html: null, via: "none", proxyFailed, directBlocked: true };
    }
  }

  async function refreshStaticState() {
    if (!IS_STATIC || ui.syncing) return;
    ui.syncing = true;
    updateLiveCountdownsDOM();
    let snapshotUpdated = false;
    let liveUpdated = 0;
    let transport = null;
    try {
      // 1. Check same-origin published snapshot for any newly pushed updates.
      const res = await fetch(`./index.html?t=${Date.now()}`, { cache: "no-store" });
      if (res.ok) {
        const html = await res.text();
        const m = html.match(/window\.__POOL_STATE__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
        if (m) {
          const nextState = JSON.parse(m[1]);
          if (nextState && nextState.lastUpdated !== ui.state?.lastUpdated) {
            ui.state = nextState;
            snapshotUpdated = true;
          }
        }
      }

      // 2. Try CORS proxy first, then fall back to direct fetch for real-time JS updates.
      const liveGame = resolveLiveGame(ui.state);
      const sourceUrl = String(liveGame?.statsUrl || ui.state?.statsSourceUrl || DEFAULT_STATS_URL).trim();
      if (liveGame && sourceUrl.startsWith("http")) {
        transport = await fetchLiveHtmlWithFallback(sourceUrl, ui.state);
        if (transport.html) {
          let parsed = parseRosterTableStatsJS(transport.html);
          const liveMeta = parseLiveGameMetaJS(transport.html, ui.state);
          if (parsed.length === 0 && /\/world-juniors\/2027\/games\/\d+/i.test(sourceUrl)) {
            const teamTransport = await fetchLiveHtmlWithFallback(DEFAULT_STATS_URL, ui.state);
            if (teamTransport?.html) {
              parsed = parseRosterTableStatsJS(teamTransport.html);
            }
          }
          if (parsed.length > 0 || liveMeta) {
            liveUpdated = applyTemporaryLiveStats(ui.state, parsed, liveGame, liveMeta);
            if (liveUpdated > 0) {
              ui.state.lastUpdated = new Date().toISOString();
            }
          }
        }
      }

      ui.lastLivePollAt = new Date().toISOString();
      const tLabel = formatUpdatedTime(ui.lastLivePollAt, activeTz(ui.state));
      if (transport?.via === "proxy") {
        ui.livePollNote = liveUpdated > 0
          ? `Live JS via proxy @ ${tLabel} · +${liveUpdated} updated`
          : `Checked via proxy @ ${tLabel} · up to date`;
      } else if (transport?.via === "direct") {
        const reason = transport.proxyFailed ? " (proxy unavailable)" : "";
        ui.livePollNote = liveUpdated > 0
          ? `Live JS via direct${reason} @ ${tLabel} · +${liveUpdated} updated`
          : `Checked via direct${reason} @ ${tLabel} · up to date`;
      } else if (snapshotUpdated) {
        ui.livePollNote = `Updated snapshot @ ${tLabel}`;
      } else if (transport?.directBlocked) {
        const reason = transport.proxyFailed
          ? "proxy unavailable, direct CORS blocked"
          : "no proxy configured, direct CORS blocked";
        ui.livePollNote = `Checked ${tLabel} · snapshot only (${reason})`;
      } else {
        ui.livePollNote = `Checked ${tLabel} · up to date`;
      }
    } catch {
      ui.livePollNote = "Refresh failed";
    } finally {
      ui.syncing = false;
      if (!ui.livePollingPaused && ui.state && resolveLiveGame(ui.state)) {
        ui.nextPollAtMs = Date.now() + LIVE_POLL_INTERVAL_MS;
      } else {
        ui.nextPollAtMs = null;
      }
      render();
    }
  }

  function pollLiveStatsNow() {
    if (IS_STATIC) {
      refreshStaticState();
    } else {
      syncStats({ silent: true });
    }
  }

  function ensureLivePollTimer() {
    if (livePollTimerId !== null) return;
    if (!ui.livePollingPaused) {
      ui.nextPollAtMs = Date.now() + LIVE_POLL_INTERVAL_MS;
    }
    livePollTimerId = window.setInterval(() => {
      if (
        document.hidden ||
        ui.livePollingPaused ||
        ui.syncing ||
        ui.editingStatsUrl ||
        !ui.state
      ) {
        return;
      }
      if (resolveLiveGame(ui.state)) {
        pollLiveStatsNow();
      } else {
        ui.nextPollAtMs = null;
      }
    }, LIVE_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", () => {
      if (
        !document.hidden &&
        !ui.livePollingPaused &&
        !ui.syncing &&
        !ui.editingStatsUrl &&
        ui.state &&
        resolveLiveGame(ui.state)
      ) {
        pollLiveStatsNow();
      }
    });
  }

  function goalieGamePts(g) {
    if (!g.isWin) return 0;
    return g.isShootout ? 1 : Math.min(3, Math.max(0, g.goalsFor - g.goalsAgainst));
  }

  function managerMonogram(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    const last = parts[parts.length - 1];
    if (/^\d+$/.test(last)) return `${parts[0][0]}${last}`.toUpperCase().slice(0, 3);
    return `${parts[0][0]}${last[0]}`.toUpperCase();
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
  }

  function lastGameInfo(p) {
    const lg = p.lastGameStats;
    if (!lg) return { pts: 0, text: "", toi: "" };
    const toi = lg.toi || "";
    if (p.position === "G") {
      const pts = goalieGamePts(lg);
      const outcome = lg.isWin ? (lg.isShootout ? "SO W" : "W") : "L";
      return {
        pts,
        toi,
        text: `Last game: ${outcome} ${lg.goalsFor}–${lg.goalsAgainst}, +${plural(pts, "Point")}`,
      };
    }
    const g = Number(lg.goals || 0);
    const a = Number(lg.assists || 0);
    const pts = p.position === "D" ? g * 3 + a : g * 2 + a;
    return {
      pts,
      toi,
      text: `Last game: ${plural(g, "Goal")}, ${plural(a, "Assist")}, ${plural(pts, "Point")}`,
    };
  }

  function playerHistoryText(p, sep = " · ") {
    if (p.position === "G") {
      const games = p.stats.goalieGames || [];
      if (games.length === 0) return "No games logged yet";
      return games
        .map((g) => {
          const pts = goalieGamePts(g);
          const diff = g.goalsFor - g.goalsAgainst;
          const cap = g.isWin && !g.isShootout && diff > 3 ? ", capped" : "";
          const tag = g.isWin ? (g.isShootout ? "SO W" : "W") : "L";
          return `${g.date} vs ${g.opponent}: ${tag} ${g.goalsFor}–${g.goalsAgainst} (+${pts} pts${cap})`;
        })
        .join(sep);
    }
    const games = p.stats.skaterGames || [];
    if (games.length === 0) return "No games logged yet";
    return games
      .map((g) => {
        const pts = p.position === "D" ? g.goals * 3 + g.assists : g.goals * 2 + g.assists;
        return `${g.date} vs ${g.opponent}: ${g.goals}G ${g.assists}A (${pts} pts)`;
      })
      .join(sep);
  }

  const TZ_IANA = {
    BC: "Etc/GMT+7",
    AB: "Etc/GMT+6",
    ET: "Etc/GMT+5",
    PT: "Etc/GMT+8",
    MT: "Etc/GMT+7",
    CT: "Etc/GMT+6",
    AT: "Etc/GMT+4",
  };

  function formatUpdatedTime(iso, tzCode) {
    const d = new Date(iso);
    const tz = String(tzCode || "BC").toUpperCase();
    const timeZone = TZ_IANA[tz] || "Etc/GMT+7";
    const opts = { hour: "2-digit", minute: "2-digit", hour12: false, timeZone };
    const t = d.toLocaleTimeString([], opts);
    const label = tz === "ET" ? "ON" : tz;
    return `${t} ${label}`;
  }

  function formatUpdatedMinimal(iso, tzCode) {
    const d = new Date(iso);
    const now = new Date();
    const tz = String(tzCode || "BC").toUpperCase();
    const timeZone = TZ_IANA[tz] || "Etc/GMT+7";
    const dayKey = (dt) => dt.toLocaleDateString("en-CA", { timeZone });
    const isToday = dayKey(d) === dayKey(now);
    const time = formatUpdatedTime(iso, tz);
    if (isToday) return `Today @ ${time}`;
    const dateStr = d.toLocaleDateString([], { month: "short", day: "numeric", timeZone });
    return `${dateStr} @ ${time}`;
  }

  const LIVE_GAME_WINDOW_MS = 4 * 60 * 60 * 1000;
  const DEFAULT_TIME_BY_TZ = {
    BC: "4:00 PM BC",
    AB: "5:00 PM AB",
    PT: "3:00 PM PT",
    MT: "4:00 PM MT",
    CT: "5:00 PM CT",
    ET: "6:00 PM ET",
    AT: "7:00 PM AT",
  };
  const MENS_WJC_SCHEDULE = [
    {
      date: "2026-12-26",
      startIso: "2026-12-26T23:00:00Z",
      time: "4:00 PM BC",
      timeByTz: DEFAULT_TIME_BY_TZ,
      opponent: "Switzerland",
      label: "Sat, Dec 26 vs Switzerland",
    },
    {
      date: "2026-12-28",
      startIso: "2026-12-28T23:00:00Z",
      time: "4:00 PM BC",
      timeByTz: DEFAULT_TIME_BY_TZ,
      opponent: "Latvia",
      label: "Mon, Dec 28 vs Latvia",
    },
    {
      date: "2026-12-29",
      startIso: "2026-12-29T23:00:00Z",
      time: "4:00 PM BC",
      timeByTz: DEFAULT_TIME_BY_TZ,
      opponent: "Norway",
      label: "Tue, Dec 29 vs Norway",
    },
    {
      date: "2026-12-31",
      startIso: "2026-12-31T23:00:00Z",
      time: "4:00 PM BC",
      timeByTz: DEFAULT_TIME_BY_TZ,
      opponent: "Czechia",
      label: "Thu, Dec 31 vs Czechia",
      statsUrl: "https://www.hockey.com/world-juniors/2027/games/19",
    },
    {
      date: "2027-01-02",
      startIso: "2027-01-03T01:30:00Z",
      time: "6:30 PM BC",
      timeByTz: {
        BC: "6:30 PM BC",
        AB: "7:30 PM AB",
        PT: "5:30 PM PT",
        MT: "6:30 PM MT",
        CT: "7:30 PM CT",
        ET: "8:30 PM ET",
        AT: "9:30 PM AT",
      },
      opponent: "Slovakia",
      label: "Sat, Jan 2 vs Slovakia (QF)",
      round: "Quarterfinal",
      tournament: "MENS_WJC",
      statsUrl: "https://www.hockey.com/world-juniors/2027/games/25",
    },
  ];

  const WOMENS_U18_GAMES_URL =
    "https://www.iihf.com/tournaments/2027/iihf-u18-women-s-world-championship-2027/games";
  const WOMENS_U18_SCHEDULE = [
    {
      date: "2027-01-08",
      startIso: "2027-01-08T16:00:00Z",
      time: "9:00 AM BC",
      timeByTz: {
        BC: "9:00 AM BC",
        AB: "10:00 AM AB",
        PT: "8:00 AM PT",
        MT: "9:00 AM MT",
        CT: "10:00 AM CT",
        ET: "11:00 AM ET",
        AT: "12:00 PM AT",
      },
      opponent: "Hungary",
      label: "Fri, Jan 8 vs Hungary (W)",
      round: "Preliminary",
      tournament: "WOMENS_U18",
      statsUrl: WOMENS_U18_GAMES_URL,
    },
    {
      date: "2027-01-10",
      startIso: "2027-01-10T13:00:00Z",
      time: "6:00 AM BC",
      timeByTz: {
        BC: "6:00 AM BC",
        AB: "7:00 AM AB",
        PT: "5:00 AM PT",
        MT: "6:00 AM MT",
        CT: "7:00 AM CT",
        ET: "8:00 AM ET",
        AT: "9:00 AM AT",
      },
      opponent: "Slovakia",
      label: "Sun, Jan 10 vs Slovakia (W)",
      round: "Preliminary",
      tournament: "WOMENS_U18",
      statsUrl: WOMENS_U18_GAMES_URL,
    },
    {
      date: "2027-01-11",
      startIso: "2027-01-11T19:30:00Z",
      time: "12:30 PM BC",
      timeByTz: {
        BC: "12:30 PM BC",
        AB: "1:30 PM AB",
        PT: "11:30 AM PT",
        MT: "12:30 PM MT",
        CT: "1:30 PM CT",
        ET: "2:30 PM ET",
        AT: "3:30 PM AT",
      },
      opponent: "Czechia",
      label: "Mon, Jan 11 vs Czechia (W)",
      round: "Preliminary",
      tournament: "WOMENS_U18",
      statsUrl: WOMENS_U18_GAMES_URL,
    },
  ];

  function getSchedule(state) {
    const byKey = new Map();
    for (const g of [...MENS_WJC_SCHEDULE, ...WOMENS_U18_SCHEDULE]) {
      byKey.set(`${g.date}|${String(g.opponent || "").toLowerCase()}`, g);
    }
    if (Array.isArray(state?.upcomingGames)) {
      for (const g of state.upcomingGames) {
        if (!g || !g.date || !g.opponent) continue;
        byKey.set(`${g.date}|${String(g.opponent).toLowerCase()}`, g);
      }
    }
    return Array.from(byKey.values()).sort((a, b) =>
      String(a.startIso || a.date || "").localeCompare(String(b.startIso || b.date || ""))
    );
  }

  function getLiveGameEndMs(live) {
    if (!live || !live.startIso) return null;
    const startMs = Date.parse(live.startIso);
    if (Number.isNaN(startMs)) return null;
    return startMs + LIVE_GAME_WINDOW_MS;
  }

  function resolveNextGame(state) {
    const nowMs = Date.now();
    const cur = state?.nextGame;
    const curStartMs = parseNextGameTimestamp(cur);
    if (curStartMs !== null && curStartMs > nowMs) {
      return cur;
    }
    const upcoming = getSchedule(state).find((g) => {
      const s = Date.parse(g.startIso || "");
      return !Number.isNaN(s) && s > nowMs;
    });
    return upcoming || cur || null;
  }

  function resolveLiveGame(state) {
    const nowMs = Date.now();
    if (state?.liveGame && typeof state.liveGame === "object") {
      const endMs = getLiveGameEndMs(state.liveGame);
      if (endMs === null || nowMs <= endMs) {
        return state.liveGame;
      }
    }
    const schedLive = MENS_WJC_SCHEDULE.find((g) => {
      const s = Date.parse(g.startIso);
      return !Number.isNaN(s) && nowMs >= s && nowMs - s <= LIVE_GAME_WINDOW_MS;
    });
    if (schedLive) {
      return {
        date: schedLive.date,
        opponent: schedLive.opponent,
        label: `vs ${schedLive.opponent}`,
        startIso: schedLive.startIso,
        statsUrl: state?.statsSourceUrl || DEFAULT_STATS_URL,
      };
    }
    const ng = state?.nextGame;
    const startMs = parseNextGameTimestamp(ng);
    if (startMs !== null && nowMs >= startMs && nowMs - startMs <= LIVE_GAME_WINDOW_MS) {
      return {
        date: ng.date || "",
        opponent: ng.opponent || "",
        label: ng.opponent ? `vs ${ng.opponent}` : (ng.label || "Game in progress"),
        startIso: ng.startIso || null,
        statsUrl: state?.statsSourceUrl || DEFAULT_STATS_URL,
      };
    }
    return null;
  }

  function resolveLastGame(state) {
    // Check most recent logged game across all players (skaterGames / goalieGames)
    let latestLogged = null;
    for (const pl of state?.players || []) {
      for (const g of pl.stats?.skaterGames || []) {
        const d = String(g.date || "").trim();
        const opp = String(g.opponent || "").trim();
        if (!d || !opp) continue;
        if (!latestLogged || d > latestLogged.date) {
          latestLogged = { date: d, opponent: opp, label: `vs ${opp}` };
        }
      }
      for (const g of pl.stats?.goalieGames || []) {
        const d = String(g.date || "").trim();
        const opp = String(g.opponent || "").trim();
        if (!d || !opp) continue;
        if (!latestLogged || d > latestLogged.date) {
          latestLogged = { date: d, opponent: opp, label: `vs ${opp}` };
        }
      }
    }

    // If an expired liveGame exists and is at least as recent as latestLogged, prefer its metadata
    if (state?.liveGame && typeof state.liveGame === "object" && state.liveGame.date) {
      const lgDate = String(state.liveGame.date).trim();
      if (!latestLogged || lgDate >= latestLogged.date) {
        return {
          ...state.liveGame,
          label: state.liveGame.label || (state.liveGame.opponent ? `vs ${state.liveGame.opponent}` : "Last game"),
        };
      }
    }

    const pg = state?.prevGame;
    if (pg && typeof pg === "object" && pg.date) {
      const pgDate = String(pg.date).trim();
      if (!latestLogged || pgDate >= latestLogged.date) {
        return {
          date: pgDate,
          opponent: pg.opponent || "",
          label: pg.label || (pg.opponent ? `vs ${pg.opponent}` : "Last game"),
          goalsFor: pg.goalsFor,
          goalsAgainst: pg.goalsAgainst,
        };
      }
    }

    return latestLogged;
  }

  function computeLiveGameSummary(state, standings, playerMap) {
    const live = resolveLiveGame(state);
    const isLive = Boolean(live);
    const game = live || resolveLastGame(state);
    if (!game || typeof game !== "object") return null;

    const ownerNamesByPlayer = new Map();
    for (const row of standings || []) {
      for (const pick of row.picks || []) {
        const list = ownerNamesByPlayer.get(pick.resolvedActivePlayerId) || [];
        if (!list.includes(row.manager.name)) list.push(row.manager.name);
        ownerNamesByPlayer.set(pick.resolvedActivePlayerId, list);
      }
    }

    const livePlayerPts = new Map();
    const livePlayerInfo = new Map();

    const addPlayerStat = (pl, pts, shortLine, detailLine) => {
      if (!pl || pts <= 0) return;
      const prev = livePlayerInfo.get(pl.id);
      livePlayerPts.set(pl.id, (livePlayerPts.get(pl.id) || 0) + pts);
      livePlayerInfo.set(pl.id, {
        player: pl,
        pts: (prev?.pts || 0) + pts,
        shortLine,
        detailLine,
        owners: ownerNamesByPlayer.get(pl.id) || [],
      });
    };

    const formatSkaterLive = (pl, g, a) => {
      const gMult = pl.position === "D" ? 3 : 2;
      const pts = g * gMult + a;
      const shortParts = [];
      const mathParts = [];
      if (g > 0) {
        shortParts.push(`${g}G`);
        mathParts.push(`${g}G (${g * gMult})`);
      }
      if (a > 0) {
        shortParts.push(`${a}A`);
        mathParts.push(`${a}A (${a})`);
      }
      const shortLine = shortParts.join(" ");
      const detailLine = `${pl.name} (${pl.position}): ${mathParts.join(" + ")} = +${pts}`;
      return { pts, shortLine, detailLine };
    };

    const formatGoalieLive = (pl, st) => {
      const pts = goalieGamePts(st);
      const tag = st.isWin ? (st.isShootout ? "SO W" : "W") : "L";
      const score = typeof st.goalsFor === "number" && typeof st.goalsAgainst === "number"
        ? ` ${st.goalsFor}–${st.goalsAgainst}`
        : "";
      const shortLine = `${tag}${score}`;
      const detailLine = `${pl.name} (G): ${tag}${score} = +${pts}`;
      return { pts, shortLine, detailLine };
    };

    const rawPlayerStats = game.playerStats || game.players || null;
    if (rawPlayerStats && typeof rawPlayerStats === "object") {
      const entries = Array.isArray(rawPlayerStats)
        ? rawPlayerStats.map((item) => [item.playerId || item.id, item])
        : Object.entries(rawPlayerStats);
      for (const [pid, st] of entries) {
        const pl = playerMap.get(pid);
        if (!pl || !st || typeof st !== "object") continue;
        if (typeof st.points === "number" && Number.isFinite(st.points)) {
          const line = st.summary || `${st.points} pts`;
          addPlayerStat(pl, st.points, line, `${pl.name} (${pl.position}): ${line}`);
        } else if (pl.position === "G") {
          const { pts, shortLine, detailLine } = formatGoalieLive(pl, st);
          addPlayerStat(pl, pts, shortLine, detailLine);
        } else {
          const g = Number(st.goals || 0);
          const a = Number(st.assists || 0);
          const { pts, shortLine, detailLine } = formatSkaterLive(pl, g, a);
          addPlayerStat(pl, pts, shortLine, detailLine);
        }
      }
    } else if (game.date && game.opponent) {
      const targetDate = String(game.date).trim();
      const targetOpp = String(game.opponent).trim().toLowerCase();
      for (const pl of state.players || []) {
        if (pl.position === "G") {
          for (const g of pl.stats?.goalieGames || []) {
            if (String(g.date || "").trim() === targetDate && String(g.opponent || "").trim().toLowerCase() === targetOpp) {
              const { pts, shortLine, detailLine } = formatGoalieLive(pl, g);
              addPlayerStat(pl, pts, shortLine, detailLine);
            }
          }
        } else {
          for (const g of pl.stats?.skaterGames || []) {
            if (String(g.date || "").trim() === targetDate && String(g.opponent || "").trim().toLowerCase() === targetOpp) {
              const { pts, shortLine, detailLine } = formatSkaterLive(pl, Number(g.goals || 0), Number(g.assists || 0));
              addPlayerStat(pl, pts, shortLine, detailLine);
            }
          }
        }
      }
    }

    const playerRows = Array.from(livePlayerInfo.values()).sort(
      (a, b) => b.pts - a.pts || a.player.name.localeCompare(b.player.name)
    );

    const directTeamPts = game.pointsByTeam || game.teamPoints || null;
    const teamRows = [];
    for (const row of standings || []) {
      let pts = 0;
      const scorers = [];
      if (directTeamPts && typeof directTeamPts === "object" && row.manager.id in directTeamPts) {
        pts = Number(directTeamPts[row.manager.id] || 0);
      } else {
        for (const pick of row.picks || []) {
          const info = livePlayerInfo.get(pick.resolvedActivePlayerId);
          if (info && info.pts > 0) {
            pts += info.pts;
            scorers.push(info.detailLine);
          }
        }
      }
      if (pts > 0) {
        teamRows.push({
          manager: row.manager,
          pts,
          scorers,
        });
      }
    }

    teamRows.sort((a, b) => b.pts - a.pts || a.manager.draftSlot - b.manager.draftSlot);

    const metaParts = [];
    if (game.label) metaParts.push(String(game.label));
    else if (game.opponent) metaParts.push(`vs ${game.opponent}`);
    if (game.date) metaParts.push(String(game.date));
    if (game.score) metaParts.push(String(game.score));
    else if (typeof game.goalsFor === "number" && typeof game.goalsAgainst === "number" && !String(game.label || "").includes("–")) {
      metaParts.push(`${game.goalsFor}–${game.goalsAgainst}`);
    }
    if (isLive && game.period) metaParts.push(String(game.period));
    if (isLive && game.clock) metaParts.push(String(game.clock));

    const statsUrl = String(game.statsUrl || state?.statsSourceUrl || DEFAULT_STATS_URL).trim() || DEFAULT_STATS_URL;
    const endMs = isLive ? getLiveGameEndMs(game) : null;

    const hasScore = typeof game.goalsFor === "number" && typeof game.goalsAgainst === "number";
    const goalDiff = hasScore ? game.goalsFor - game.goalsAgainst : null;
    const tentativeGoaliePts = goalDiff !== null && goalDiff > 0 ? Math.min(3, goalDiff) : 0;
    const goaliePlayer = game.goaliePlayerId ? playerMap.get(game.goaliePlayerId) : null;
    const goalieName = game.goalieName || goaliePlayer?.name || "";
    const goalieToi = game.goalieToi || "";

    return {
      isLive,
      endMs,
      title: metaParts.join(" · ") || (isLive ? "Game in progress" : "Last game"),
      goalDiff,
      tentativeGoaliePts,
      goalieName,
      goalieToi,
      statsUrl,
      playerRows,
      teamRows,
    };
  }

  function formatShortUrl(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "");
      const path = u.pathname.length > 34 ? `${u.pathname.slice(0, 31)}…` : u.pathname;
      return `${host}${path}`;
    } catch {
      return url.length > 48 ? `${url.slice(0, 45)}…` : url;
    }
  }

  function renderLivePointsBox(state, standings, playerMap, theme) {
    const summary = computeLiveGameSummary(state, standings, playerMap);
    if (!summary) return "";
    const isMin = theme === "minimalist";
    const isLive = summary.isLive;
    const tipAttrName = isMin ? "data-tip" : "title";

    const playersHtml = summary.playerRows.length > 0
      ? summary.playerRows.map((p) => {
          const ownerLine = p.owners.length > 0 ? `Owned by: ${p.owners.join(", ")}` : "Unowned";
          const tip = `${p.detailLine}\n${ownerLine}`;
          return `
            <div class="${isMin ? "min-live-player-chip" : "live-pts-player-chip"}" ${tipAttrName}="${esc(tip)}">
              <span class="${isMin ? "min-live-pname" : "live-pts-pname"}">${esc(p.player.name)}</span>
              <span class="${isMin ? "min-live-pstat" : "live-pts-pstat"} mono">${esc(p.shortLine)}</span>
              <span class="${isMin ? "min-live-val" : "live-pts-val"} mono">+${p.pts}</span>
            </div>
          `;
        }).join("")
      : "";

    const teamsHtml = summary.teamRows.length > 0
      ? summary.teamRows.map((t) => {
          const tip = t.scorers.length > 0
            ? `${t.manager.name} (+${t.pts} pts)\n${t.scorers.map((s) => `• ${s}`).join("\n")}`
            : `${t.manager.name}: +${t.pts} pts`;
          return `
            <div class="${isMin ? "min-live-chip" : "live-pts-chip"}" ${tipAttrName}="${esc(tip)}">
              <span class="${isMin ? "min-live-team" : "live-pts-team"}">${esc(t.manager.name)}</span>
              <span class="${isMin ? "min-live-val" : "live-pts-val"} mono">+${t.pts}</span>
            </div>
          `;
        }).join("")
      : `<span class="${isMin ? "min-live-empty" : "live-pts-empty"}">${isLive ? "No pool points yet" : "No pool points recorded"}</span>`;

    const refreshText = ui.livePollingPaused
      ? "Auto paused"
      : ui.syncing
        ? "Syncing…"
        : ui.nextPollAtMs
          ? formatRefreshCountdown(ui.nextPollAtMs - Date.now())
          : "Auto 60s";

    const isCustomUrl = summary.statsUrl !== DEFAULT_STATS_URL;
    const sourceRowHtml = ui.editingStatsUrl && !IS_STATIC
      ? `
        <form class="live-url-form" data-live-url-form="1">
          <input
            type="url"
            name="statsUrl"
            class="live-url-input mono"
            placeholder="Stats URL: https://..."
            aria-label="Stats source URL"
            value="${esc(ui.statsUrlDraft || summary.statsUrl)}"
            required
          />
          <input
            type="url"
            name="corsProxyUrl"
            class="live-url-input mono"
            placeholder="CORS proxy URL (optional, e.g. https://your-worker.workers.dev)"
            aria-label="CORS proxy URL"
            value="${esc(ui.corsProxyDraft)}"
          />
          <button type="submit" class="live-url-btn is-primary">Save</button>
          ${isCustomUrl || ui.state?.corsProxyUrl ? `<button type="button" class="live-url-btn" data-live-url-reset="1">Reset</button>` : ""}
          <button type="button" class="live-url-btn" data-live-url-cancel="1">Cancel</button>
        </form>
      `
      : `
        <div class="${isMin ? "min-live-source" : "live-pts-source"}">
          <span>Source:</span>
          <a href="${esc(summary.statsUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(summary.statsUrl)}">${esc(formatShortUrl(summary.statsUrl))}</a>
          ${(isLive || !IS_STATIC) ? `
            <span class="live-poll-controls">
              ${isLive ? `
                <span id="live-refresh-countdown" class="live-poll-status mono">${esc(refreshText)}</span>
                <button type="button" class="live-url-edit-btn is-accent" data-live-refresh-now="1"${ui.syncing ? " disabled" : ""}>${ui.syncing ? "Syncing…" : "Refresh now"}</button>
                <button type="button" class="live-url-edit-btn" data-live-poll-toggle="1">${ui.livePollingPaused ? "Resume" : "Pause"}</button>
              ` : ""}
              ${IS_STATIC ? "" : `<button type="button" class="live-url-edit-btn" data-live-url-edit="1" data-current-url="${esc(summary.statsUrl)}">Edit URL</button>`}
            </span>
          ` : ""}
        </div>
      `;

    const subText = isLive
      ? (summary.endMs !== null
          ? `<span id="live-game-left" class="${isMin ? "min-live-sub" : "live-pts-sub"} mono">${esc(formatTimeLeft(summary.endMs - Date.now()))}</span>`
          : `<span class="${isMin ? "min-live-sub" : "live-pts-sub"}">Points in progress</span>`)
      : `<span class="${isMin ? "min-live-sub" : "live-pts-sub"}">Last game summary</span>`;

    const boxCls = `${isMin ? "min-live-panel" : "live-pts-box"}${isLive ? "" : " is-last-game"}`;
    const badgeCls = `${isMin ? "min-live-badge" : "live-pts-badge"}${isLive ? "" : " is-last-game"}`;
    const goalieGdBits = [];
    if (summary.goalieName) {
      goalieGdBits.push(`${isLive ? "In net" : "Goalie"}: ${summary.goalieName}${summary.goalieToi ? ` (${summary.goalieToi})` : ""}`);
    }
    if (summary.goalDiff !== null) {
      const gdLabel = summary.goalDiff > 0 ? `+${summary.goalDiff}` : String(summary.goalDiff);
      const bonus = summary.tentativeGoaliePts > 0
        ? (isLive ? ` (tent. +${summary.tentativeGoaliePts} pts)` : ` → +${summary.tentativeGoaliePts} pts`)
        : "";
      goalieGdBits.push(`GD ${gdLabel}${bonus}`);
    }
    const goalieGdHtml = goalieGdBits.length > 0
      ? `<div class="live-goalie-gd mono${summary.goalDiff > 0 ? " is-pos" : summary.goalDiff < 0 ? " is-neg" : ""}">${esc(goalieGdBits.join(" · "))}</div>`
      : "";

    return `
      <section class="${boxCls}" aria-label="${isLive ? "Points in progress" : "Last game summary"}">
        <div class="${isMin ? "min-live-panel-head" : "live-pts-head"}">
          <span class="${badgeCls}">${isLive ? "LIVE" : "LAST GAME"}</span>
          <span class="${isMin ? "min-live-title" : "live-pts-title"}">${esc(summary.title)}</span>
          ${subText}
        </div>
        ${goalieGdHtml}
        ${playersHtml ? `<div class="${isMin ? "min-live-row" : "live-pts-row"}">${playersHtml}</div>` : ""}
        <div class="${isMin ? "min-live-chips" : "live-pts-chips"}">
          ${teamsHtml}
        </div>
        ${sourceRowHtml}
        ${isLive && ui.livePollNote ? `<div class="live-poll-note">${esc(ui.livePollNote)}</div>` : ""}
      </section>
    `;
  }

  async function saveStatsSourceUrl(nextUrl, nextProxyUrl = undefined) {
    try {
      const res = await fetch("/api/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "updateStatsSourceUrl", url: nextUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        ui.notice = { type: "error", text: data.detail || "Could not update stats URL." };
        render();
        return;
      }
      let finalState = data;
      if (nextProxyUrl !== undefined) {
        const pRes = await fetch("/api/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "updateCorsProxyUrl", url: nextProxyUrl }),
        });
        const pData = await pRes.json();
        if (!pRes.ok) {
          ui.notice = { type: "error", text: pData.detail || "Could not update CORS proxy URL." };
          ui.state = data;
          render();
          return;
        }
        finalState = pData;
      }
      ui.state = finalState;
      ui.editingStatsUrl = false;
      ui.statsUrlDraft = "";
      ui.corsProxyDraft = "";
      ui.notice = {
        type: "success",
        text: nextUrl ? `Updated live stats source URL to ${nextUrl}` : "Reset live stats and CORS proxy URLs to default.",
      };
      render();
    } catch {
      ui.notice = { type: "error", text: "Failed to contact local API." };
      render();
    }
  }

  function bindLiveUrlEvents(root) {
    root.querySelectorAll("[data-live-refresh-now]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!ui.syncing) pollLiveStatsNow();
      });
    });
    root.querySelectorAll("[data-live-sync-now]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!ui.syncing) syncStats();
      });
    });
    root.querySelectorAll("[data-live-poll-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.livePollingPaused = !ui.livePollingPaused;
        ui.nextPollAtMs = ui.livePollingPaused ? null : Date.now() + LIVE_POLL_INTERVAL_MS;
        render();
      });
    });
    root.querySelectorAll("[data-live-url-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.editingStatsUrl = true;
        ui.statsUrlDraft = btn.getAttribute("data-current-url") || DEFAULT_STATS_URL;
        ui.corsProxyDraft = String(ui.state?.corsProxyUrl || "");
        render();
        root.querySelector(".live-url-input")?.focus();
      });
    });
    root.querySelectorAll("[data-live-url-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.editingStatsUrl = false;
        ui.statsUrlDraft = "";
        ui.corsProxyDraft = "";
        render();
      });
    });
    root.querySelectorAll("[data-live-url-reset]").forEach((btn) => {
      btn.addEventListener("click", () => saveStatsSourceUrl("", ""));
    });
    root.querySelectorAll("[data-live-url-form]").forEach((form) => {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const input = form.querySelector('input[name="statsUrl"]');
        const proxyInput = form.querySelector('input[name="corsProxyUrl"]');
        const val = String(input?.value || "").trim();
        const proxyVal = String(proxyInput?.value || "").trim();
        if (!val.startsWith("http://") && !val.startsWith("https://")) {
          ui.notice = { type: "error", text: "Stats URL must start with http:// or https://." };
          render();
          return;
        }
        if (proxyVal && !proxyVal.startsWith("http://") && !proxyVal.startsWith("https://")) {
          ui.notice = { type: "error", text: "CORS proxy URL must start with http:// or https://." };
          render();
          return;
        }
        saveStatsSourceUrl(val, proxyVal);
      });
    });
  }

  function renderMinimalist(root, state, standings, playerMap) {
    const seasonTitle = String(state.season || "2026–27").replace(/[–-]/g, " 20").replace(/\s+/g, " ");
    const customName = String(state.poolName || "").trim();
    const displayTitle = customName || (state.season === "2026–27" ? "2026 2027" : seasonTitle);
    const liveBoxHtml = renderLivePointsBox(state, standings, playerMap, "minimalist");
    const prevGame = resolveLastGame(state) || state.prevGame;
    const prevLabel = prevGame?.label
      ? `Previous game: ${esc(prevGame.label)}`
      : "Previous game: —";
    const currentTz = activeTz(state);
    const nextGame = resolveNextGame(state);
    const nextTimes = formatNextGameTimes(nextGame, currentTz);
    const nextLabel = nextGame?.label
      ? `Next game: ${esc(nextGame.label)}${nextTimes.inline ? ` · ${esc(nextTimes.inline)}` : ""}`
      : "Next game: TBD";

    const totalSlots = state.managers.length * Number(state.totalRounds || 6);
    const mappedSubsCount = Object.values(state.cardMappings || {}).filter((cm) => !cm.isReturning).length;
    const poolTip = `${state.season || "2026–27"} Season\n${state.picks.length}/${totalSlots} drafted · ${mappedSubsCount} subst card${mappedSubsCount === 1 ? "" : "s"} mapped`;
    const leaderPts = standings.length > 0 ? standings[0].totalPts : 0;
    const nextGameTip = nextTimes.tip;
    const prevGameTip = prevGame?.date
      ? `${prevGame.date} vs ${prevGame.opponent || "—"}`
      : "";

    root.innerHTML = `
      <div class="min-shell">
        <header class="min-head">
          <div class="min-logo-col">
            <button id="btn-theme-toggle-min" type="button" class="min-theme-toggle" aria-label="Switch to Modern view" data-tip="Switch to Modern (detailed) view">
              <img src="${LEAF_ICON_SRC}" alt="Team Canada" />
            </button>
          </div>
          <div class="min-title-wrap">
            <h1 class="min-pool-name" data-tip="${esc(poolTip)}">${esc(displayTitle)}</h1>
            <div class="min-head-controls">
              <span class="min-control-group">
                TZ:
                <button type="button" class="min-name-toggle ${currentTz === "BC" ? "is-active" : ""}" data-tz-select="BC" data-tip="BC Time (PDT, UTC−7)">BC</button>
                /
                <button type="button" class="min-name-toggle ${currentTz === "AB" ? "is-active" : ""}" data-tz-select="AB" data-tip="Alberta Time (MDT, UTC−6)">AB</button>
                /
                <button type="button" class="min-name-toggle ${currentTz === "ET" ? "is-active" : ""}" data-tz-select="ET" data-tip="Ontario Time (EST, UTC−5)">ON</button>
              </span>
              <span class="min-control-group">
                Names:
                <button type="button" class="min-name-toggle ${ui.primaryName === "REPLACEMENT" ? "is-active" : ""}" data-min-name-display="REPLACEMENT" data-tip="Show active player big, Card: underneath">Player</button>
                /
                <button type="button" class="min-name-toggle ${ui.primaryName === "CARD" ? "is-active" : ""}" data-min-name-display="CARD" data-tip="Show hockey card big, Subst: underneath">Card</button>
              </span>
            </div>
          </div>
          <div class="min-live-box"></div>
        </header>

        ${liveBoxHtml}

        <div class="min-standings">
          ${standings.map((row, idx) => {
            const roster = row.picks
              .map((pk) => ({ pick: pk, player: playerMap.get(pk.resolvedActivePlayerId) }))
              .filter((item) => Boolean(item.player))
              .sort((a, b) => playerPoints(b.player) - playerPoints(a.player) || a.player.name.localeCompare(b.player.name));
            const isLeader = idx === 0 && row.totalPts > 0;
            const gap = leaderPts - row.totalPts;
            const rankLine = isLeader
              ? (standings[1] ? `Leading by ${row.totalPts - standings[1].totalPts} pt${row.totalPts - standings[1].totalPts === 1 ? "" : "s"}` : "Current leader")
              : `${gap} pt${gap === 1 ? "" : "s"} behind leader`;
            const teamTip = [
              `Draft #${row.manager.draftSlot} (LY #${row.manager.lastYearRank})`,
              `Men's: ${row.mensPts} pts · Women's: ${row.womensPts} pts`,
              `F: ${row.fPts} · D: ${row.dPts} · G: ${row.gPts}`,
            ].join("\n");
            const totalTip = `Rank #${idx + 1} of ${standings.length}\n${rankLine}\n${row.picks.length}/${Number(state.totalRounds || 6)} players`;
            return `
              <section class="min-standing">
                <div class="min-card-head">
                  <div class="min-card-head-left">
                    <span class="min-rank-circle ${isLeader ? "is-leader" : ""}" data-tip="${esc(totalTip)}">${idx + 1}</span>
                    <div class="min-card-title-wrap">
                      <div class="min-team-name" data-tip="${esc(teamTip)}">${esc(row.manager.name)}</div>
                      <div class="min-team-meta">${row.picks.length}/${Number(state.totalRounds || 6)} cards · M: ${row.mensPts} · W: ${row.womensPts}</div>
                    </div>
                  </div>
                  <div class="min-card-total" data-tip="${esc(totalTip)}">
                    <span class="min-card-pts">${row.totalPts}</span>
                    <span class="min-card-pts-label">pts</span>
                  </div>
                </div>
                <div class="min-standing-body">
                  <table class="min-table">
                    <thead>
                      <tr>
                        <th class="min-col-player">Player</th>
                        <th class="num" data-tip="Goals (F: 2 pts · D: 3 pts)">G</th>
                        <th class="num" data-tip="Assists (1 pt each)">A</th>
                        <th class="num min-col-pts" data-tip="Total Pool Points (G: Win GD, max +3)">P</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${roster.length === 0
                        ? `<tr><td colspan="4" class="min-empty-row">No players drafted</td></tr>`
                        : roster.map(({ pick, player: pl }) => {
                            const pts = playerPoints(pl);
                            const lg = lastGameInfo(pl);
                            const histInline = playerHistoryText(pl, " · ");
                            const histTip = playerHistoryText(pl, "\n");
                            const tourneyTag = pl.tournament === "MENS_WJC" ? "M" : "W";
                            const tourneyFull = pl.tournament === "MENS_WJC" ? "Men's WJC" : "Women's U18";
                            const hasInj = Boolean(pl.injuryStatus);
                            const injTitle = [pl.injuryStatus, pl.injuryNote].filter(Boolean).join(": ");
                            const isSub = pick.cardPlayerName && pick.cardPlayerName.toLowerCase() !== pl.name.toLowerCase();
                            const showCardBig = ui.primaryName === "CARD";
                            const displayName = showCardBig && pick.cardPlayerName ? pick.cardPlayerName : pl.name;
                            const subNameHtml = isSub
                              ? `<div class="min-sub-name">${showCardBig ? `Subst: ${esc(pl.name)}` : `Card: ${esc(pick.cardPlayerName)}`}</div>`
                              : "";
                            const nameTip = isSub
                              ? `${tourneyFull} · ${pl.position}\nCard: ${pick.cardPlayerName}\nSubst: ${pl.name}`
                              : `${tourneyFull} · ${pl.position}\nReturning card`;
                            const womenRowCls = pl.tournament === "WOMENS_U18" ? "bal-row-women" : "";
                            const leafIcons = lg.pts > 0
                              ? `<span class="min-last-leaves" role="button" tabindex="0" data-tip="${esc(lg.text)}" aria-label="${esc(lg.text)}">
                                  <span class="min-last-pts mono">(+${lg.pts})</span>
                                 </span>`
                              : "";
                            if (pl.position === "G") {
                              const gs = goalieSummary(pl.stats.goalieGames);
                              return `
                                <tr class="${womenRowCls}" data-min-row="${esc(pl.id)}">
                                  <td class="min-player-cell">
                                    <span class="min-pname" data-toggle-meta="${esc(pl.id)}" data-tip="${esc(nameTip)}">${esc(displayName)}</span>
                                    <span class="min-meta">${tourneyTag} G${lg.toi ? ` ${esc(lg.toi)}` : ""}</span>
                                    ${hasInj ? `<span class="min-inj" data-tip="${esc(injTitle)}" aria-label="${esc(injTitle)}">+</span><span class="min-inj-text">${esc(injTitle)}</span>` : ""}
                                    ${leafIcons}
                                    ${subNameHtml}
                                    <div class="min-hist-text">${esc(histInline)}</div>
                                  </td>
                                  <td class="min-goalie-rec" colspan="2" data-tip="${esc(histTip)}" data-toggle-hist="${esc(pl.id)}">${gs.wins}W–${gs.losses}L</td>
                                  <td class="num min-pts-cell" data-tip="${esc(histTip)}" data-toggle-hist="${esc(pl.id)}">${pts}</td>
                                </tr>
                              `;
                            }
                            const gMult = pl.position === "D" ? 3 : 2;
                            const gTip = `${pl.position === "D" ? "Defense" : "Forward"}: ${gMult} pts/goal\n${pl.stats.goals}G = ${pl.stats.goals * gMult} pts`;
                            const aTip = `Assists: 1 pt each\n${pl.stats.assists}A = ${pl.stats.assists} pts`;
                            return `
                              <tr class="${womenRowCls}" data-min-row="${esc(pl.id)}">
                                <td class="min-player-cell">
                                  <span class="min-pname" data-toggle-meta="${esc(pl.id)}" data-tip="${esc(nameTip)}">${esc(displayName)}</span>
                                  <span class="min-meta">${tourneyTag} ${esc(pl.position)}${lg.toi ? ` ${esc(lg.toi)}` : ""}</span>
                                  ${hasInj ? `<span class="min-inj" data-tip="${esc(injTitle)}" aria-label="${esc(injTitle)}">+</span><span class="min-inj-text">${esc(injTitle)}</span>` : ""}
                                  ${leafIcons}
                                  ${subNameHtml}
                                  <div class="min-hist-text">${esc(histInline)}</div>
                                </td>
                                <td class="num" data-tip="${esc(gTip)}">${pl.stats.goals}</td>
                                <td class="num" data-tip="${esc(aTip)}">${pl.stats.assists}</td>
                                <td class="num min-pts-cell" data-tip="${esc(histTip)}" data-toggle-hist="${esc(pl.id)}">${pts}</td>
                              </tr>
                            `;
                          }).join("")
                      }
                    </tbody>
                  </table>
                </div>
              </section>
            `;
          }).join("")}
        </div>

        <footer class="min-updated">
          ${IS_STATIC ? `
            <span class="min-updated-line">
              <span class="min-status-icon" aria-hidden="true">↻</span>Statistics updated: ${esc(formatUpdatedMinimal(state.lastUpdated, currentTz))}
            </span>
          ` : `
            <span class="min-updated-line">
              <span id="min-status-refresh" class="min-status-click" role="button" tabindex="0">
                <span class="min-status-icon" aria-hidden="true">↻</span>Statistics updated: ${esc(formatUpdatedMinimal(state.lastUpdated, currentTz))}${ui.syncing ? `<span class="min-note">· checking for new scores…</span>` : ""}
              </span>
              <button type="button" class="live-url-edit-btn is-accent" data-live-sync-now="1"${ui.syncing ? " disabled" : ""}>${ui.syncing ? "Syncing…" : "Update Stats"}</button>
            </span>
          `}
          <span class="min-updated-line"${prevGameTip ? ` data-tip="${esc(prevGameTip)}"` : ""}>
            <span class="min-status-icon" aria-hidden="true">←</span>${prevLabel}
          </span>
          <span class="min-updated-line"${nextGameTip ? ` data-tip="${esc(nextGameTip)}"` : ""}>
            <span class="min-status-icon" aria-hidden="true">→</span>${nextLabel}
          </span>
        </footer>
        <div id="min-tooltip" class="min-tooltip" role="tooltip" aria-hidden="true"></div>
      </div>
    `;

    // Bind Minimalist hidden interactions
    const toggleBtn = document.getElementById("btn-theme-toggle-min");
    toggleBtn?.addEventListener("click", toggleTheme);

    const tipEl = document.getElementById("min-tooltip");
    let activeTipTarget = null;
    const isMobileViewport = () => window.innerWidth <= 600;
    const showTip = (target, forceMobile = false) => {
      if (!tipEl) return;
      if (!forceMobile && isMobileViewport()) return;
      const msg = target.getAttribute("data-tip");
      if (!msg) return;
      activeTipTarget = target;
      tipEl.textContent = msg;
      tipEl.classList.add("is-visible");
      tipEl.setAttribute("aria-hidden", "false");
      const rect = target.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = rect.top - tipRect.height - 6;
      if (top < 8) top = rect.bottom + 6;
      if (top + tipRect.height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - tipRect.height - 8);
      }
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };
    const hideTip = () => {
      if (!tipEl) return;
      activeTipTarget = null;
      tipEl.classList.remove("is-visible");
      tipEl.setAttribute("aria-hidden", "true");
    };
    tipEl?.addEventListener("click", (e) => {
      e.stopPropagation();
      hideTip();
    });
    root.querySelectorAll("[data-tip]").forEach((el) => {
      el.addEventListener("mouseenter", () => showTip(el));
      el.addEventListener("mouseleave", () => {
        if (!isMobileViewport()) hideTip();
      });
      el.addEventListener("focus", () => showTip(el));
      el.addEventListener("blur", () => {
        if (!isMobileViewport()) hideTip();
      });
      // On mobile, tapping any object with mouseover text (except URL links and action buttons)
      // pops up the tiny tooltip window and tapping again dismisses it.
      if (el.tagName !== "A" && el.tagName !== "BUTTON") {
        el.addEventListener("click", (e) => {
          if (!isMobileViewport()) return;
          e.stopPropagation();
          if (activeTipTarget === el && tipEl?.classList.contains("is-visible")) {
            hideTip();
          } else {
            showTip(el, true);
          }
        });
      }
    });
    if (window._minTipDocHandler) {
      document.removeEventListener("click", window._minTipDocHandler);
    }
    window._minTipDocHandler = (e) => {
      if (!tipEl || !tipEl.classList.contains("is-visible")) return;
      if (e.target && (e.target.closest?.("#min-tooltip") || e.target.closest?.("[data-tip]"))) return;
      hideTip();
    };
    document.addEventListener("click", window._minTipDocHandler);

    document.getElementById("min-status-refresh")?.addEventListener("click", () => {
      if (!ui.syncing) syncStats();
    });
    document.getElementById("min-status-refresh")?.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && !ui.syncing) {
        e.preventDefault();
        syncStats();
      }
    });

    root.querySelectorAll("[data-min-name-display]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-min-name-display") === "CARD" ? "CARD" : "REPLACEMENT";
        ui.primaryName = mode;
        try {
          window.localStorage.setItem(NAME_DISPLAY_KEY, mode);
        } catch {
          /* ignore storage errors */
        }
        render();
      });
    });
    root.querySelectorAll("[data-tz-select]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tz = String(btn.getAttribute("data-tz-select") || "BC").toUpperCase();
        if (!VALID_VIEW_TZS.includes(tz)) return;
        ui.selectedTz = tz;
        try {
          window.localStorage.setItem(TZ_KEY, tz);
        } catch {
          /* ignore storage errors */
        }
        render();
      });
    });
    bindLiveUrlEvents(root);
  }

  function render() {
    const root = document.getElementById("app");
    const state = ui.state;
    if (!state) return;

    const playerMap = new Map(state.players.map((p) => [p.id, p]));
    const managerMap = new Map(state.managers.map((m) => [m.id, m.name]));

    const playerOwners = new Map();
    for (const pick of state.picks) {
      const mName = managerMap.get(pick.managerId) || pick.managerId;
      const list = playerOwners.get(pick.resolvedActivePlayerId) || [];
      list.push(mName);
      playerOwners.set(pick.resolvedActivePlayerId, list);
    }

    const standings = state.managers
      .map((manager) => {
        const picks = state.picks.filter((p) => p.managerId === manager.id);
        let totalPts = 0, mensPts = 0, womensPts = 0, fPts = 0, dPts = 0, gPts = 0;
        for (const pick of picks) {
          const pl = playerMap.get(pick.resolvedActivePlayerId);
          if (!pl) continue;
          const pts = playerPoints(pl);
          totalPts += pts;
          if (pl.tournament === "MENS_WJC") mensPts += pts;
          else womensPts += pts;
          if (pl.position === "F") fPts += pts;
          else if (pl.position === "D") dPts += pts;
          else gPts += pts;
        }
        return { manager, picks, totalPts, mensPts, womensPts, fPts, dPts, gPts };
      })
      .sort((a, b) => b.totalPts - a.totalPts || a.manager.draftSlot - b.manager.draftSlot);

    if (ui.theme === "minimalist") {
      renderMinimalist(root, state, standings, playerMap);
      return;
    }

    const totalPicksNeeded = state.managers.length * state.totalRounds;
    const mappingCount = Object.values(state.cardMappings).filter((m) => !m.isReturning).length;

    let topPlayer = null;
    let topPts = -1;
    for (const p of state.players) {
      const pts = playerPoints(p);
      if (pts > topPts) {
        topPts = pts;
        topPlayer = p;
      }
    }

    const q = ui.searchQuery.trim().toLowerCase();
    const filteredPlayers = state.players
      .filter((p) => {
        if (ui.tourneyFilter !== "ALL" && p.tournament !== ui.tourneyFilter) return false;
        if (ui.posFilter !== "ALL" && p.position !== ui.posFilter) return false;
        if (q && !p.name.toLowerCase().includes(q) && !p.club.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (ui.sortBy === "points") {
          const diff = playerPoints(b) - playerPoints(a);
          return diff !== 0 ? diff : (a.preRank?.rank ?? 99) - (b.preRank?.rank ?? 99);
        }
        if (ui.sortBy === "preRank") {
          if (a.tournament !== b.tournament) return a.tournament === "MENS_WJC" ? -1 : 1;
          return (a.preRank?.rank ?? 99) - (b.preRank?.rank ?? 99);
        }
        return a.name.localeCompare(b.name);
      });

    const mensCount = state.players.filter((p) => p.tournament === "MENS_WJC").length;
    const womensCount = state.players.filter((p) => p.tournament === "WOMENS_U18").length;
    const updatedStr = formatUpdatedTime(state.lastUpdated, activeTz(state));

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Pool Standings &amp; Player Stats</h1>
          <p class="page-subtitle">Team Canada combined pool · 2027 Men's World Juniors &amp; 2027 Women's U18 World Championship</p>
        </div>
        ${IS_STATIC ? "" : `
          <div class="header-actions">
            <button id="btn-sync-stats" class="btn btn-secondary" ${ui.syncing ? "disabled" : ""}>
              ${ui.syncing ? "Syncing..." : "Refresh Men's WJC Stats"}
            </button>
            <a id="btn-goto-draft" href="/draft" class="btn btn-primary">
              ${state.picks.length < totalPicksNeeded ? `Continue Draft (${state.picks.length}/${totalPicksNeeded})` : "Draft & Config"}
            </a>
          </div>
        `}
      </div>

      ${ui.notice ? `
        <div class="banner banner-${ui.notice.type}">
          <span>${esc(ui.notice.text)}</span>
          <button id="btn-dismiss-notice" class="btn btn-ghost btn-sm">Dismiss</button>
        </div>
      ` : ""}

      ${state.picks.length === 0 ? `
        <div class="banner banner-info">
          <span><strong>Ready for draft night:</strong> Both 2027 Team Canada rosters and Boxing Day Men's WJC stats are pre-seeded. Head to <strong>Draft &amp; Config</strong> to enter last year's standings and draw packs.</span>
          <a href="/draft" class="btn btn-primary btn-sm">Open Draft &amp; Config</a>
        </div>
      ` : ""}

      ${renderLivePointsBox(state, standings, playerMap, "modern")}

      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Pool Leader</div>
          <div class="kpi-value">${state.picks.length > 0 ? esc(standings[0].manager.name) : "TBD"}</div>
          <div class="kpi-sub mono">${state.picks.length > 0 ? `${standings[0].totalPts} pts (${standings[0].picks.length}/${state.totalRounds} cards)` : "Draft not started yet"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Puck Drop</div>
          <div id="kpi-countdown-val" class="kpi-value mono">${(() => {
            const targetMs = parseNextGameTimestamp(resolveNextGame(state));
            return targetMs === null ? "TBD" : esc(formatCountdown(targetMs - Date.now()));
          })()}</div>
          <div id="kpi-countdown-sub" class="kpi-sub">${(() => {
            const ng = resolveNextGame(state);
            const targetMs = parseNextGameTimestamp(ng);
            const opp = ng?.opponent ? `vs ${esc(ng.opponent)}` : "Next game";
            if (targetMs === null) return "Schedule not set";
            return targetMs - Date.now() > 0 ? `Until puck drop ${opp}` : `Puck dropped ${opp}`;
          })()}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Top Fantasy Performer</div>
          <div class="kpi-value">${topPlayer ? esc(topPlayer.name) : "—"}</div>
          <div class="kpi-sub mono">${topPlayer ? `${topPts} pts · ${esc(statLine(topPlayer))}` : "No stats yet"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Next Game</div>
          <div class="kpi-value" style="font-size:18px;line-height:1.25">${esc(resolveNextGame(state)?.label || resolveNextGame(state)?.date || "TBD")}</div>
          <div class="kpi-sub mono"${(() => {
            const nt = formatNextGameTimes(resolveNextGame(state), activeTz(state));
            const titleAttr = nt.tip ? ` title="${esc(nt.tip)}"` : "";
            return `${titleAttr}>${nt.inline ? `${esc(nt.inline)} · Updated ${esc(updatedStr)}` : `Updated ${esc(updatedStr)}`}`;
          })()}</div>
        </div>
      </section>

      <section class="surface">
        <div class="surface-header" style="flex-wrap:wrap;gap:12px">
          <div>
            <h2 class="surface-title">Pool Standings (8 Teams)</h2>
            <div class="surface-meta">Individual players and live stats for every team (sorted by points)</div>
          </div>
          <div style="display:inline-flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="display:inline-flex;align-items:center;gap:6px">
              <span style="font-size:12px;font-weight:700;color:var(--ink-secondary)">TZ:</span>
              <div class="segmented">
                ${(() => {
                  const curTz = activeTz(state);
                  return [
                    ["BC", "BC", "BC Time (PDT, UTC−7)"],
                    ["AB", "AB", "Alberta Time (MDT, UTC−6)"],
                    ["ET", "ON", "Ontario Time (EST, UTC−5)"],
                  ]
                    .map(([code, label, tip]) => `<button type="button" data-tz-select="${code}" title="${tip}" class="${curTz === code ? "active" : ""}">${label}</button>`)
                    .join("");
                })()}
              </div>
            </div>
            <div style="display:inline-flex;align-items:center;gap:6px">
              <span style="font-size:12px;font-weight:700;color:var(--ink-secondary)">Big Name:</span>
              <div class="segmented">
                <button type="button" data-name-display="REPLACEMENT" class="${ui.primaryName === "REPLACEMENT" ? "active" : ""}">Replacement</button>
                <button type="button" data-name-display="CARD" class="${ui.primaryName === "CARD" ? "active" : ""}">Card</button>
              </div>
            </div>
          </div>
        </div>
        <div class="surface-body">
          <div class="manager-grid" style="grid-template-columns:repeat(auto-fit, minmax(340px, 1fr));gap:16px">
            ${standings.map((row, idx) => {
              const roster = row.picks
                .map((pk) => ({ pick: pk, pl: playerMap.get(pk.resolvedActivePlayerId) }))
                .filter((x) => Boolean(x.pl))
                .sort((a, b) => playerPoints(b.pl) - playerPoints(a.pl) || a.pl.name.localeCompare(b.pl.name));
              return `
                <article style="border:1px solid var(--border-light);border-radius:var(--radius-md);background:#fff;overflow:hidden;display:flex;flex-direction:column">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--border-light);background:#fafbfd">
                    <div style="display:flex;align-items:center;gap:10px;min-width:0">
                      <span class="rank-circle mono ${idx === 0 && row.totalPts > 0 ? "rank-1" : ""}">${idx + 1}</span>
                      <div style="min-width:0">
                        <div style="font-weight:800;font-size:15px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(row.manager.name)}</div>
                        <div class="mono" style="font-size:11px;color:var(--ink-muted)">
                          ${row.picks.length}/${state.totalRounds} cards · M: ${row.mensPts} · W: ${row.womensPts} · F/D/G: ${row.fPts}/${row.dPts}/${row.gPts}
                        </div>
                      </div>
                    </div>
                    <div class="mono" style="text-align:right;flex-shrink:0">
                      <span class="pts-highlight" style="font-size:18px">${row.totalPts}</span>
                      <div style="font-size:10px;color:var(--ink-muted);text-transform:uppercase">pts</div>
                    </div>
                  </div>
                  <div class="table-wrap">
                    <table class="data-table" style="font-size:13px">
                      <thead>
                        <tr>
                          <th style="padding:7px 12px">Player</th>
                          <th class="num" style="padding:7px 8px;width:42px">G</th>
                          <th class="num" style="padding:7px 8px;width:42px">A</th>
                          <th class="num" style="padding:7px 12px;width:48px">P</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${roster.length === 0
                          ? `<tr><td colspan="4" style="padding:14px 12px;color:var(--ink-muted);font-size:12.5px">No players drafted yet.</td></tr>`
                          : roster.map(({ pick, pl }) => {
                              const pts = playerPoints(pl);
                              const lg = lastGameInfo(pl);
                              const tourneyTag = pl.tournament === "MENS_WJC" ? "M" : "W";
                              const hasInj = Boolean(pl.injuryStatus);
                              const isMapped = pick.cardPlayerName.toLowerCase() !== pl.name.toLowerCase();
                              const bigName = isMapped && ui.primaryName === "CARD" ? pick.cardPlayerName : pl.name;
                              const smallLine = isMapped
                                ? (ui.primaryName === "CARD"
                                    ? `Sub: ${pl.name}`
                                    : `Card: ${pick.cardPlayerName}`)
                                : "";
                              const metaCell = `
                                <td style="padding:8px 12px">
                                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                                    <span style="font-weight:700">${esc(bigName)}</span>
                                    <span class="mono" style="font-size:11px;color:var(--ink-muted)">${tourneyTag} ${esc(pl.position)}${lg.toi ? ` ${esc(lg.toi)}` : ""}</span>
                                    ${hasInj ? `<span class="min-inj">+</span>` : ""}
                                  </div>
                                  ${smallLine ? `<div style="font-size:11px;color:var(--amber);margin-top:1px">${esc(smallLine)}</div>` : ""}
                                </td>
                              `;
                              const womenRowCls = pl.tournament === "WOMENS_U18" ? ' class="bal-row-women"' : "";
                              if (pl.position === "G") {
                                const gs = goalieSummary(pl.stats.goalieGames);
                                return `
                                  <tr${womenRowCls}>
                                    ${metaCell}
                                    <td colspan="2" class="num mono" style="padding:8px 8px;color:var(--ink-secondary);white-space:nowrap">${gs.wins}W–${gs.losses}L</td>
                                    <td class="num mono" style="padding:8px 12px;font-weight:800">${pts}</td>
                                  </tr>
                                `;
                              }
                              return `
                                <tr${womenRowCls}>
                                  ${metaCell}
                                  <td class="num mono" style="padding:8px 8px">${pl.stats.goals}</td>
                                  <td class="num mono" style="padding:8px 8px">${pl.stats.assists}</td>
                                  <td class="num mono" style="padding:8px 12px;font-weight:800">${pts}</td>
                                </tr>
                              `;
                            }).join("")
                        }
                      </tbody>
                    </table>
                  </div>
                </article>
              `;
            }).join("")}
          </div>
        </div>
      </section>

      <section class="surface">
        <div class="surface-header">
          <div>
            <h2 class="surface-title">Team Canada Rosters &amp; Live Stats</h2>
            <div class="surface-meta">Men's pre-rank blends 2027 WJC stats (40%), 2026 WJC stats (25%), and NHL draft pedigree/projection (35%)</div>
          </div>
          <div class="filter-row">
            <div class="segmented">
              <button data-tourney="ALL" class="${ui.tourneyFilter === "ALL" ? "active" : ""}">All (44)</button>
              <button data-tourney="MENS_WJC" class="${ui.tourneyFilter === "MENS_WJC" ? "active" : ""}">Men's WJC</button>
              <button data-tourney="WOMENS_U18" class="${ui.tourneyFilter === "WOMENS_U18" ? "active" : ""}">Women's U18</button>
            </div>
            <div class="segmented">
              ${["ALL", "F", "D", "G"].map((pos) => `
                <button data-pos="${pos}" class="${ui.posFilter === pos ? "active" : ""}">${pos}</button>
              `).join("")}
            </div>
            <select id="select-sort" class="select" aria-label="Sort players">
              <option value="points" ${ui.sortBy === "points" ? "selected" : ""}>Sort: Fantasy Pts</option>
              <option value="preRank" ${ui.sortBy === "preRank" ? "selected" : ""}>Sort: Pre-Rank</option>
              <option value="name" ${ui.sortBy === "name" ? "selected" : ""}>Sort: Name</option>
            </select>
            <input id="input-search" type="search" class="input" placeholder="Search player or club..." value="${esc(ui.searchQuery)}" />
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Pre-Rk</th>
                <th>Player</th>
                <th>Team</th>
                <th>Pos</th>
                <th>NHL Draft / Status</th>
                <th>2026 Tourney</th>
                <th>2027 Stats</th>
                <th>Owned By</th>
                <th class="num">Pool Pts</th>
              </tr>
            </thead>
            <tbody>
              ${filteredPlayers.map((pl) => {
                const pts = playerPoints(pl);
                const owners = playerOwners.get(pl.id) || [];
                return `
                  <tr class="${pl.tournament === "WOMENS_U18" ? "bal-row-women" : ""}">
                    <td class="mono" style="font-weight:700">#${pl.preRank?.rank ?? "—"}</td>
                    <td>
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                        <span class="mono" style="color:var(--ink-muted);font-size:12px">#${pl.jerseyNumber}</span>
                        <span style="font-weight:700">${esc(pl.name)}</span>
                        ${pl.leadership ? `<span class="badge badge-leader">${esc(pl.leadership)}</span>` : ""}
                        ${pl.isReturning ? `<span class="badge badge-return">Ret.</span>` : ""}
                      </div>
                      <div style="font-size:12px;color:var(--ink-muted)">${esc(pl.club)}</div>
                    </td>
                    <td><span class="badge ${pl.tournament === "MENS_WJC" ? "badge-men" : "badge-women"}">${pl.tournament === "MENS_WJC" ? "Men's WJC" : "Women's U18"}</span></td>
                    <td><span class="badge badge-pos mono">${esc(pl.position)}</span></td>
                    <td style="font-size:12.5px;color:var(--ink-secondary)">${esc(pl.preRank?.nhlDraftLabel || "—")}</td>
                    <td style="font-size:12.5px;color:var(--ink-secondary)">${esc(pl.preRank?.lastYearSummary || "—")}</td>
                    <td class="mono" style="font-size:12.5px">${esc(statLine(pl))}</td>
                    <td>
                      ${owners.length === 0
                        ? `<span style="font-size:12px;color:var(--ink-muted)">Unowned</span>`
                        : `<div class="owner-chips">${owners.map((o) => `<span class="owner-chip">${esc(o)}</span>`).join("")}</div>`
                      }
                    </td>
                    <td class="num mono"><span class="pts-highlight">${pts}</span></td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </section>
    `;

    // Bind events
    document.getElementById("btn-sync-stats")?.addEventListener("click", () => syncStats());
    document.getElementById("btn-dismiss-notice")?.addEventListener("click", () => {
      ui.notice = null;
      render();
    });
    root.querySelectorAll("[data-name-display]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-name-display") === "CARD" ? "CARD" : "REPLACEMENT";
        ui.primaryName = mode;
        try {
          window.localStorage.setItem(NAME_DISPLAY_KEY, mode);
        } catch {
          /* ignore storage errors */
        }
        render();
      });
    });
    root.querySelectorAll("[data-tz-select]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tz = String(btn.getAttribute("data-tz-select") || "BC").toUpperCase();
        if (!VALID_VIEW_TZS.includes(tz)) return;
        ui.selectedTz = tz;
        try {
          window.localStorage.setItem(TZ_KEY, tz);
        } catch {
          /* ignore storage errors */
        }
        render();
      });
    });
    root.querySelectorAll("[data-tourney]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.tourneyFilter = btn.getAttribute("data-tourney");
        render();
      });
    });
    root.querySelectorAll("[data-pos]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.posFilter = btn.getAttribute("data-pos");
        render();
      });
    });
    document.getElementById("select-sort")?.addEventListener("change", (e) => {
      ui.sortBy = e.target.value;
      render();
    });
    const searchEl = document.getElementById("input-search");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        ui.searchQuery = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const nextEl = document.getElementById("input-search");
        if (nextEl) {
          nextEl.focus();
          nextEl.setSelectionRange(pos, pos);
        }
      });
    }
    bindLiveUrlEvents(root);
  }

  ensureCountdownTimer();
  ensureLivePollTimer();
  loadState();
})();
