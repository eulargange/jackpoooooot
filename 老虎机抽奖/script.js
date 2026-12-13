(function () {
    "use strict";

    const REEL_COUNT = 8;
    const MAIN_REPEAT = 36;
    const MAIN_ITEM_HEIGHT = 156;
    const CHAR_SET = "2749135680";
    const FAST_STOP_SPEED_MULT = 6;
    const ALL_REEL_INDEXES = Array.from({ length: REEL_COUNT }, (_, i) => i);
    const STAGE_CHANNEL_NAME = "lottery-stage-v3";

    const PROGRAM_PRESETS = {
        warmup: { label: "暖场快抽", spinDuration: 3, drawMode: "all-sync" },
        standard: { label: "常规颁奖", spinDuration: 5, drawMode: "multi-stagger" },
        finale: { label: "压轴单抽", spinDuration: 8, drawMode: "row-sequence" }
    };

    const ANIM_CONFIG = {
        REEL_DELAY_MS: 540,
        DOM_START_DELAY_MS: 45,
        SPEED_FACTOR: 15,
        OVERSHOOT_MIN: 1.05,
        OVERSHOOT_RANGE: 0.22,
        REBOUND_MIN_MS: 190,
        REBOUND_RANGE_MS: 150,
        REBOUND_END_MULT_2: 1.25,
        REBOUND_END_MULT_1: 1.4,
        HOLD_BASE: 190,
        HOLD_STEP: 12,
        HOLD_JITTER: 70,
        HOLD_END_REDUCTION: 40,
        HOLD_MIN: 20,
        HOLD_SCALE: 0.5,
        SETTLE_MIN_MS: 70,
        SETTLE_RANGE_MS: 65,
        SETTLE_END_MULT: 1.1,
        FINAL_SETTLE_SPEED_MULT: 0.5,
        REEL_EXTRA_END_3: 110,
        REEL_EXTRA_END_2: 200,
        REEL_EXTRA_END_1: 300,
        LAST_REEL_EXTRA_MS: 110,
        MAX_WAIT_MS: 260
    };

    // 独立存储键：彩排与正式场彻底隔离
    const STORAGE_KEY_SETTINGS = "lottery_settings_v3";
    const STORAGE_KEY_META = "lottery_meta_v3";
    const STORAGE_KEY_LIVE = "lottery_live_bundle_v3";
    const STORAGE_KEY_REHEARSAL = "lottery_rehearsal_bundle_v3";
    const ONBOARDING_KEY = "lottery_onboarding_dismissed_v3";

    const backend = window.LotteryBackend || null;
    const audio = window.LotteryAudioEngine ? new window.LotteryAudioEngine() : null;
    const stageChannel = "BroadcastChannel" in window ? new BroadcastChannel(STAGE_CHANNEL_NAME) : null;

    let prizes = [];
    let backendOnline = false;
    let stageSeq = 0;
    let stageWindowRef = null;
    let winnersSearchQuery = "";
    let winnersFilterPrize = "";
    let confirmResolver = null;
    let activeSpinTimers = [];
    const spinWaiters = new Set();
    const live = window.ShowClient;
    const el = id => document.getElementById(id);
    const safe = s => { const n = document.createElement("span"); n.textContent = String(s); return n.innerHTML; };
    const locked = () => state.isContinuousSpinning || state.isSpinning || state.phase !== "idle" || state.blackout || live.busy;
    let director, opening, loadingRoster = false, initialized = false;
    let liveError = false, restoredLegacy = false;
    let rosterLabel = "", invalidRoster = false;
    let activeSpinAborted = false;
    let stepDrawState = null;
    let stepDrawBusy = false;

    // ====== 统一非阻塞 Toast & 自定义确认弹窗 ======
    function showToast(message, type = "info", durationMs = 2600) {
        const container = document.getElementById("toast-container");
        if (!container) return;
        const item = document.createElement("div");
        item.className = `toast-item toast-${type}`;
        item.textContent = String(message || "");
        container.appendChild(item);
        while (container.children.length > 3) container.removeChild(container.firstChild);
        window.setTimeout(() => {
            item.classList.add("is-leaving");
            window.setTimeout(() => item.remove(), 220);
        }, durationMs);
    }

    function showConfirm(title, message, options = {}) {
        const modalEl = document.getElementById("confirm-modal");
        const titleEl = document.getElementById("confirm-title");
        const msgEl = document.getElementById("confirm-message");
        const okBtn = document.getElementById("confirm-ok");
        const cancelBtn = document.getElementById("confirm-cancel");
        if (!modalEl || !titleEl || !msgEl || !okBtn || !cancelBtn) {
            return Promise.resolve(window.confirm(`${title}\n\n${message}`));
        }
        titleEl.textContent = title || "请确认";
        msgEl.textContent = message || "";
        okBtn.textContent = options.okText || "确认";
        cancelBtn.textContent = options.cancelText || "取消";
        okBtn.classList.toggle("is-danger", !!options.danger);
        modalEl.removeAttribute("hidden");
        return new Promise((resolve) => {
            confirmResolver = (result) => {
                modalEl.setAttribute("hidden", "");
                confirmResolver = null;
                resolve(result);
            };
        });
    }

    function setupConfirmModal() {
        const modalEl = document.getElementById("confirm-modal");
        document.getElementById("confirm-ok")?.addEventListener("click", () => confirmResolver && confirmResolver(true));
        document.getElementById("confirm-cancel")?.addEventListener("click", () => confirmResolver && confirmResolver(false));
        modalEl?.addEventListener("click", (e) => {
            if (e.target === modalEl && confirmResolver) confirmResolver(false);
        });
    }

    // ====== DOM 引用 ======
    const els = {
        rehearsalBanner: document.getElementById("rehearsal-banner"),
        openLiveHandoffBtn: document.getElementById("open-live-handoff-btn"),
        sidebarHandoffBtn: document.getElementById("sidebar-handoff-btn"),
        resetRehearsalBtn: document.getElementById("reset-rehearsal-btn"),
        modeDetailHint: document.getElementById("mode-detail-hint"),
        modeStatusBadge: document.getElementById("mode-status-badge"),
        blackoutCurtain: document.getElementById("blackout-curtain"),
        blackoutTitle: document.getElementById("blackout-title"),
        blackoutBtn: document.getElementById("blackout-btn"),
        pureStageBtn: document.getElementById("pure-stage-btn"),
        openStageBtn: document.getElementById("open-stage-btn"),
        talkDuckBtn: document.getElementById("talk-duck-btn"),
        fullscreenToggle: document.getElementById("fullscreen-toggle"),
        fullscreenIcon: document.getElementById("fullscreen-icon"),
        syncStatusBadge: document.getElementById("sync-status-badge"),
        syncStatusText: document.getElementById("sync-status-text"),

        sidebarToggle: document.getElementById("sidebar-toggle"),
        sidebar: document.getElementById("sidebar"),
        sidebarBackdrop: document.getElementById("sidebar-backdrop"),
        sidebarClose: document.getElementById("sidebar-close"),

        excelInput: document.getElementById("excel-upload"),
        fileNameDisplay: document.getElementById("file-name"),
        collisionAlert: document.getElementById("roster-collision-alert"),
        loadSampleBtn: document.getElementById("load-sample-btn"),
        downloadTemplateBtn: document.getElementById("download-template-btn"),
        totalParticipantsCount: document.getElementById("total-participants-count"),
        totalWinnersCount: document.getElementById("total-winners-count"),

        prizeSelector: document.getElementById("prize-selector"),
        allowRepeatToggle: document.getElementById("allow-repeat-winner"),
        sidebarPrizeTotal: document.getElementById("sidebar-prize-total"),
        sidebarPrizeIssued: document.getElementById("sidebar-prize-issued"),
        sidebarPrizeLeft: document.getElementById("sidebar-prize-left"),
        eligibilityPreview: document.getElementById("eligibility-preview"),
        prizeList: document.getElementById("prize-list"),
        prizeCount: document.getElementById("prize-count"),

        prizeFormTitle: document.getElementById("prize-form-title"),
        editPrizeIndex: document.getElementById("edit-prize-index"),
        cancelEditPrizeBtn: document.getElementById("cancel-edit-prize-btn"),
        addPrizeName: document.getElementById("add-prize-name"),
        addPrizeCount: document.getElementById("add-prize-count"),
        addPrizeDrawCount: document.getElementById("add-prize-draw-count"),
        addPrizePreset: document.getElementById("add-prize-preset"),
        addPrizeGrand: document.getElementById("add-prize-grand"),
        addPrizePoster: document.getElementById("add-prize-poster"),
        addPrizeBlacklist: document.getElementById("add-prize-blacklist"),
        addPrizeExcludedIds: document.getElementById("add-prize-excluded-ids"),
        addPrizeBtn: document.getElementById("add-prize-btn"),

        presetCards: document.getElementById("preset-cards"),
        machineCountInput: document.getElementById("machine-count"),
        spinDurationInput: document.getElementById("spin-duration"),
        drawModeSelect: document.getElementById("draw-mode"),
        showIdlePosterToggle: document.getElementById("show-idle-poster-toggle"),
        hotkeyInput: document.getElementById("hotkey-input"),
        hotkeyEnabledToggle: document.getElementById("hotkey-enabled"),
        continuousPressToggle: document.getElementById("continuous-press"),

        bgmUpload: document.getElementById("bgm-upload"),
        bgmFileName: document.getElementById("bgm-file-name"),
        bgmToggle: document.getElementById("bgm-toggle"),
        bgmVolume: document.getElementById("bgm-volume"),
        bgmVolPct: document.getElementById("bgm-vol-pct"),
        soundMasterToggle: document.getElementById("sound-toggle"),
        synthFallbackToggle: document.getElementById("synth-fallback-toggle"),
        soundChannels: document.getElementById("sound-channels"),
        soundLeverToggle: document.getElementById("sound-lever-toggle"),
        soundSpinToggle: document.getElementById("sound-spin-toggle"),
        soundReboundToggle: document.getElementById("sound-rebound-toggle"),
        soundWinToggle: document.getElementById("sound-win-toggle"),
        soundLeverVolume: document.getElementById("sound-lever-volume"),
        soundSpinVolume: document.getElementById("sound-spin-volume"),
        soundReboundVolume: document.getElementById("sound-rebound-volume"),
        soundWinVolume: document.getElementById("sound-win-volume"),
        testFiveLockBtn: document.getElementById("test-five-lock-btn"),

        liteModeToggle: document.getElementById("lite-mode-toggle"),
        photoWallToggle: document.getElementById("photo-wall-toggle"),
        photoWallColsInput: document.getElementById("photo-wall-cols"),
        photoWallWidthInput: document.getElementById("photo-wall-width"),

        customTitleInput: document.getElementById("custom-title-input"),
        mainTitle: document.getElementById("main-title"),
        themePicker: document.getElementById("theme-picker"),
        exportAuditBtn: document.getElementById("export-audit-btn"),
        exportPublicAuditBtn: document.getElementById("export-public-audit-btn"),
        historyExportAuditBtn: document.getElementById("history-export-audit-btn"),
        exportBtn: document.getElementById("export-btn"),
        exportCsvBtn: document.getElementById("export-csv-btn"),
        importInput: document.getElementById("import-json"),
        createBackupBtn: document.getElementById("create-backup-btn"),
        refreshBackupsBtn: document.getElementById("refresh-backups-btn"),
        backupList: document.getElementById("backup-list"),
        clearWinnersBtn: document.getElementById("clear-winners-btn"),

        scrollContainer: document.getElementById("scroll-container"),
        machinesContainer: document.getElementById("machines-container"),
        idlePosterStrip: document.getElementById("idle-poster-strip"),
        idlePosterImg: document.getElementById("idle-poster-img"),
        idlePosterPill: document.getElementById("idle-poster-pill"),
        idlePosterTitle: document.getElementById("idle-poster-title"),
        idlePosterRule: document.getElementById("idle-poster-rule"),
        stepFeedbackPill: document.getElementById("step-feedback-pill"),
        actionBtn: document.getElementById("action-btn"),
        quickRevealBtn: document.getElementById("quick-reveal-btn"),
        nextPrizeBtn: document.getElementById("next-prize-btn"),

        winnersList: document.getElementById("winners-list"),
        historyList: document.getElementById("history-list"),
        winnersSearchInput: document.getElementById("winners-search"),
        winnersFilterSelect: document.getElementById("winners-filter"),
        winnersExportCsvBtn: document.getElementById("winners-export-csv-btn"),
        printWinnersBtn: document.getElementById("print-winners-btn"),
        winnersPageCount: document.getElementById("winners-page-count"),
        historyPageCount: document.getElementById("history-page-count"),

        awardingOverlay: document.getElementById("awarding-overlay"),
        awardingCard: document.getElementById("awarding-card"),
        awardingTitle: document.getElementById("awarding-title"),
        awardingSubbar: document.getElementById("awarding-subbar"),
        awardingBody: document.getElementById("awarding-body"),
        awardingCloseIcon: document.getElementById("awarding-close-icon"),
        awardingFinishBtn: document.getElementById("awarding-finish-btn"),

        handoffModal: document.getElementById("handoff-modal"),
        handoffChecklist: document.getElementById("handoff-checklist"),
        handoffCancel: document.getElementById("handoff-cancel"),
        handoffConfirm: document.getElementById("handoff-confirm")
    };

    // ====== 统一应用状态 ======
    const state = {
        mode: "rehearsal", // "rehearsal" | "live"
        liveLocked: false, // 正式场开启后锁住彩排入口
        phase: "idle", // "idle" | "spinning" | "awarding"
        blackout: false,
        pureStage: false,
        talkDucked: false,
        currentPage: 0,
        currentPrizeIndex: 0,
        rosterVersion: "v0",
        participants: [], // 原始名单，永不破坏性删除
        winners: [],
        history: [],
        activeRound: null, // 当前锁定/揭晓/领奖中的轮次对象
        isSpinning: false,
        isContinuousSpinning: false,
        machines: [],

        // 可持久化设置
        machineCount: 3,
        spinDuration: 5,
        drawMode: "multi-stagger",
        activePreset: "standard",
        showIdlePoster: true,
        liteMode: false,
        masterSoundEnabled: true,
        synthFallback: true,
        bgmEnabled: false,
        bgmVolume: 0.38,
        soundEnabled: { spin: true, win: true, lever: true, rebound: true },
        soundVolume: { spin: 0.6, win: 1, lever: 1, rebound: 0.8 },
        photoWallEnabled: false,
        photoWallCols: 3,
        photoWallWidth: 23,
        allowRepeatWinner: false,
        hotkeyKey: "Space",
        hotkeyEnabled: true,
        hotkeyContinuousPress: false,
        theme: "classic",
        customTitle: "标定你的幸运",

        photoWallUrls: [],
        photoWallResizeTimer: null,
        photoWalls: {
            left: { anim: null, trackEl: null, gridEl: null },
            right: { anim: null, trackEl: null, gridEl: null }
        },
        photoWallResizeBound: false
    };

    // ====== 基础工具函数 ======
    function clampInt(value, min, max, fallback) {
        const num = Number.parseInt(String(value), 10);
        return Number.isNaN(num) ? fallback : Math.max(min, Math.min(max, num));
    }

    function normalizeVolume(value, fallback) {
        const num = Number(value);
        return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : fallback;
    }

    function normalizeHotkeyKey(key) {
        if (!key) return "";
        if (key === " ") return "Space";
        return key.length === 1 ? key.toUpperCase() : key;
    }

    function normalizeIdTo8(id) {
        return backend.normalizeIdTo8(id);
    }

    function parseListText(raw, numeric = false) {
        if (!raw) return [];
        return String(raw)
            .split(/[,，\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => {
                if (numeric) {
                    const n = Number(s);
                    return Number.isFinite(n) ? n : s;
                }
                return s;
            });
    }

    function makeId(prefix) {
        return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }

    function randomChar() {
        return CHAR_SET.charAt(Math.floor(Math.random() * CHAR_SET.length));
    }

    function shuffleArray(arr) {
        if (backend && typeof backend.secureShuffle === "function") {
            return backend.secureShuffle(arr);
        }
        const copy = arr.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    }

    // ====== 奖项三数账目与资格计算 ======
    function normalizePrize(p, idx) {
        const id = Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1;
        const name = String(p?.name ?? "").trim();
        const rawTotal = Number(p?.totalCount);
        const rawCount = Number(p?.count);
        const rawIssued = Number(p?.issuedCount);
        const totalCount = Number.isFinite(rawTotal) ? Math.max(0, Math.trunc(rawTotal)) : Math.max(0, Math.trunc(Number.isFinite(rawCount) ? rawCount : 0));
        const issuedCount = Number.isFinite(rawIssued) ? Math.max(0, Math.trunc(rawIssued)) : 0;
        const count = Math.max(0, totalCount - issuedCount);
        const drawCount = clampInt(p?.drawCount, 1, 5, 3);
        const preset = ["warmup", "standard", "finale"].includes(p?.preset) ? p.preset : (p?.isGrand ? "finale" : "standard");
        const isGrand = !!p?.isGrand || name.includes("特等奖");
        const posterUrl = String(p?.posterUrl ?? "").trim();
        const excludedGroups = Array.isArray(p?.excludedGroups)
            ? p.excludedGroups
            : Array.isArray(p?.blacklist) ? p.blacklist : [];
        const excludedIds = Array.isArray(p?.excludedIds) ? p.excludedIds.map(String) : [];
        return {
            id,
            name,
            totalCount,
            issuedCount,
            count,
            drawCount,
            preset,
            isGrand,
            posterUrl,
            excludedGroups,
            excludedIds,
            blacklist: excludedGroups
        };
    }

    function reconcilePrizeAccounting() {
        if (backend && typeof backend.reconcilePrizes === "function") {
            const res = backend.reconcilePrizes(prizes, state.winners);
            if (Array.isArray(res?.prizes) && res.prizes.length > 0) {
                prizes = res.prizes.map(normalizePrize);
            }
            return;
        }
        const byId = {};
        const byName = {};
        state.winners.forEach((w) => {
            if (w.prizeId != null) byId[w.prizeId] = (byId[w.prizeId] || 0) + 1;
            if (w.prizeName) byName[w.prizeName] = (byName[w.prizeName] || 0) + 1;
        });
        prizes = prizes.map((p, idx) => {
            const norm = normalizePrize(p, idx);
            const issued = byId[norm.id] ?? byName[norm.name] ?? 0;
            const total = Math.max(norm.totalCount, issued);
            return { ...norm, totalCount: total, issuedCount: issued, count: Math.max(0, total - issued) };
        });
    }

    function getEligibility(prize) {
        if (!prize) return { pool: [], excludedByGroup: 0, excludedById: 0, excludedByWon: 0 };
        if (backend && typeof backend.computeEligiblePool === "function") {
            return backend.computeEligiblePool(state.participants, prize, state.winners, state.allowRepeatWinner, live.book?.rounds);
        }
        const groupSet = new Set((prize.excludedGroups || []).map(String));
        const idSet = new Set((prize.excludedIds || []).map(String));
        const wonSet = new Set(state.winners.map((w) => String(w?.winner?.id ?? "")));
        let excludedByGroup = 0;
        let excludedById = 0;
        let excludedByWon = 0;
        const pool = state.participants.filter((p) => {
            const pid = String(p.id);
            if (!state.allowRepeatWinner && wonSet.has(pid)) { excludedByWon++; return false; }
            if (idSet.has(pid)) { excludedById++; return false; }
            if (groupSet.has(String(p.group ?? 0))) { excludedByGroup++; return false; }
            return true;
        });
        return { pool, excludedByGroup, excludedById, excludedByWon };
    }

    function buildPublicRuleSummary(prize, elig) {
        if (!prize) return "";
        const parts = [`总池 ${state.participants.length} 人`, `有效 ${elig.pool.length} 人`];
        if (!state.allowRepeatWinner) parts.push("不可重复中奖");
        if (prize.excludedGroups?.length) parts.push(`排除分组(${prize.excludedGroups.join("/")})`);
        if (prize.excludedIds?.length) parts.push(`排除指定 ${prize.excludedIds.length} 人`);
        return parts.join(" · ");
    }

    function formatDisplay(winner, peerWinners = []) {
        if (backend && typeof backend.formatWinnerDisplay === "function") {
            return backend.formatWinnerDisplay(winner, state.participants.length ? state.participants : peerWinners);
        }
        const name = String(winner?.name ?? "");
        const idStr = String(winner?.id ?? "");
        const idMasked = idStr.length > 4 ? `${"*".repeat(Math.max(2, idStr.length - 4))}${idStr.slice(-4)}` : idStr;
        const sameNameCount = peerWinners.filter((p) => p?.name === name).length;
        const dept = String(winner?.department ?? "").trim();
        let subtitle = dept || idMasked;
        if (sameNameCount > 1 && dept) subtitle = `${dept} · ${idMasked}`;
        return { name, subtitle, idMasked };
    }

    // ====== 持久化（彩排与正式场独立分桶 + 服务端双写） ======
    function getBundleKey() {
        return state.mode === "live" ? STORAGE_KEY_LIVE : STORAGE_KEY_REHEARSAL;
    }

    function buildSettingsSnapshot() {
        return {
            machineCount: state.machineCount,
            spinDuration: state.spinDuration,
            drawMode: state.drawMode,
            activePreset: state.activePreset,
            showIdlePoster: !!state.showIdlePoster,
            liteMode: !!state.liteMode,
            masterSoundEnabled: !!state.masterSoundEnabled,
            synthFallback: !!state.synthFallback,
            bgmEnabled: !!state.bgmEnabled,
            bgmVolume: state.bgmVolume,
            soundEnabled: state.soundEnabled,
            soundVolume: state.soundVolume,
            photoWallEnabled: !!state.photoWallEnabled,
            photoWallCols: state.photoWallCols,
            photoWallWidth: state.photoWallWidth,
            allowRepeatWinner: !!state.allowRepeatWinner,
            hotkeyKey: state.hotkeyKey,
            hotkeyEnabled: !!state.hotkeyEnabled,
            hotkeyContinuousPress: !!state.hotkeyContinuousPress,
            theme: state.theme,
            customTitle: state.customTitle
        };
    }

    function buildFullSnapshot() {
        return {
            schemaVersion: 5, rosterLabel, invalidRoster, restoredLegacy,
            currentPrizeId:getCurrentPrize()?.id,
            timestamp: Date.now(),
            mode: state.mode,
            liveLocked: state.liveLocked,
            rosterVersion: state.rosterVersion,
            prizes,
            participants: state.participants,
            winners: state.winners,
            history: state.history,
            activeRound: state.activeRound,
            settings: buildSettingsSnapshot()
        };
    }

    function saveCurrentBundle() {
        if (state.mode === "live") return;
        try {
            localStorage.setItem(STORAGE_KEY_META, JSON.stringify({
                mode: state.mode,
                liveLocked: state.liveLocked
            }));
            localStorage.setItem(getBundleKey(), JSON.stringify(buildFullSnapshot()));
        } catch (e) {
            console.error("本地保存失败", e);
        }
        if (state.mode === "rehearsal" && backendOnline && backend?.scheduleStateSync) {
            const snapshot = buildFullSnapshot();
            backend.scheduleStateSync(() => snapshot, 450);
        }
    }

    function saveSettings(silent = false) {
        try {
            localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(buildSettingsSnapshot()));
            if (state.mode === "rehearsal" && backendOnline && backend?.scheduleStateSync) {
                const snapshot = buildFullSnapshot();
                backend.scheduleStateSync(() => snapshot, 450);
            }
            if (!silent) showToast("✓ 设置已保存", "success", 1200);
        } catch {}
    }

    function loadLocalBundle() {
        // Formal sessions always come from the server, never a stale browser copy.
        try {
            const savedSettings = JSON.parse(localStorage.getItem(STORAGE_KEY_SETTINGS) || "null");
            if (savedSettings) applySettingsObject(savedSettings);
        } catch {}

        try {
            const bundle = JSON.parse(localStorage.getItem(getBundleKey()) || "null");
            if (bundle) {
                if (bundle.rosterVersion) state.rosterVersion = bundle.rosterVersion;
                if (Array.isArray(bundle.participants)) state.participants = bundle.participants;
                if (Array.isArray(bundle.winners)) state.winners = bundle.winners;
                if (Array.isArray(bundle.history)) state.history = bundle.history;
                if (Array.isArray(bundle.prizes)) {
                    prizes = bundle.prizes.map(normalizePrize);
                }
                rosterLabel = bundle.rosterLabel || bundle.rosterVersion || "";
                restoredLegacy = !!bundle.restoredLegacy;
                invalidRoster = !!bundle.invalidRoster;
                state.currentPrizeIndex = Math.max(0, prizes.findIndex(p=>p.id===(bundle.activeRound?.prizeId ?? bundle.currentPrizeId)));
                if (bundle.activeRound) state.activeRound = bundle.activeRound;
            }
        } catch {}
    }

    function applySettingsObject(s) {
        if (!s || typeof s !== "object") return;
        if (Number.isFinite(s.machineCount)) state.machineCount = clampInt(s.machineCount, 1, 5, 3);
        if (Number.isFinite(s.spinDuration)) state.spinDuration = clampInt(s.spinDuration, 2, 20, 5);
        if (["row-sequence", "multi-stagger", "all-sync"].includes(s.drawMode)) state.drawMode = s.drawMode;
        if (PROGRAM_PRESETS[s.activePreset]) state.activePreset = s.activePreset;
        if (typeof s.showIdlePoster === "boolean") state.showIdlePoster = s.showIdlePoster;
        if (typeof s.liteMode === "boolean") state.liteMode = s.liteMode;
        if (typeof s.masterSoundEnabled === "boolean") state.masterSoundEnabled = s.masterSoundEnabled;
        if (typeof s.synthFallback === "boolean") state.synthFallback = s.synthFallback;
        if (typeof s.bgmEnabled === "boolean") state.bgmEnabled = s.bgmEnabled;
        if (Number.isFinite(s.bgmVolume)) state.bgmVolume = normalizeVolume(s.bgmVolume, 0.38);
        if (s.soundEnabled) Object.assign(state.soundEnabled, s.soundEnabled);
        if (s.soundVolume) {
            ["spin", "win", "lever", "rebound"].forEach((k) => {
                state.soundVolume[k] = normalizeVolume(s.soundVolume[k], state.soundVolume[k]);
            });
        }
        if (typeof s.photoWallEnabled === "boolean") state.photoWallEnabled = s.photoWallEnabled;
        if (Number.isFinite(s.photoWallCols)) state.photoWallCols = clampInt(s.photoWallCols, 1, 9, 3);
        if (Number.isFinite(s.photoWallWidth)) state.photoWallWidth = clampInt(s.photoWallWidth, 10, 50, 23);
        if (typeof s.allowRepeatWinner === "boolean") state.allowRepeatWinner = s.allowRepeatWinner;
        if (typeof s.hotkeyKey === "string") state.hotkeyKey = s.hotkeyKey;
        if (typeof s.hotkeyEnabled === "boolean") state.hotkeyEnabled = s.hotkeyEnabled;
        if (typeof s.hotkeyContinuousPress === "boolean") state.hotkeyContinuousPress = s.hotkeyContinuousPress;
        if (typeof s.theme === "string") applyTheme(s.theme);
        if (typeof s.customTitle === "string") applyCustomTitle(s.customTitle);
    }

    // ====== 双屏只读投影广播（BroadcastChannel + /api/stage） ======
    function buildStagePayload(stepHint = "") {
        stageSeq += 1;
        const prize = getCurrentPrize();
        const elig = getEligibility(prize);
        const seats = (state.activeRound?.seats || []).map((seat) => {
            const peerWinners = state.participants;
            const disp = formatDisplay(seat.winner, peerWinners);
            return {
                seatIndex: seat.seatIndex,
                displayName: disp.name,
                subtitle: disp.subtitle,
                idMasked: disp.idMasked,
                code: seat.winner.reelCode || normalizeIdTo8(seat.winner.id)
            };
        });
        return {
            seq: stageSeq, session:live.book?.session, rev:live.book?.rev,
            cue:director?.cue || "", photo:state.photo, pace:state.spinDuration,
            finale:!!state.finale,
            phase: state.blackout ? "blackout" : state.phase,
            blackout: state.blackout,
            mode: state.mode,
            theme: state.theme,
            customTitle: state.customTitle,
            liteMode: state.liteMode,
            machineCount: state.machineCount,
            drawMode: state.drawMode,
            stepHint,
            publicRuleSummary: live.book?.sealed && !state.activeRound ? "按资格优先封存 · 正在按节目顺序揭晓" : state.activeRound ? "本轮有效 "+state.activeRound.validPoolCount+" 人 · "+state.activeRound.ruleSummary : buildPublicRuleSummary(prize, elig),
            currentPrize: prize ? {
                id: prize.id,
                name: prize.name,
                count: prize.count,
                totalCount: prize.totalCount,
                drawCount: prize.drawCount,
                isGrand: prize.isGrand,
                posterUrl: prize.posterUrl
            } : null,
            stats: {
                prizeLeft: prize?.count ?? 0,
                sealed:!!live.book?.sealed,
                validPool:live.book?.sealed ? undefined : elig.pool.length,
                totalCount: state.participants.length
            },
            seats: state.phase === "awarding" ? seats : [],
            targets: state.phase === "spinning" ? seats.map(s=>s.code) : []
        };
    }

    function broadcastStage(stepHint = "") {
        if (!initialized || live.blocked || liveError) return;
        const payload = {...buildStagePayload(stepHint), ...director?.replay};
        if (stageChannel && !backendOnline && !live.book) {
            try {
                stageChannel.postMessage({ type: "stage-update", payload });
            } catch {}
        }
        if (backendOnline && backend?.pushStageState) {
            backend.pushStageState({...payload,control:live.control}).then(reply=>{
                if (reply?.ok) stageChannel?.postMessage({type:"stage-update",payload:{...payload,seq:reply.seq}});
            }).catch(() => {});
        }
    }

    if (stageChannel) {
        stageChannel.onmessage = (evt) => {
            if (evt.data?.type === "stage-hello") {
                broadcastStage();
            }
        };
    }

    // ====== UI 同步函数 ======
    function applyTheme(themeName) {
        const next = ["classic", "obsidian", "cyber", "drive", "race", "ivory"].includes(themeName) ? themeName : "classic";
        state.theme = next;
        document.documentElement.setAttribute("data-theme", next);
        els.themePicker?.querySelectorAll(".theme-swatch").forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.themeValue === next);
        });
    }

    function applyCustomTitle(title) {
        const clean = String(title || "").trim() || "标定你的幸运";
        state.customTitle = clean;
        if (els.mainTitle) els.mainTitle.textContent = `🎉 ${clean} 🎉`;
        if (els.blackoutTitle) els.blackoutTitle.textContent = clean;
        if (els.customTitleInput && els.customTitleInput.value !== clean) els.customTitleInput.value = clean;
        document.title = `${clean} · 年会抽奖系统 v5.0`;
    }

    function applyLiteMode(enabled) {
        state.liteMode = !!enabled;
        document.body.classList.toggle("lite-mode", state.liteMode);
        if (els.liteModeToggle) els.liteModeToggle.checked = state.liteMode;
        if (state.liteMode) stopPhotoWalls();
        else if (state.photoWallEnabled) setupPhotoWalls();
    }

    function syncAudioConfig() {
        if (!audio) return;
        audio.updateConfig({
            masterEnabled: state.masterSoundEnabled,
            synthFallback: state.synthFallback,
            bgmEnabled: state.bgmEnabled,
            bgmVolume: state.bgmVolume,
            enabled: state.soundEnabled,
            volume: state.soundVolume
        });
        if (els.soundMasterToggle) els.soundMasterToggle.checked = state.masterSoundEnabled;
        if (els.synthFallbackToggle) els.synthFallbackToggle.checked = state.synthFallback;
        if (els.soundChannels) els.soundChannels.classList.toggle("is-muted", !state.masterSoundEnabled);
        if (els.bgmToggle) els.bgmToggle.checked = state.bgmEnabled;
        if (els.bgmVolume) els.bgmVolume.value = String(state.bgmVolume);
        if (els.bgmVolPct) els.bgmVolPct.textContent = `${Math.round(state.bgmVolume * 100)}%`;

        [["sound-lever-pct", state.soundVolume.lever], ["sound-spin-pct", state.soundVolume.spin],
         ["sound-rebound-pct", state.soundVolume.rebound], ["sound-win-pct", state.soundVolume.win]
        ].forEach(([id, v]) => {
            const el = document.getElementById(id);
            if (el) el.textContent = `${Math.round((v ?? 1) * 100)}%`;
        });
    }

    function syncModeUI() {
        const isLive = state.mode === "live";
        if (els.rehearsalBanner) {
            if (isLive) els.rehearsalBanner.setAttribute("hidden", "");
            else els.rehearsalBanner.removeAttribute("hidden");
        }
        if (els.modeStatusBadge) {
            els.modeStatusBadge.textContent = isLive ? "正式场" : "彩排模式";
            els.modeStatusBadge.classList.toggle("is-live", isLive);
            els.modeStatusBadge.classList.toggle("is-rehearsal", !isLive);
        }
        if (els.sidebarHandoffBtn) {
            els.sidebarHandoffBtn.disabled = isLive && state.liveLocked;
            els.sidebarHandoffBtn.textContent = isLive ? "✓ 正式场已开启（彩排已锁定）" : "🚀 核对并开启正式场";
        }
        if (els.resetRehearsalBtn) {
            els.resetRehearsalBtn.hidden = isLive;
        }
        if (els.modeDetailHint) {
            els.modeDetailHint.textContent = isLive
                ? "正式场运行中：彩排入口已锁定，每轮抽奖结果均先落盘再揭晓并写入审计日志。"
                : "当前处于彩排模式，试抽数据与正式场完全隔离。核对无误后点击下方按钮开启正式场。";
        }
    }

    function syncControlsFromState() {
        if (els.machineCountInput) els.machineCountInput.value = String(state.machineCount);
        if (els.spinDurationInput) els.spinDurationInput.value = String(state.spinDuration);
        if (els.drawModeSelect) els.drawModeSelect.value = state.drawMode;
        if (els.showIdlePosterToggle) els.showIdlePosterToggle.checked = !!state.showIdlePoster;
        if (els.allowRepeatToggle) els.allowRepeatToggle.checked = !!state.allowRepeatWinner;
        if (els.hotkeyInput) els.hotkeyInput.value = state.hotkeyKey || "";
        if (els.hotkeyEnabledToggle) els.hotkeyEnabledToggle.checked = !!state.hotkeyEnabled;
        if (els.continuousPressToggle) els.continuousPressToggle.checked = !!state.hotkeyContinuousPress;
        if (els.photoWallToggle) els.photoWallToggle.checked = !!state.photoWallEnabled;
        if (els.photoWallColsInput) els.photoWallColsInput.value = String(state.photoWallCols);
        if (els.photoWallWidthInput) els.photoWallWidthInput.value = String(state.photoWallWidth);
        if (els.soundLeverToggle) els.soundLeverToggle.checked = !!state.soundEnabled.lever;
        if (els.soundSpinToggle) els.soundSpinToggle.checked = !!state.soundEnabled.spin;
        if (els.soundReboundToggle) els.soundReboundToggle.checked = !!state.soundEnabled.rebound;
        if (els.soundWinToggle) els.soundWinToggle.checked = !!state.soundEnabled.win;
        if (els.soundLeverVolume) els.soundLeverVolume.value = String(state.soundVolume.lever);
        if (els.soundSpinVolume) els.soundSpinVolume.value = String(state.soundVolume.spin);
        if (els.soundReboundVolume) els.soundReboundVolume.value = String(state.soundVolume.rebound);
        if (els.soundWinVolume) els.soundWinVolume.value = String(state.soundVolume.win);

        els.presetCards?.querySelectorAll(".preset-card").forEach((card) => {
            card.classList.toggle("is-active", card.dataset.preset === state.activePreset);
        });

        applyTheme(state.theme);
        applyCustomTitle(state.customTitle);
        applyLiteMode(state.liteMode);
        syncAudioConfig();
        syncModeUI();
    }

    function applyProgramPreset(presetKey, silent = false) {
        const preset = PROGRAM_PRESETS[presetKey];
        if (!preset) return;
        state.activePreset = presetKey;
        state.spinDuration = preset.spinDuration;
        state.drawMode = preset.drawMode;
        if (els.spinDurationInput) els.spinDurationInput.value = String(state.spinDuration);
        if (els.drawModeSelect) els.drawModeSelect.value = state.drawMode;
        els.presetCards?.querySelectorAll(".preset-card").forEach((c) => {
            c.classList.toggle("is-active", c.dataset.preset === presetKey);
        });
        saveSettings(silent);
    }

    // ====== 奖项与状态更新 ======
    function getCurrentPrize() {
        return prizes[state.currentPrizeIndex];
    }

    function findNextAvailablePrizeIndex(fromIndex) {
        const order=director?.order ?? prizes.map(p=>p.id);
        const start=order.indexOf(prizes[fromIndex]?.id);
        for (let step=1; step<order.length; step++) {
            const i=prizes.findIndex(p=>p.id===order[(start+step)%order.length]);
            if (prizes[i] && prizes[i].count > 0) return i;
        }
        return -1;
    }

    function applyPrizeSettings(prize) {
        if (!prize) return;
        if (prize.preset && PROGRAM_PRESETS[prize.preset]) {
            applyProgramPreset(prize.preset, true);
        }
        const nextCount = clampInt(prize.drawCount, 1, 5, state.machineCount);
        if (nextCount !== state.machineCount) {
            state.machineCount = nextCount;
            if (els.machineCountInput) els.machineCountInput.value = String(nextCount);
            if (!state.isSpinning) renderMachines(nextCount);
        }
    }

    function switchToPrizeIndex(index) {
        if (locked() || live.blocked) {
            els.prizeSelector.value = String(state.currentPrizeIndex);
            showToast("当前轮次尚未结束，奖项已锁定", "warning");
            return;
        }
        if (!Number.isFinite(index) || index < 0 || index >= prizes.length) return;
        state.currentPrizeIndex = index;
        if (els.prizeSelector) els.prizeSelector.value = String(index);
        applyPrizeSettings(prizes[index]);
        saveCurrentBundle();
        updateStatus();
        renderPrizeList();
    }

    function initPrizeSelector() {
        if (!els.prizeSelector) return;
        els.prizeSelector.innerHTML = "";
        prizes.forEach((prize, index) => {
            const opt = document.createElement("option");
            opt.value = String(index);
            opt.textContent = `${prize.name}（剩 ${prize.count}/${prize.totalCount}）`;
            els.prizeSelector.appendChild(opt);
        });
        if (state.currentPrizeIndex >= prizes.length) {
            state.currentPrizeIndex = Math.max(0, prizes.length - 1);
        }
        els.prizeSelector.value = String(state.currentPrizeIndex);
        renderPrizeList();
    }

    function renderPrizeList() {
        if (!els.prizeList) return;
        els.prizeList.innerHTML = "";
        if (els.prizeCount) els.prizeCount.textContent = String(prizes.length);
        if (!prizes.length) {
            els.prizeList.innerHTML = '<div class="prize-list-item" style="justify-content:center;opacity:0.5">暂无奖项</div>';
            return;
        }
        prizes.forEach((prize, index) => {
            const item = document.createElement("div");
            item.className = "prize-list-item";
            if (index === state.currentPrizeIndex) item.classList.add("is-current");

            const name = document.createElement("div");
            name.className = "prize-list-item-name";
            name.textContent = `${prize.isGrand ? "👑 " : ""}${prize.name}`;
            name.title = `${prize.name} | 总额 ${prize.totalCount} · 已发 ${prize.issuedCount} · 剩余 ${prize.count}`;

            const count = document.createElement("div");
            count.className = "prize-list-item-count";
            count.textContent = `${prize.count}/${prize.totalCount}`;

            const actions = document.createElement("div");
            actions.className = "prize-list-item-actions";

            const useBtn = document.createElement("button");
            useBtn.type = "button";
            useBtn.className = "prize-list-item-btn";
            useBtn.textContent = "▶";
            useBtn.title = "切换为此奖项";
            useBtn.onclick = (e) => { e.stopPropagation(); switchToPrizeIndex(index); };

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "prize-list-item-btn";
            editBtn.textContent = "✎";
            editBtn.title = "编辑奖项";
            editBtn.onclick = (e) => { e.stopPropagation(); startEditPrize(index); };

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "prize-list-item-btn danger";
            delBtn.textContent = "×";
            delBtn.title = "删除奖项";
            delBtn.onclick = async (e) => {
                e.stopPropagation();
                if (prize.issuedCount > 0) {
                    showToast("该奖项已有中奖记录，请先撤销后再删除", "warning");
                    return;
                }
                const ok = await showConfirm("删除奖项", `确定删除「${prize.name}」？`, { okText: "删除", danger: true });
                if (!ok) return;
                prizes.splice(index, 1);
                if (state.currentPrizeIndex >= prizes.length) state.currentPrizeIndex = Math.max(0, prizes.length - 1);
                saveCurrentBundle();
                await savePrizeConfigFile(prizes);
                initPrizeSelector();
                updateStatus();
            };

            actions.append(useBtn);
            if (state.mode !== "live") actions.append(editBtn, delBtn);
            item.append(name, count, actions);
            els.prizeList.appendChild(item);
        });
    }

    function resetPrizeForm() {
        els.editPrizeIndex.value = "";
        els.prizeFormTitle.textContent = "➕ 新增奖项";
        els.cancelEditPrizeBtn.setAttribute("hidden", "");
        els.addPrizeBtn.textContent = "添加并保存配置";
        els.addPrizeName.value = "";
        els.addPrizeCount.value = "1";
        els.addPrizeDrawCount.value = "3";
        els.addPrizePreset.value = "standard";
        els.addPrizeGrand.checked = false;
        els.addPrizePoster.value = "";
        els.addPrizeBlacklist.value = "";
        els.addPrizeExcludedIds.value = "";
    }

    function startEditPrize(index) {
        const p = prizes[index];
        if (!p) return;
        els.editPrizeIndex.value = String(index);
        els.prizeFormTitle.textContent = `✎ 编辑奖项（已发 ${p.issuedCount}）`;
        els.cancelEditPrizeBtn.removeAttribute("hidden");
        els.addPrizeBtn.textContent = "保存奖项修改";
        els.addPrizeName.value = p.name;
        els.addPrizeCount.value = String(p.totalCount);
        els.addPrizeDrawCount.value = String(p.drawCount || 1);
        els.addPrizePreset.value = p.preset || "standard";
        els.addPrizeGrand.checked = !!p.isGrand;
        els.addPrizePoster.value = p.posterUrl || "";
        els.addPrizeBlacklist.value = (p.excludedGroups || []).join(", ");
        els.addPrizeExcludedIds.value = (p.excludedIds || []).join(", ");
        document.getElementById("prize-editor-group")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function updateStatus() {
        const prize = getCurrentPrize();
        const elig = getEligibility(prize);
        const nextIdx = findNextAvailablePrizeIndex(state.currentPrizeIndex);
        const nextPrize = nextIdx >= 0 ? prizes[nextIdx] : null;

        const statPrize = document.getElementById("stat-current-prize");
        const statLeft = document.getElementById("stat-prize-left");
        const statPool = document.getElementById("stat-pool-count");
        const statNext = document.getElementById("stat-next-prize");
        if (statPrize) {
            statPrize.textContent = prize?.name || "—";
            statPrize.title = prize?.name || "";
        }
        if (statLeft) statLeft.textContent = prize ? `${prize.count} / ${prize.totalCount}` : "0 / 0";
        if (statPool) statPool.textContent = String(elig.pool.length);
        if (statNext) statNext.textContent = nextPrize ? nextPrize.name : "无（压轴）";

        if (els.sidebarPrizeTotal) els.sidebarPrizeTotal.textContent = String(prize?.totalCount ?? 0);
        if (els.sidebarPrizeIssued) els.sidebarPrizeIssued.textContent = String(prize?.issuedCount ?? 0);
        if (els.sidebarPrizeLeft) els.sidebarPrizeLeft.textContent = String(prize?.count ?? 0);
        if (els.totalParticipantsCount) els.totalParticipantsCount.textContent = String(state.participants.length);
        if (els.totalWinnersCount) els.totalWinnersCount.textContent = String(state.winners.length);

        if (els.eligibilityPreview) {
            const filters = [];
            if (elig.excludedByWon > 0) filters.push(`已中奖过滤 ${elig.excludedByWon}`);
            if (elig.excludedByGroup > 0) filters.push(`分组排除 ${elig.excludedByGroup}`);
            if (elig.excludedById > 0) filters.push(`指定工号排除 ${elig.excludedById}`);
            const warn = prize && (state.allowRepeatWinner ? Math.min(prize.drawCount,prize.count) : prize.count) > elig.pool.length && state.participants.length > 0
                ? " ⚠️ 剩余名额大于有效奖池"
                : "";
            els.eligibilityPreview.innerHTML = `有效奖池：<strong>${elig.pool.length}</strong> 人${filters.length ? `（${filters.join(" / ")}）` : ""}${warn}`;
        }

        // 待机奖品海报条
        if (els.idlePosterStrip) {
            const shouldShow = state.showIdlePoster && state.phase === "idle" && !state.isContinuousSpinning && !!prize;
            if (shouldShow) {
                els.idlePosterStrip.removeAttribute("hidden");
                els.idlePosterPill.textContent = prize.isGrand ? "👑 压轴特等奖" : (PROGRAM_PRESETS[prize.preset]?.label || "即将抽取");
                els.idlePosterTitle.textContent = prize.name;
                els.idlePosterRule.textContent = buildPublicRuleSummary(prize, elig);
                if (prize.posterUrl) {
                    els.idlePosterImg.src = prize.posterUrl;
                    els.idlePosterImg.removeAttribute("hidden");
                } else {
                    els.idlePosterImg.setAttribute("hidden", "");
                }
            } else {
                els.idlePosterStrip.setAttribute("hidden", "");
            }
        }

        if (els.prizeSelector && els.prizeSelector.options[state.currentPrizeIndex] && prize) {
            els.prizeSelector.options[state.currentPrizeIndex].textContent = `${prize.name}（剩 ${prize.count}/${prize.totalCount}）`;
        }

        updateButtonStatus(elig.pool.length, nextIdx);
        const formal = state.mode === "live";
        const blocked = live.blocked || liveError || (formal && !live.owns);
        if (blocked || invalidRoster || loadingRoster || !initialized) {
            els.actionBtn.disabled = true;
            els.actionBtn.textContent = blocked ? (live.uncertain || liveError ? "正在核对本轮" : live.busy ? "正在保存" : "备用控台 · 只读") : "请核对名单";
        }
        document.querySelectorAll("#prize-editor-group input,#prize-editor-group button,#prize-editor-group select,#excel-upload,#allow-repeat-winner,#load-sample-btn,#import-json,#clear-winners-btn,#machine-count,#sealed-mode,#custom-title-input").forEach(n=>n.disabled=formal || locked());
        els.machineCountInput.disabled = formal || locked();
        els.prizeSelector.disabled = blocked || locked();
        els.sidebarToggle.disabled = locked();
        els.openLiveHandoffBtn.disabled = locked() || invalidRoster || loadingRoster;
        els.nextPrizeBtn.disabled ||= blocked;
        if (rosterLabel) els.fileNameDisplay.textContent = rosterLabel;
        if (restoredLegacy) {
            els.actionBtn.disabled = true;
            els.actionBtn.textContent = "旧进度已恢复 · 核对后开启正式场";
        }
        if (live.book?.sealed) {
            els.eligibilityPreview.textContent="已封存 · 依据开场时的资格池分配";
            el("idle-poster-rule").textContent="已封存 · 按节目单揭晓";
            el("stat-pool-count").textContent="已封存";
        }
        els.createBackupBtn.disabled = formal && !live.owns;
        el("take-control").hidden = !formal || live.owns;
        el("director-open").disabled = locked() && state.phase!=="awarding";
        el("awarding-finish-btn").disabled = blocked;
        el("awarding-close-icon").disabled = blocked;
        document.body.dataset.phase = state.phase;
        director?.update();
        requestAnimationFrame(resizeMachine);
        broadcastStage();
    }

    function updateButtonStatus(validPoolCount, nextIdx) {
        const prize = getCurrentPrize();
        const prefix = state.mode === "rehearsal" ? "彩排试抽" : "开始抽取";
        els.actionBtn.classList.remove("is-guide", "is-stop");

        if (els.nextPrizeBtn) {
            els.nextPrizeBtn.disabled = state.isSpinning || state.isContinuousSpinning || state.phase === "awarding" || nextIdx < 0;
        }
        if (els.quickRevealBtn) {
            const showRush = state.isSpinning || (state.isContinuousSpinning && !!stepDrawState);
            if (showRush) els.quickRevealBtn.removeAttribute("hidden");
            else els.quickRevealBtn.setAttribute("hidden", "");
        }

        if (state.isSpinning) {
            els.actionBtn.disabled = true;
            els.actionBtn.textContent = "抽奖进行中...";
            delete els.actionBtn.dataset.mode;
            return;
        }
        if (state.isContinuousSpinning) {
            els.actionBtn.disabled = false;
            els.actionBtn.classList.add("is-stop");
            els.actionBtn.textContent = state.hotkeyContinuousPress ? "⏹ 逐位叫停" : "⏹ 停止揭晓";
            delete els.actionBtn.dataset.mode;
            return;
        }
        if (state.participants.length === 0) {
            els.actionBtn.disabled = false;
            els.actionBtn.classList.add("is-guide");
            els.actionBtn.textContent = "📂 导入名单或加载演示数据";
            els.actionBtn.dataset.mode = "import-guide";
            return;
        }
        if (!prize || prize.count <= 0) {
            els.actionBtn.disabled = true;
            els.actionBtn.textContent = nextIdx >= 0 ? "本奖项已抽完（请按 N 切下一奖）" : "🎉 全部奖项已抽完";
            delete els.actionBtn.dataset.mode;
            return;
        }
        if (validPoolCount === 0 || (live.book && validPoolCount < Math.min(prize.drawCount,prize.count))) {
            els.actionBtn.disabled = true;
            els.actionBtn.textContent = "有效奖池不足 · 请核对资格或切换奖项";
            delete els.actionBtn.dataset.mode;
            return;
        }

        els.actionBtn.disabled = false;
        const hk = state.hotkeyEnabled && state.hotkeyKey ? ` [${state.hotkeyKey}]` : "";
        els.actionBtn.textContent = `${prefix} ${prize.name}${hk}`;
        delete els.actionBtn.dataset.mode;
    }

    function setStepFeedback(text) {
        if (!els.stepFeedbackPill) return;
        if (!text) {
            els.stepFeedbackPill.setAttribute("hidden", "");
            els.stepFeedbackPill.textContent = "";
        } else {
            els.stepFeedbackPill.removeAttribute("hidden");
            els.stepFeedbackPill.textContent = text;
        }
        broadcastStage(text);
    }

    // ====== 老虎机渲染与滚动引擎（支持催场立即中止并定格） ======
    function buildRowsHtml(rowCount) {
        const windows = () =>
            Array.from({ length: REEL_COUNT }, () =>
                '<div class="reel-window"><div class="reel main-reel"><div class="reel-container"></div></div></div>'
            ).join("");
        let html = "";
        for (let i = 0; i < rowCount; i++) {
            html += `<div class="slot-row" data-row-index="${i}"><div class="reel-frame reel-frame-grid">${windows()}<div class="payline"></div></div></div>`;
        }
        return `<div class="big-slot-machine"><div class="slot-rows-container">${html}</div></div>`;
    }

    function fillReelStrip(reelEl, repeatCount, firstChar) {
        const container = reelEl.querySelector(".reel-container");
        container.innerHTML = "";
        const baseChars = Array.from({ length: repeatCount }, () => randomChar());
        if (firstChar != null && baseChars.length > 0) baseChars[0] = firstChar;
        const frag = document.createDocumentFragment();
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < baseChars.length; i++) {
                const div = document.createElement("div");
                div.className = "reel-item";
                div.textContent = baseChars[i];
                frag.appendChild(div);
            }
        }
        container.appendChild(frag);
        reelEl.style.transition = "none";
        reelEl.style.transform = "translateY(0)";
    }

    function resizeMachine() {
        const container = els.machinesContainer;
        const machine = container?.querySelector(".big-slot-machine");
        if (!container || !machine) return;
        if (el("top-controls")) {
            const toolbar = el("top-controls");
            const cutoff = Math.ceil(Math.max(toolbar.getBoundingClientRect().bottom, els.rehearsalBanner.getBoundingClientRect().bottom)) + 7;
            document.body.style.setProperty("--controls-cutoff",cutoff+"px");
        }
        const header = document.querySelector("#page-draw header");
        if (header) header.style.display = "";
        machine.style.transform = "none";
        const mw = machine.offsetWidth;
        const mh = machine.offsetHeight;
        let cw = container.clientWidth;
        let ch = container.clientHeight;
        if (!mw || !mh) return;
        let scaleX = cw / mw;
        let scaleY = ch / mh;
        if (header && scaleY < 0.54) {
            header.style.display = "none";
            ch = container.clientHeight;
            cw = container.clientWidth;
            scaleX = cw / mw;
            scaleY = ch / mh;
        }
        const scale = Math.min(scaleX, scaleY) * 0.92;
        const btnScale = Math.max(0.85, Math.min(1.06, scale));
        document.documentElement.style.setProperty("--spin-button-scale", btnScale.toFixed(3));
        machine.style.transformOrigin = "center center";
        machine.style.transform = `scale(${scale})`;
    }

    function renderMachines(count, withTransition = false) {
        const mount = () => {
            els.machinesContainer.innerHTML = buildRowsHtml(count);
            state.machines = Array.from(els.machinesContainer.querySelectorAll(".slot-row")).map((row) => {
                const mainReels = Array.from(row.querySelectorAll(".main-reel"));
                mainReels.forEach((r) => {
                    fillReelStrip(r, MAIN_REPEAT, randomChar());
                    r.classList.add("idle-mode");
                });
                return { root: row, frame: row.querySelector(".reel-frame-grid"), mainReels };
            });
            setTimeout(resizeMachine, 0);
        };
        if (withTransition) {
            return new Promise((resolve) => {
                els.machinesContainer.classList.add("machines-transition-out");
                setTimeout(() => {
                    mount();
                    els.machinesContainer.classList.remove("machines-transition-out");
                    els.machinesContainer.classList.add("machines-transition-in");
                    setTimeout(() => {
                        els.machinesContainer.classList.remove("machines-transition-in");
                        resolve();
                    }, 200);
                }, 140);
            });
        }
        mount();
        return Promise.resolve();
    }

    function resetMainReels() {
        state.machines.forEach((m) => {
            m.frame?.classList.remove("is-locked-row");
            m.mainReels.forEach((r) => fillReelStrip(r, MAIN_REPEAT, randomChar()));
        });
    }

    function ensureIdleSpin() {
        state.machines.forEach((m) => {
            m.frame?.classList.remove("is-locked-row");
            m.mainReels.forEach((r) => r.classList.add("idle-mode"));
        });
    }

    function snapMachinesToWinners(winners) {
        state.machines.forEach((m, idx) => {
            const w = winners[idx];
            if (!w) return;
            const chars = normalizeIdTo8(w.reelCode || w.id).split("");
            m.mainReels.forEach((r, ri) => {
                r.classList.remove("idle-mode");
                fillReelStrip(r, MAIN_REPEAT, chars[ri] || "0");
            });
            m.frame?.classList.add("is-locked-row");
        });
    }

    function clearSpinTimers() {
        activeSpinTimers.forEach((t) => window.clearTimeout(t));
        activeSpinTimers = [];
    }

    function getReelItemHeight(reelEl) {
        const item = reelEl.querySelector(".reel-item");
        if (item && item.offsetHeight > 0) return Math.round(item.offsetHeight);
        return MAIN_ITEM_HEIGHT;
    }

    async function spinReels(machine, targetChars, drawMode, reelIndices, options = {}) {
        if (!machine || activeSpinAborted) return;
        const indices = reelIndices.filter((i) => i >= 0 && i < REEL_COUNT);
        if (!indices.length) return;

        const speedMult = Number.isFinite(Number(options?.speedMult)) ? Math.max(0.25, Number(options.speedMult)) : 1;
        const baseDuration = Math.max(120, Math.floor(Math.max(1800, state.spinDuration * 1000 - 2600) / speedMult));
        const isAllSync = drawMode === "all-sync";
        const itemHeight = getReelItemHeight(machine.mainReels[0]);
        const REEL_DELAY_MS = isAllSync ? 0 : Math.max(0, Math.floor(ANIM_CONFIG.REEL_DELAY_MS / speedMult));

        const targetPos = [], overshootPos = [], durations = [], delays = [], reboundDur = [], holdTimes = [], bounceStarts = [], settleOffsets = [], settleDur = [];

        indices.forEach((reelIndex) => {
            const reel = machine.mainReels[reelIndex];
            const container = reel.querySelector(".reel-container");
            const startChar = container.lastElementChild?.textContent || randomChar();
            const safeStart = Math.max(0, CHAR_SET.indexOf(startChar));
            const safeTarget = Math.max(0, CHAR_SET.indexOf(targetChars[reelIndex] ?? "0"));
            const currentCount = container.querySelectorAll(".reel-item").length;

            let extra = reelIndex * REEL_DELAY_MS;
            if (!isAllSync) {
                if (reelIndex === REEL_COUNT - 3) extra += ANIM_CONFIG.REEL_EXTRA_END_3;
                if (reelIndex === REEL_COUNT - 2) extra += ANIM_CONFIG.REEL_EXTRA_END_2;
                if (reelIndex === REEL_COUNT - 1) extra += ANIM_CONFIG.REEL_EXTRA_END_1 + ANIM_CONFIG.LAST_REEL_EXTRA_MS;
            }
            const totalDur = state.finale ? [4800,5300,5800,6300,6800,7300,7900,9380][reelIndex]
                : Math.max(60, Math.floor(baseDuration + extra));
            durations[reelIndex] = totalDur;

            const minSpin = Math.max(18, Math.floor(totalDur / ANIM_CONFIG.SPEED_FACTOR));
            const LEN = CHAR_SET.length;
            let spinLen = (safeTarget - safeStart + LEN) % LEN;
            while (spinLen < minSpin) spinLen += LEN;

            const frag = document.createDocumentFragment();
            for (let i = 1; i <= spinLen; i++) {
                const div = document.createElement("div");
                div.className = i === spinLen ? "reel-item reel-target" : "reel-item";
                div.textContent = CHAR_SET[(safeStart + i) % LEN];
                frag.appendChild(div);
            }
            for (let k = 1; k <= 4; k++) {
                const div = document.createElement("div");
                div.className = "reel-item reel-extra";
                div.textContent = CHAR_SET[(safeTarget + k) % LEN];
                frag.appendChild(div);
            }
            reel.classList.remove("idle-mode");
            void reel.offsetHeight;
            container.appendChild(frag);

            const finalPos = -((currentCount + spinLen - 1) * itemHeight);
            targetPos[reelIndex] = finalPos;
            overshootPos[reelIndex] = finalPos - (ANIM_CONFIG.OVERSHOOT_MIN + Math.random() * ANIM_CONFIG.OVERSHOOT_RANGE) * itemHeight;
            delays[reelIndex] = Math.max(0, Math.floor(ANIM_CONFIG.DOM_START_DELAY_MS / speedMult));

            let rDur = ANIM_CONFIG.REBOUND_MIN_MS + Math.floor(Math.random() * ANIM_CONFIG.REBOUND_RANGE_MS);
            if (reelIndex === REEL_COUNT - 2) rDur = Math.floor(rDur * ANIM_CONFIG.REBOUND_END_MULT_2);
            if (reelIndex === REEL_COUNT - 1) rDur = Math.floor(rDur * ANIM_CONFIG.REBOUND_END_MULT_1);
            reboundDur[reelIndex] = Math.max(1, Math.floor(rDur / speedMult));

            let hold = ANIM_CONFIG.HOLD_BASE - reelIndex * ANIM_CONFIG.HOLD_STEP + Math.floor(Math.random() * ANIM_CONFIG.HOLD_JITTER);
            if (reelIndex >= REEL_COUNT - 2) hold -= ANIM_CONFIG.HOLD_END_REDUCTION;
            holdTimes[reelIndex] = Math.max(ANIM_CONFIG.HOLD_MIN, Math.floor((hold * ANIM_CONFIG.HOLD_SCALE) / speedMult));

            settleOffsets[reelIndex] = (0.06 + Math.random() * 0.04) * itemHeight;
            settleDur[reelIndex] = Math.max(1, Math.floor(((ANIM_CONFIG.SETTLE_MIN_MS + Math.random() * ANIM_CONFIG.SETTLE_RANGE_MS) * ANIM_CONFIG.FINAL_SETTLE_SPEED_MULT) / speedMult));
        });

        let maxOvershootEnd = 0;
        indices.forEach((i) => { maxOvershootEnd = Math.max(maxOvershootEnd, (delays[i] || 0) + (durations[i] || 0)); });
        const maxWait = Math.max(0, Math.floor(ANIM_CONFIG.MAX_WAIT_MS / speedMult));
        indices.forEach((i) => {
            const overEnd = (delays[i] || 0) + (durations[i] || 0);
            const minStart = overEnd + 20;
            bounceStarts[i] = Math.min(minStart + (holdTimes[i] || 0), Math.max(minStart, maxOvershootEnd - maxWait));
        });

        let maxEnd = 0;
        indices.forEach((reelIndex) => {
            const reel = machine.mainReels[reelIndex];
            void reel.offsetHeight;
            activeSpinTimers.push(window.setTimeout(() => {
                reel.style.transition = `transform ${durations[reelIndex]}ms cubic-bezier(0.1, 0.85, 0.25, 1)`;
                reel.style.transform = `translateY(${overshootPos[reelIndex]}px)`;
            }, delays[reelIndex]));

            activeSpinTimers.push(window.setTimeout(() => {
                reel.style.transition = `transform ${reboundDur[reelIndex]}ms cubic-bezier(0.22, 0.9, 0.1, 1)`;
                reel.style.transform = `translateY(${targetPos[reelIndex] + settleOffsets[reelIndex]}px)`;
                audio?.playRebound({ isFinal: reelIndex === REEL_COUNT - 1 });
            }, bounceStarts[reelIndex]));

            const settleStart = bounceStarts[reelIndex] + reboundDur[reelIndex];
            activeSpinTimers.push(window.setTimeout(() => {
                reel.style.transition = `transform ${settleDur[reelIndex]}ms cubic-bezier(0.2, 0.85, 0.3, 1)`;
                reel.style.transform = `translateY(${targetPos[reelIndex]}px)`;
                if (reelIndex === REEL_COUNT - 1) {
                    machine.frame?.classList.add("is-locked-row");
                }
            }, settleStart));

            maxEnd = Math.max(maxEnd, settleStart + settleDur[reelIndex]);
        });

        return new Promise((resolve) => {
            spinWaiters.add(resolve);
            activeSpinTimers.push(window.setTimeout(() => {
                spinWaiters.delete(resolve);
                resolve();
            }, maxEnd + 160));
        });
    }

    // ====== 先落盘再揭晓（正式场原子提交 + 幂等恢复） ======
    async function preCommitRound(prize, winners, elig) {
        if (state.mode === "live") {
            if (!live.owns || liveError) throw new Error("正式场暂停，请先核对本轮");
            const result = await live.send("draw",{prizeId:prize.id});
            adoptLive(result);
            winners.splice(0, winners.length, ...result.activeRound.winners);
            return result.activeRound;
        }
        const roundId = makeId("reh");
        const now = Date.now();
        const ruleSummary = buildPublicRuleSummary(prize, elig);
        const seats = winners.map((w, seatIndex) => ({
            seatIndex,
            winner: {
                id: String(w.id),
                name: String(w.name),
                department: String(w.department || ""),
                group: w.group ?? 0,
                reelCode: w.reelCode || normalizeIdTo8(w.id),
                phoneMasked: w.phoneMasked || ""
            },
            status: "pending",
            redrawHistory: []
        }));

        const roundObj = {
            roundId,
            timestamp: now,
            mode: state.mode,
            prizeId: prize.id,
            prizeName: prize.name,
            isGrand: !!prize.isGrand,
            allowRepeatWinner: !!state.allowRepeatWinner,
            rosterVersion: state.rosterVersion,
            validPoolCount: elig.pool.length,
            ruleSummary,
            seats
        };

        // 落盘后更新本地账目与状态（幂等防重）
        state.activeRound = roundObj;
        prize.issuedCount = (prize.issuedCount || 0) + winners.length;
        prize.count = Math.max(0, prize.totalCount - prize.issuedCount);

        state.history.push({
            id: roundId,
            type: "draw",
            timestamp: now,
            mode: state.mode,
            prizeId: prize.id,
            prizeName: prize.name,
            winners: seats.map((s) => s.winner),
            winnerCount: winners.length,
            validPoolCount: elig.pool.length,
            ruleSummary,
            allowRepeatWinner: !!state.allowRepeatWinner,
            undone: false
        });

        seats.forEach((s) => {
            state.winners.push({
                winner: s.winner,
                prizeName: prize.name,
                prizeId: prize.id,
                drawId: roundId,
                seatIndex: s.seatIndex,
                timestamp: now
            });
        });

        saveCurrentBundle();
        return roundObj;
    }

    // ====== 抽奖主流程 ======
    function startContinuousSpin() {
        if (locked() || live.blocked || invalidRoster || loadingRoster || liveError || !initialized) return;
        if (restoredLegacy) return showToast("历史进度已恢复，请先核对并开启正式场，或清空后重新彩排","warning");
        if (director?.cue || director?.paused || director?.replay) return showToast("请先在导播台结束过场、暂停或重播","warning");
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;
        const elig = getEligibility(prize);
        if (!elig.pool.length || (live.book && elig.pool.length < Math.min(prize.drawCount,prize.count))) {
            showToast("当前奖项有效奖池不足，无法开抽", "warning");
            return;
        }
        const count = Math.min(state.machineCount, prize.count, elig.pool.length);
        if (count !== state.machines.length) {
            state.machineCount = count;
            if (els.machineCountInput) els.machineCountInput.value = String(count);
            renderMachines(count); resetMainReels(); ensureIdleSpin();
        } else {
            resetMainReels();
            ensureIdleSpin();
        }
        state.finale = false;
        state.isContinuousSpinning = true;
        state.phase = "spinning";
        stepDrawState = null;
        activeSpinAborted = false;
        updateStatus();
        audio?.playLever();
        audio?.playSpin();
    }

    async function stopContinuousAndDraw(options = {}) {
        if (!state.isContinuousSpinning || state.isSpinning) return;
        state.isContinuousSpinning = false;
        stepDrawState = null;
        await executeDraw(options);
    }

    async function executeDraw(options = {}) {
        if (state.blackout || state.isSpinning || live.blocked || liveError) return;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;
        const elig = getEligibility(prize);
        if (!elig.pool.length) {
            showToast("当前奖项有效奖池为空", "warning");
            return;
        }
        const count = Math.min(state.machineCount, prize.count, elig.pool.length);
        if (count !== state.machines.length) {
            state.machineCount = count;
            if (els.machineCountInput) els.machineCountInput.value = String(count);
            await renderMachines(count, true);
        }

        const winners = state.mode === "live" ? [] : shuffleArray(elig.pool).slice(0, count);
        let roundObj;
        try {
            roundObj = await preCommitRound(prize, winners, elig);
        } catch (err) {
            showToast(err.message || "本轮提交失败", "error", 4500);
            state.phase = "idle";
            audio?.stopSpin(true);
            updateStatus();
            return;
        }

        state.isSpinning = true;
        state.phase = "spinning";
        activeSpinAborted = false;
        updateStatus();
        audio?.playSpin();

        const speedMult = director?.rush ? FAST_STOP_SPEED_MULT : (Number.isFinite(options?.speedMult) ? options.speedMult : 1);
        state.finale = !!prize.isGrand && winners.length === 1 && speedMult === 1;
        if (state.finale) {
            broadcastStage("最后一份幸运");
            audio?.setRevealDuck(true);
            audio?.playSynthRatchet(155, .55);
            activeSpinTimers.push(setTimeout(()=>{audio?.stopSpin(true);audio?.setRevealDuck(true);},8450));
            activeSpinTimers.push(setTimeout(()=>audio?.playRebound({isFinal:true,force:true}),9550));
        }
        const targetList = winners.map((w) => normalizeIdTo8(w.reelCode || w.id).split(""));

        if (state.drawMode === "row-sequence") {
            for (let i = 0; i < winners.length; i++) {
                if (activeSpinAborted) break;
                setStepFeedback(`正在揭晓第 ${i + 1} / ${winners.length} 位幸运儿...`);
                await spinReels(state.machines[i], targetList[i], state.drawMode, ALL_REEL_INDEXES, { speedMult });
            }
        } else {
            setStepFeedback(`正在同时揭晓 ${winners.length} 位幸运儿...`);
            await Promise.all(
                winners.map((w, idx) => spinReels(state.machines[idx], targetList[idx], state.drawMode, ALL_REEL_INDEXES, { speedMult }))
            );
        }

        if (!activeSpinAborted && state.activeRound === roundObj) enterAwardingPhase(roundObj);
    }

    // ⚡ 催场直出（Q 键 / 按钮）：1 秒内收音并直接展示已落盘结果
    function triggerQuickReveal() {
        if (state.blackout || live.blocked || (!state.activeRound && !stepDrawState)) return;
        activeSpinAborted = true;
        clearSpinTimers();
        for (const resolve of spinWaiters) resolve();
        spinWaiters.clear();
        const roundObj = state.activeRound || stepDrawState?.roundObj;
        stepDrawState = null;
        if (roundObj) {
            snapMachinesToWinners(roundObj.seats.map((s) => s.winner));
            enterAwardingPhase(roundObj);
            showToast("⚡ 已按催场直出显示本轮已落盘结果", "info", 1800);
        }
    }

    // 连续点按逐位/逐行模式（含即时进度回执 + 预落盘）
    async function handleStepDrawPress() {
        if (stepDrawBusy) {
            setStepFeedback("⏳ 当前位正在落锁，请稍候半拍再按");
            return;
        }
        stepDrawBusy = true;
        try {
            if (!stepDrawState) {
                const prize = getCurrentPrize();
                const elig = getEligibility(prize);
                const count = Math.min(state.machineCount, prize.count, elig.pool.length);
                const winners = state.mode === "live" ? [] : shuffleArray(elig.pool).slice(0, count);
                const roundObj = await preCommitRound(prize, winners, elig);
                stepDrawState = {
                    roundObj,
                    winners,
                    targets: winners.map((w) => normalizeIdTo8(w.reelCode || w.id).split("")),
                    mode: state.drawMode,
                    rowIndex: 0,
                    colIndex: 0,
                    reelIndex: 0
                };
                updateStatus();
            }

            const s = stepDrawState;
            if (s.mode === "row-sequence") {
                setStepFeedback(`✓ 已接收 · 正在停第 ${s.rowIndex + 1} 人 / 第 ${s.reelIndex + 1} 位`);
                await spinReels(state.machines[s.rowIndex], s.targets[s.rowIndex], s.mode, [s.reelIndex], { speedMult: FAST_STOP_SPEED_MULT });
                s.reelIndex += 1;
                if (s.reelIndex >= REEL_COUNT) { s.reelIndex = 0; s.rowIndex += 1; }
                if (s.rowIndex >= s.winners.length) {
                    const r = s.roundObj;
                    stepDrawState = null;
                    enterAwardingPhase(r);
                } else {
                    setStepFeedback(`就绪 · 下一次按键将停第 ${s.rowIndex + 1} 人 / 第 ${s.reelIndex + 1} 位`);
                }
            } else if (s.mode === "multi-stagger") {
                setStepFeedback(`✓ 已接收 · 正在停第 ${s.colIndex + 1} / ${REEL_COUNT} 列`);
                await Promise.all(state.machines.map((m, idx) => spinReels(m, s.targets[idx], s.mode, [s.colIndex], { speedMult: FAST_STOP_SPEED_MULT })));
                s.colIndex += 1;
                if (s.colIndex >= REEL_COUNT) {
                    const r = s.roundObj;
                    stepDrawState = null;
                    enterAwardingPhase(r);
                } else {
                    setStepFeedback(`就绪 · 下一次按键将停第 ${s.colIndex + 1} / ${REEL_COUNT} 列`);
                }
            } else {
                setStepFeedback(`✓ 已接收 · 正在定格第 ${s.rowIndex + 1} / ${s.winners.length} 行`);
                await spinReels(state.machines[s.rowIndex], s.targets[s.rowIndex], s.mode, ALL_REEL_INDEXES, { speedMult: FAST_STOP_SPEED_MULT });
                s.rowIndex += 1;
                if (s.rowIndex >= s.winners.length) {
                    const r = s.roundObj;
                    stepDrawState = null;
                    enterAwardingPhase(r);
                } else {
                    setStepFeedback(`就绪 · 下一次按键将定格第 ${s.rowIndex + 1} / ${s.winners.length} 行`);
                }
            }
        } catch (err) {
            showToast(err.message || "点按提交失败", "error");
        } finally {
            stepDrawBusy = false;
        }
    }

    // ====== 揭晓与请上台领奖阶段（支持特等奖全屏卡 + 缺席单席补抽） ======
    function enterAwardingPhase(roundObj) {
        if (!roundObj || state.phase === "awarding" || state.activeRound !== roundObj) return;
        state.isSpinning = false;
        state.isContinuousSpinning = false;
        state.phase = "awarding";
        state.finale = false;
        clearSpinTimers();
        state.activeRound = roundObj;
        setStepFeedback("");

        audio?.stopSpin(true);
        audio?.playWin(!!roundObj.isGrand);

        renderAwardingModal(roundObj);
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();
        updateStatus();
        fireConfetti(!!roundObj.isGrand);
    }

    function renderAwardingModal(roundObj) {
        if (!els.awardingOverlay || !roundObj) return;
        const seats = roundObj.seats || [];
        const isGrand = !!roundObj.isGrand && seats.length === 1;
        els.awardingCard.classList.toggle("is-grand-popup", isGrand);
        els.awardingTitle.textContent = isGrand
            ? `👑 ${roundObj.prizeName} 👑`
            : `🏆 ${roundObj.prizeName} · 请上台领奖 🏆`;
        els.awardingSubbar.textContent = isGrand
            ? "特等奖全屏留屏中 · 留足合影时间，导播确认后再推进下一轮"
            : "导播可逐人标记到场 / 代领 / 缺席；缺席席位支持单席补抽，其余席位不受影响";

        const peerWinners = seats.map((s) => s.winner);
        els.awardingBody.innerHTML = "";

        seats.forEach((seat) => {
            const disp = formatDisplay(seat.winner, peerWinners);
            const card = document.createElement("div");
            card.className = `award-seat-card status-${seat.status || "pending"}`;
            if (isGrand) card.classList.add("is-grand-seat");

            const nameEl = document.createElement("div");
            nameEl.className = "award-seat-name";
            nameEl.textContent = disp.name;

            const subEl = document.createElement("div");
            subEl.className = "award-seat-sub";
            subEl.textContent = [disp.subtitle || seat.winner.department, seat.winner.reelCode].filter(Boolean).join(" · ");

            const ctrl = document.createElement("div");
            ctrl.className = "seat-controls";
            [["present", "✓ 已到"], ["proxy", "↗ 代领"], ["absent", "✕ 缺席"],["waived","放弃"]].forEach(([st, label]) => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `seat-pill-btn${seat.status === st ? " is-active" : ""}`;
                btn.dataset.status = st;
                btn.textContent = label;
                btn.disabled = live.blocked || ["verified","claimed","waived"].includes(seat.status);
                btn.onclick = () => updateSeatStatus(roundObj, seat.seatIndex, st);
                ctrl.appendChild(btn);
            });

            card.append(nameEl, subEl, ctrl);

            if (["absent","waived"].includes(seat.status)) {
                const redrawBtn = document.createElement("button");
                redrawBtn.type = "button";
                redrawBtn.className = "seat-redraw-btn";
                redrawBtn.textContent = "🔄 单席补抽";
                redrawBtn.onclick = () => performSingleSeatRedraw(roundObj, seat.seatIndex);
                card.appendChild(redrawBtn);
            }

            els.awardingBody.appendChild(card);
        });

        els.awardingOverlay.classList.remove("hidden");
    }

    async function updateSeatStatus(roundObj, seatIndex, status) {
        const seat = roundObj.seats.find((s) => s.seatIndex === seatIndex);
        if (!seat) return;
        if (status==="waived" && !await showConfirm("确认放弃","此席位将记录为放弃，之后可单席补抽。")) return;
        if (state.mode === "live") {
            if (seat.status !== status) await command("seat", {roundId:roundObj.roundId, seatIndex, statusValue:status});
            return;
        }
        seat.status = status;
        saveCurrentBundle();
        renderAwardingModal(roundObj);
        broadcastStage();
    }

    async function performSingleSeatRedraw(roundObj, seatIndex) {
        if (state.mode === "live") {
            if (await showConfirm("缺席补抽","只替换本席，保留原中奖记录和其他席位。", {okText:"确认补抽"})) {
                await command("redraw", {roundId:roundObj.roundId, seatIndex, reason:roundObj.seats[seatIndex].status==="waived"?"主动放弃":"现场缺席"});
            }
            return;
        }
        const prize = prizes.find((p) => String(p.id) === String(roundObj.prizeId)) || getCurrentPrize();
        const elig = getEligibility(prize);
        if (!elig.pool.length) {
            showToast("奖池已无可用候选人，无法补抽", "error");
            return;
        }
        const skip = new Set(roundObj.seats.flatMap(s=>[s.winner.id,...s.redrawHistory.map(h=>h.previousWinner.id)]));
        const replacement = shuffleArray(elig.pool.filter(w=>!skip.has(w.id)))[0];
        if (!replacement) return showToast("无可用替补","warning");
        const seat = roundObj.seats.find((s) => s.seatIndex === seatIndex);
        if (!seat) return;

        const prevWinner = seat.winner;
        const cleanRep = {
            id: String(replacement.id),
            name: String(replacement.name),
            department: String(replacement.department || ""),
            group: replacement.group ?? 0,
            reelCode: replacement.reelCode || normalizeIdTo8(replacement.id),
            phoneMasked: replacement.phoneMasked || ""
        };

        // 只替换该席位，其他席位和净发放人数保持不变！
        seat.redrawHistory = seat.redrawHistory || [];
        seat.redrawHistory.push({ replacedAt: Date.now(), reason: "缺席单席补抽", previousWinner: prevWinner });
        seat.winner = cleanRep;
        seat.status = "pending";

        const wIdx = state.winners.findIndex((w) => w.drawId === roundObj.roundId && w.seatIndex === seatIndex);
        if (wIdx >= 0) {
            state.winners[wIdx] = { ...state.winners[wIdx], winner: cleanRep, timestamp: Date.now() };
        }
        state.history.push({
            id: makeId("redraw"),
            type: "redraw",
            timestamp: Date.now(),
            mode: state.mode,
            prizeId: roundObj.prizeId,
            prizeName: roundObj.prizeName,
            winners: [cleanRep],
            winnerCount: 1,
            note: `席位 #${seatIndex + 1} 缺席补抽（原：${prevWinner.name}）`
        });

        saveCurrentBundle();
        audio?.playWin(false);
        fireConfetti(false);
        renderAwardingModal(roundObj);
        renderWinnersUI();
        renderHistoryUI();
        updateStatus();
        showToast(`席位 #${seatIndex + 1} 已补抽：${cleanRep.name}`, "success");
    }

    async function finishAwardingPhase() {
        if (state.blackout || live.blocked || state.phase !== "awarding") return;
        state.photo = false;
        el("photo-mode").textContent = "合影模式";
        if (state.mode === "live") {
            if (!await command("finish")) return;
        }
        els.awardingOverlay?.classList.add("hidden");
        state.phase = "idle";
        state.activeRound = null;
        saveCurrentBundle();
        resetMainReels();
        ensureIdleSpin();
        updateStatus();
    }

    function fireConfetti(isGrand) {
        if (typeof confetti === "undefined") return;
        const count = state.liteMode ? 35 : isGrand ? 160 : 80;
        confetti({ particleCount: count, spread: isGrand ? 130 : 90, origin: { y: 0.65 }, zIndex: 2500 });
    }

    // ====== 彩排 -> 正式场一次性交接 ======
    function configuration() {
        const sequence=director?.order ?? prizes.map(p=>p.id);
        return {participants:state.participants, rosterVersion:state.rosterVersion,
            prizes:sequence.map(id=>prizes.find(p=>p.id===id)),
            allowRepeatWinner:state.allowRepeatWinner, settings:buildSettingsSnapshot(),
            invalid:invalidRoster || loadingRoster, sealed:el("sealed-mode").checked};
    }

    function syncBadge() {
        els.syncStatusBadge.classList.toggle("is-online",backendOnline && !live.uncertain);
        els.syncStatusText.textContent = live.uncertain ? "正在核对本轮" : !backendOnline ? "本机服务离线" :
            live.book ? (live.owns?"主控":"只读")+" · 第 "+live.book.rev+" 版" : "本地服务已连接";
    }

    function adoptLive(book, boot=false) {
        syncBadge();
        const previous = getCurrentPrize()?.id;
        const first = state.mode !== "live" || boot;
        state.mode = "live";
        state.liveLocked = true;
        state.participants = book.participants;
        state.winners = book.winners;
        state.history = [...book.history,...(book.corrections || []).map(event=>{
            const original = book.rounds.find(r=>r.roundId===event.roundId);
            const people = [event.previousId,event.winnerId].map(id=>book.participants.find(p=>p.id===id)).filter(Boolean);
            return {id:event.op, type:event.action, timestamp:event.timestamp, mode:"live",
                prizeName:original?.prizeName, winners:people, winnerCount:event.action==="undo"?original?.seats.length:1,
                note:(people.length?"原中奖人 → 替补 · ":"")+event.reason};
        })];
        state.rosterVersion = book.rosterVersion;
        state.activeRound = book.activeRound;
        rosterLabel = book.rosterVersion + " · 已锁定";
        invalidRoster = restoredLegacy = false;
        el("sealed-mode").checked = book.sealed;
        if (first) applySettingsObject(book.settings);
        localStorage.setItem("v5.official",book.session);
        prizes = book.prizes;
        const current = book.activeRound?.prizeId ?? (first ? prizes.find(p=>p.count)?.id : previous);
        state.currentPrizeIndex = Math.max(0,prizes.findIndex(p=>p.id===current));
        state.machineCount = book.activeRound?.seats.length || Math.min(getCurrentPrize().drawCount, getCurrentPrize().count || 1);
    }

    function renderBook(boot=false) {
        if (!live.book) return;
        adoptLive(live.book,boot);
        state.isContinuousSpinning = state.isSpinning = false;
        stepDrawState = null;
        state.phase = state.activeRound ? "awarding" : "idle";
        if (!state.activeRound) applyPrizeSettings(getCurrentPrize());
        syncControlsFromState();
        syncModeUI();
        initPrizeSelector();
        renderMachines(state.machineCount);
        renderHistoryUI();
        renderWinnersUI();
        el("onboarding-overlay").hidden = true;
        if (state.activeRound) {
            snapMachinesToWinners(state.activeRound.seats.map(s=>s.winner));
            renderAwardingModal(state.activeRound);
        } else els.awardingOverlay.classList.add("hidden");
        updateStatus();
    }

    async function command(action, data={}) {
        if (live.busy || live.uncertain || (live.blocked && action !== "takeover")) return false;
        try {
            const result = await live.send(action,data);
            liveError = false;
            if (result) renderBook(action === "restore" || action === "takeover");
            else if (action === "close") location.reload();
            return true;
        } catch (err) {
            showToast(err.message,"error",4800);
            updateStatus();
            return false;
        }
    }

    async function openLiveHandoffModal() {
        if (locked() || live.book || loadingRoster) return;
        els.handoffModal.hidden = false;
        els.handoffConfirm.disabled = true;
        els.handoffChecklist.textContent = "正在逐项核对…";
        opening = null;
        try {
            if (!backendOnline) throw new Error("请启动 v5 本机服务后开启正式场");
            const config = configuration();
            if (restoredLegacy) config.sealed = false;
            const report = await live.request("",{action:"check",config});
            opening = {config,ackRisk:report.warnings.length>0};
            const lines = [[state.customTitle,state.participants.length+" 人"],["名单",rosterLabel],
                ["规则",config.allowRepeatWinner?"允许跨轮重复":"不可重复中奖"],
                ["抽取方式",config.sealed?"开场先抽并封存，按节目揭晓":"逐轮现场抽取"],
                ["合计",report.total+" 份"],...report.pools.map(p=>[p.name,p.count+" 份 / "+p.size+" 人"]),
                ["名单和规则指纹",report.fingerprint.slice(0,16)],...report.warnings.map(w=>["风险",w])];
            if (restoredLegacy) lines.push(["旧进度","接续 "+state.winners.length+" 个席位，旧轮次仅记为迁入"]);
            els.handoffChecklist.innerHTML = lines.map(([a,b])=>'<div class="handoff-row"><span>'+safe(a)+'</span><strong>'+safe(b)+'</strong></div>').join("");
            els.handoffConfirm.textContent = report.warnings.length ? "知晓风险并开场" : "确认开启正式场";
            els.handoffConfirm.disabled = false;
        } catch(err) { els.handoffChecklist.textContent = err.message; }
    }

    async function confirmLiveHandoff() {
        if (!opening || locked() || live.book || invalidRoster || loadingRoster) return;
        els.handoffConfirm.disabled = true;
        if (restoredLegacy) opening.config.winners = state.winners;
        if (await command(restoredLegacy ? "migrate" : "open",opening)) {
            els.handoffModal.hidden = true;
            closeSidebar();
            showToast("正式场已锁定，备用控台只读","success");
        } else els.handoffConfirm.disabled = false;
    }

    // ====== 中奖名单 & 历史记录 ======
    function renderWinnersUI() {
        if (!els.winnersList) return;
        els.winnersList.innerHTML = "";
        const prevFilter = els.winnersFilterSelect?.value || "";
        const prizeNames = Array.from(new Set(state.winners.map((w) => w.prizeName).filter(Boolean)));
        if (els.winnersFilterSelect) {
            els.winnersFilterSelect.innerHTML = '<option value="">全部奖项</option>';
            prizeNames.forEach((n) => {
                const o = document.createElement("option");
                o.value = n; o.textContent = n;
                els.winnersFilterSelect.appendChild(o);
            });
            els.winnersFilterSelect.value = prizeNames.includes(prevFilter) ? prevFilter : "";
            winnersFilterPrize = els.winnersFilterSelect.value;
        }

        if (els.winnersPageCount) els.winnersPageCount.textContent = `${state.winners.length} 人`;
        if (!state.winners.length) {
            els.winnersList.innerHTML = '<div class="empty-state"><div class="empty-state-icon">🎯</div><div class="empty-state-title">还没有中奖名单</div><div class="empty-state-desc">完成第一轮抽奖后，名单会按奖项分组展示在这里</div></div>';
            return;
        }

        const q = winnersSearchQuery.trim().toLowerCase();
        const filtered = state.winners.filter((rec) => {
            if (winnersFilterPrize && rec.prizeName !== winnersFilterPrize) return false;
            if (!q) return true;
            const hay = `${rec.winner?.name || ""} ${rec.winner?.department || ""} ${rec.winner?.id || ""}`.toLowerCase();
            return hay.includes(q);
        });

        const groups = new Map();
        filtered.forEach((r) => {
            const k = r.prizeName || "未分类";
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        });

        const allPeerWinners = state.winners.map((w) => w.winner);
        groups.forEach((list, pName) => {
            const group = document.createElement("div");
            group.className = "prize-group";
            group.innerHTML = `<div class="prize-group-title"><span>${safe(pName)}</span><span class="prize-group-count">${list.length} 人</span></div>`;
            const content = document.createElement("div");
            content.className = "prize-group-content";

            [...list].reverse().forEach((rec) => {
                const disp = formatDisplay(rec.winner, allPeerWinners);
                const div = document.createElement("div");
                div.className = "winner-card";
                const b = document.createElement("b");
                b.textContent = disp.name;
                const small = document.createElement("small");
                small.textContent = disp.subtitle || rec.winner.id;
                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "winner-card-delete";
                delBtn.textContent = "×";
                delBtn.title = "移除此中奖者并回补名额";
                delBtn.onclick = async (e) => {
                    e.stopPropagation();
                    const ok = await showConfirm("移除中奖者", `确定移除「${rec.winner.name}」？奖项剩余名额将自动 +1。`, { okText: "移除", danger: true });
                    if (ok) removeWinner(rec);
                };
                div.append(b, small);
                if (state.mode !== "live") div.append(delBtn);
                content.appendChild(div);
            });
            group.appendChild(content);
            els.winnersList.appendChild(group);
        });
    }

    function removeWinner(rec) {
        const idx = state.winners.indexOf(rec);
        if (idx < 0) return;
        state.winners.splice(idx, 1);
        reconcilePrizeAccounting();
        state.history.push({
            id: makeId("remove"),
            type: "remove",
            timestamp: Date.now(),
            mode: state.mode,
            prizeId: rec.prizeId,
            prizeName: rec.prizeName,
            winners: [rec.winner],
            winnerCount: 1
        });
        saveCurrentBundle();
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();
        updateStatus();
        showToast(`已移除 ${rec.winner.name} 并回补名额`, "success");
    }

    function renderHistoryUI() {
        if (!els.historyList) return;
        els.historyList.innerHTML = "";
        if (els.historyPageCount) els.historyPageCount.textContent = `${state.history.length} 条`;
        if (!state.history.length) {
            els.historyList.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📋</div><div class="empty-state-title">还没有抽奖历史</div><div class="empty-state-desc">每轮抽奖、单席补抽与撤销操作都会留存可追溯记录</div></div>';
            return;
        }
        [...state.history].sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)).forEach((entry) => {
            const item = document.createElement("div");
            item.className = "history-item";
            const type = ["undo","remove","redraw"].includes(entry.type) ? entry.type : "draw";
            const labelMap = { draw: "抽奖", undo: "撤销", remove: "移除", redraw: "补抽" };
            const timeStr = new Date(entry.timestamp).toLocaleString("zh-CN", { hour12: false });
            const names = (entry.winners || []).map((w) => `${w.name}${w.department ? `·${w.department}` : ""}（${w.id}）`).join("、");

            item.innerHTML = `
                <div class="history-header">
                    <div class="history-meta">
                        <div class="history-time">${timeStr} · ${entry.mode === "live" ? "正式场" : "彩排"} ${entry.ruleSummary ? `· ${safe(entry.ruleSummary)}` : ""}</div>
                        <div class="history-title">
                            <span class="history-type-pill history-type-${type === "redraw" ? "undo" : type}">${labelMap[type] || "记录"}</span>
                            <span>${safe(entry.prizeName || "未知奖项")} · ${entry.winnerCount || entry.winners?.length || 0} 人</span>
                        </div>
                    </div>
                    <div class="history-actions"></div>
                </div>
                <div class="history-winners">${safe(names || "无明细")}${entry.note ? `（${safe(entry.note)}）` : ""}</div>
            `;
            const actions = item.querySelector(".history-actions");
            if (type === "draw") {
                const btn = document.createElement("button");
                btn.className = "history-undo-btn";
                btn.textContent = entry.undone ? "已撤销" : "撤销本轮";
                btn.disabled = !!entry.undone || live.blocked;
                btn.onclick = () => undoDraw(entry.id);
                actions.appendChild(btn);
            }
            els.historyList.appendChild(item);
        });
    }

    async function undoDraw(entryId) {
        if (state.isSpinning || state.phase === "awarding") return;
        const entry = state.history.find((h) => h.id === entryId);
        if (!entry || entry.type !== "draw" || entry.undone) return;
        const ok = await showConfirm("撤销本轮抽奖", `确定撤销「${entry.prizeName}」本轮中奖记录？名额将自动回补。`, { okText: "确认撤销", danger: true });
        if (!ok) return;

        if (state.mode === "live") {
            const reason = prompt("请输入撤销原因，将随原始记录保留")?.trim();
            if (reason) await command("undo",{roundId:entryId, reason});
            return;
        }
        const removed = state.winners.filter((w) => w.drawId === entryId).map((w) => w.winner);
        state.winners = state.winners.filter((w) => w.drawId !== entryId);
        entry.undone = true;
        reconcilePrizeAccounting();
        state.history.push({
            id: makeId("undo"),
            type: "undo",
            timestamp: Date.now(),
            mode: state.mode,
            prizeId: entry.prizeId,
            prizeName: entry.prizeName,
            winners: removed,
            winnerCount: removed.length,
            refId: entry.id
        });
        saveCurrentBundle();
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();
        updateStatus();
        showToast("已撤销本轮并回补名额", "success");
    }

    // ====== 照片墙 ======
    function stopPhotoWalls() {
        ["photo-wall", "photo-wall-right"].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.style.display = "none";
        });
        ["left", "right"].forEach((k) => {
            const w = state.photoWalls[k];
            if (w?.anim) { try { w.anim.cancel(); } catch {} w.anim = null; }
        });
    }

    async function setupPhotoWalls() {
        if (state.liteMode || !state.photoWallEnabled) { stopPhotoWalls(); return; }
        const urls = backend?.fetchPhotowall ? await backend.fetchPhotowall() : [];
        if (!urls.length) { stopPhotoWalls(); return; }
        ["photo-wall", "photo-wall-right"].forEach((id, idx) => {
            const el = document.getElementById(id);
            const track = el?.querySelector(".photo-wall-track");
            if (!el || !track) return;
            el.style.display = "block";
            el.style.setProperty("--photo-wall-cols", state.photoWallCols || 3);
            el.style.setProperty("--photo-wall-width", `${state.photoWallWidth || 23}vw`);
            const grid = document.createElement("div");
            grid.className = "photo-wall-grid";
            const list = shuffleArray(urls);
            for (let i = 0; i < Math.min(72, Math.max(36, list.length * 3)); i++) {
                const tile = document.createElement("div");
                tile.className = "photo-tile";
                const img = document.createElement("img");
                img.src = list[i % list.length];
                img.loading = "lazy";
                tile.appendChild(img);
                grid.appendChild(tile);
            }
            track.replaceChildren(grid, grid.cloneNode(true));
            const h = Math.max(600, grid.getBoundingClientRect().height || 1200);
            const key = idx === 0 ? "left" : "right";
            state.photoWalls[key].anim = track.animate(
                [{ transform: "translate3d(0,0,0)" }, { transform: `translate3d(0,-${h}px,0)` }],
                { duration: idx === 0 ? 32000 : 36000, iterations: Infinity, easing: "linear" }
            );
        });
    }

    // ====== 导出工具 ======
    function downloadJson(obj, filename) {
        const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function exportWinnersCsv() {
        if (!state.winners.length) { showToast("暂无中奖名单可导出", "warning"); return; }
        const rows = [["奖项", "工号", "姓名", "部门", "中奖时间"]];
        state.winners.forEach((w) => {
            rows.push([
                w.prizeName || "",
                String(w.winner?.id ?? ""),
                String(w.winner?.name ?? ""),
                String(w.winner?.department ?? ""),
                w.timestamp ? new Date(w.timestamp).toLocaleString("zh-CN", { hour12: false }) : ""
            ]);
        });
        const esc = value => {
            const v = String(value);
            return '"' + (/^\s*[=+@-]/.test(v) ? "'" : "") + v.replace(/"/g,'""') + '"';
        };
        const csv = "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `winners_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast("中奖名单 CSV 已导出", "success");
    }

    async function savePrizeConfigFile(list) {
        if (state.mode === "live") return false;
        if (backend?.savePrizesToServer) {
            const res = await backend.savePrizesToServer(list.map(p=>({...p,count:p.totalCount,issuedCount:0})));
            return !!res?.savedToServer;
        }
        return false;
    }

    async function loadPrizeConfigFromServer() {
        try {
            const res = await fetch(`./prizes.json?v=${Date.now()}`, { cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) {
                    prizes = data.map(normalizePrize).filter((p) => p.name);
                    reconcilePrizeAccounting();
                    return;
                }
            }
        } catch {}
        if (!prizes.length) {
            prizes = [
                normalizePrize({ id: 1, name: "三等奖", totalCount: 5, drawCount: 5, preset: "warmup" }, 0),
                normalizePrize({ id: 2, name: "二等奖", totalCount: 3, drawCount: 3, preset: "standard" }, 1),
                normalizePrize({ id: 3, name: "一等奖", totalCount: 1, drawCount: 1, preset: "standard" }, 2),
                normalizePrize({ id: 4, name: "特等奖", totalCount: 1, drawCount: 1, preset: "finale", isGrand: true }, 3)
            ];
        }
        reconcilePrizeAccounting();
    }

    // ====== 演示名单 & 模板 ======
    function loadSampleParticipants() {
        const list = backend?.generateSampleParticipants
            ? backend.generateSampleParticipants(40)
            : Array.from({ length: 40 }, (_, i) => ({
                  id: `2026${String(i + 1).padStart(4, "0")}`,
                  name: i === 1 ? "陈思远" : `幸运伙伴${i + 1}`,
                  department: i % 2 === 0 ? "研发部" : "设计部",
                  group: i % 10 === 0 ? 3 : 0,
                  reelCode: `2026${String(i + 1).padStart(4, "0")}`
              }));
        if (locked() || state.mode === "live" || loadingRoster) return;
        resetTrial();
        rosterLabel = "内置演示名单 · 仅限彩排";
        invalidRoster = false;
        state.participants = list;
        state.rosterVersion = `sample_${Date.now()}`;
        els.collisionAlert?.setAttribute("hidden", "");
        saveCurrentBundle();
        resetMainReels();
        updateStatus();
        if (els.fileNameDisplay) els.fileNameDisplay.textContent = `内置演示名单（${list.length} 人，含同名部门示例）`;
        showToast(`已加载 ${list.length} 位演示参与者`, "success");
    }

    // ====== 侧边栏与快照 ======
    function switchSidebarTab(tabName) {
        document.querySelectorAll(".sidebar-tab").forEach((b) => {
            const active = b.dataset.tab === tabName;
            b.classList.toggle("is-active", active);
            b.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.querySelectorAll(".sidebar-panel").forEach((p) => {
            if (p.dataset.panel === tabName) p.removeAttribute("hidden");
            else p.setAttribute("hidden", "");
        });
        if (tabName === "system" && backendOnline) refreshBackupList();
    }

    function openSidebar(tab) {
        if (tab) switchSidebarTab(tab);
        els.sidebar?.classList.add("open");
        els.sidebarBackdrop?.removeAttribute("hidden");
    }

    function closeSidebar() {
        els.sidebar?.classList.remove("open");
        els.sidebarBackdrop?.setAttribute("hidden", "");
    }

    async function refreshBackupList() {
        if (!els.backupList) return;
        if (!backendOnline || !backend?.listBackups) {
            els.backupList.innerHTML = '<div class="sidebar-hint">启动本地服务后可管理服务端快照</div>';
            return;
        }
        const list = await backend.listBackups();
        els.backupList.innerHTML = "";
        if (!list.length) {
            els.backupList.innerHTML = '<div class="sidebar-hint">暂无快照</div>';
            return;
        }
        list.slice(0, 10).forEach((b) => {
            const row = document.createElement("div");
            row.className = "backup-list-item";
            const archived = b.name.startsWith("archive_");
            const title = document.createElement("div");
            title.className = "backup-list-item-name";
            title.title = b.name;
            title.textContent = (archived?"已归档 · ":"") + b.name.replace(/^(backup|archive)_/, "").replace(/\.json$/, "");
            row.appendChild(title);
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "prize-list-item-btn";
            btn.disabled = !!live.book && (!archived || !live.owns);
            btn.textContent = archived ? "导出复核" : "恢复";
            btn.onclick = async () => {
                const ok = await showConfirm(archived ? "导出归档记录" : "恢复服务端快照",
                    archived ? "归档包含完整名单和结果，确认交由授权人员复核？" : `确认恢复「${b.name}」？`,
                    {okText:archived ? "导出" : "恢复", danger:true});
                if (!ok) return;
                const data = await backend.loadBackup(b.name);
                if (!data) return showToast("无法读取快照，请核对主控权限与本地服务","error");
                if (archived) return downloadJson(data,b.name);
                try { await importProgress(data); }
                catch(e) { showToast(e.message,"error"); }
            };
            row.appendChild(btn);
            els.backupList.appendChild(row);
        });
    }

    function resetTrial() {
        restoredLegacy = false;
        state.winners = [];
        state.history = [];
        state.activeRound = null;
        state.currentPrizeIndex = 0;
        prizes = prizes.map(p=>({...p,count:p.totalCount,issuedCount:0}));
        initPrizeSelector();
        renderWinnersUI();
        renderHistoryUI();
        applyPrizeSettings(getCurrentPrize());
    }

    async function importProgress(data) {
        if (state.mode === "live" || locked()) throw new Error("请先归档当前正式场，再恢复进度");
        if (data?.schema === 5) {
            if (await command("restore",{bundle:data})) closeSidebar();
            return;
        }
        const snap = backend.upgradeSnapshot(data);
        prizes = snap.prizes;
        state.participants = snap.participants;
        state.winners = snap.winners;
        state.history = snap.history || [];
        state.rosterVersion = snap.rosterVersion || "legacy_import";
        state.activeRound = null;
        state.currentPrizeIndex = Math.max(0,prizes.findIndex(p=>p.id===snap.currentPrizeId));
        invalidRoster = !!snap.invalidRoster;
        rosterLabel = snap.rosterLabel || state.rosterVersion;
        restoredLegacy = !!snap.restoredLegacy || (snap.mode !== "rehearsal" && state.winners.length > 0);
        if (snap.settings) applySettingsObject(snap.settings);
        applyPrizeSettings(getCurrentPrize());
        syncControlsFromState();
        saveCurrentBundle();
        saveSettings(true);
        initPrizeSelector();
        renderWinnersUI();
        renderHistoryUI();
        renderMachines(state.machineCount);
        updateStatus();
        const ok = await savePrizeConfigFile(prizes);
        showToast(ok ? "已恢复到彩排，开启正式场前请核对" : "本地已恢复，服务端配置待同步",ok?"success":"warning");
    }

    // ====== 事件绑定 ======
    function setupEvents() {
        els.sidebarToggle?.addEventListener("click", (e) => { e.stopPropagation(); els.sidebar.classList.contains("open") ? closeSidebar() : openSidebar(); });
        els.sidebarClose?.addEventListener("click", closeSidebar);
        els.sidebarBackdrop?.addEventListener("click", closeSidebar);
        document.querySelectorAll(".sidebar-tab").forEach((b) => b.addEventListener("click", () => switchSidebarTab(b.dataset.tab)));

        // 顶部快捷控制：一键打开只读投影、讲话压低、过场黑屏、纯净舞台、全屏
        els.openStageBtn?.addEventListener("click", () => {
            stageWindowRef = window.open("stage.html", "lottery_stage_window", "width=1280,height=720,noopener=no");
            if (stageWindowRef) {
                showToast("📺 已打开只读投影窗口，拖到扩展屏按 F 即可全屏", "success", 3200);
                setTimeout(() => broadcastStage(), 500);
            } else {
                showToast("弹窗被浏览器拦截，请允许本站弹出窗口后重试", "warning");
            }
        });

        const toggleTalkDuck = () => {
            state.talkDucked = !state.talkDucked;
            audio?.setTalkDuck(state.talkDucked);
            els.talkDuckBtn?.classList.toggle("is-active-pill", state.talkDucked);
            els.talkDuckBtn?.setAttribute("aria-pressed", state.talkDucked ? "true" : "false");
            showToast(state.talkDucked ? "🎤 已压低 BGM，请讲话" : "🎵 已恢复 BGM 音量", "info", 1200);
        };
        els.talkDuckBtn?.addEventListener("click", toggleTalkDuck);

        const toggleBlackout = () => {
            state.blackout = !state.blackout;
            if (state.blackout) els.blackoutCurtain?.removeAttribute("hidden");
            else els.blackoutCurtain?.setAttribute("hidden", "");
            els.blackoutBtn?.classList.toggle("is-active-pill", state.blackout);
            broadcastStage();
        };
        els.blackoutBtn?.addEventListener("click", toggleBlackout);

        const togglePureStage = () => {
            state.pureStage = !state.pureStage;
            document.body.classList.toggle("stage-pure-mode", state.pureStage);
            els.pureStageBtn?.classList.toggle("is-active-pill", state.pureStage);
            showToast(state.pureStage ? "👁 已进入纯净舞台（再按 H 恢复控件）" : "已恢复舞台控件", "info", 1400);
        };
        els.pureStageBtn?.addEventListener("click", togglePureStage);

        const toggleFullscreen = () => {
            if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
            else document.exitFullscreen?.().catch(() => {});
        };
        els.fullscreenToggle?.addEventListener("click", toggleFullscreen);
        document.addEventListener("fullscreenchange", () => {
            if (els.fullscreenIcon) els.fullscreenIcon.textContent = document.fullscreenElement ? "🗗" : "⛶";
            setTimeout(resizeMachine, 120);
        });

        // 彩排 -> 正式场交接
        els.openLiveHandoffBtn?.addEventListener("click", openLiveHandoffModal);
        els.sidebarHandoffBtn?.addEventListener("click", openLiveHandoffModal);
        els.handoffCancel?.addEventListener("click", () => els.handoffModal?.setAttribute("hidden", ""));
        els.handoffConfirm?.addEventListener("click", confirmLiveHandoff);
        els.resetRehearsalBtn?.addEventListener("click", async () => {
            if (state.mode === "live") return;
            restoredLegacy = false;
            state.winners = [];
            state.history = [];
            state.activeRound = null;
            prizes = prizes.map((p) => ({ ...p, issuedCount: 0, count: p.totalCount }));
            saveCurrentBundle();
            initPrizeSelector();
            renderWinnersUI();
            renderHistoryUI();
            updateStatus();
            showToast("彩排试抽记录已重置", "success");
        });

        // 奖项与预设
        els.prizeSelector?.addEventListener("change", (e) => switchToPrizeIndex(Number(e.target.value)));
        els.allowRepeatToggle?.addEventListener("change", (e) => { state.allowRepeatWinner = !!e.target.checked; saveSettings(); updateStatus(); });
        els.cancelEditPrizeBtn?.addEventListener("click", resetPrizeForm);
        els.presetCards?.addEventListener("click", (e) => {
            const card = e.target.closest(".preset-card");
            if (card) applyProgramPreset(card.dataset.preset);
        });

        els.addPrizeBtn?.addEventListener("click", async () => {
            const name = els.addPrizeName.value.trim();
            if (!name) { showToast("请输入奖项名称", "warning"); return; }
            const totalCount = clampInt(els.addPrizeCount.value, 0, 999999, 1);
            const drawCount = clampInt(els.addPrizeDrawCount.value, 1, 5, 3);
            const preset = els.addPrizePreset.value || "standard";
            const isGrand = !!els.addPrizeGrand.checked;
            const posterUrl = els.addPrizePoster.value.trim();
            const excludedGroups = parseListText(els.addPrizeBlacklist.value, true);
            const excludedIds = parseListText(els.addPrizeExcludedIds.value, false);
            const editIdxRaw = els.editPrizeIndex.value;

            if (editIdxRaw !== "" && prizes[Number(editIdxRaw)]) {
                const idx = Number(editIdxRaw);
                const cur = prizes[idx];
                if (totalCount < (cur.issuedCount || 0)) {
                    showToast(`修改失败：总额 (${totalCount}) 不能低于已发人数 (${cur.issuedCount})`, "error", 3200);
                    return;
                }
                prizes[idx] = {
                    ...cur,
                    name,
                    totalCount,
                    count: Math.max(0, totalCount - (cur.issuedCount || 0)),
                    drawCount,
                    preset,
                    isGrand,
                    posterUrl,
                    excludedGroups,
                    excludedIds,
                    blacklist: excludedGroups
                };
                saveCurrentBundle();
                await savePrizeConfigFile(prizes);
                initPrizeSelector();
                switchToPrizeIndex(idx);
                resetPrizeForm();
                showToast(`已更新奖项「${name}」`, "success");
            } else {
                const maxId = prizes.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
                prizes.push(normalizePrize({
                    id: maxId + 1, name, totalCount, issuedCount: 0, drawCount, preset, isGrand, posterUrl, excludedGroups, excludedIds
                }, prizes.length));
                saveCurrentBundle();
                await savePrizeConfigFile(prizes);
                initPrizeSelector();
                switchToPrizeIndex(prizes.length - 1);
                resetPrizeForm();
                showToast(`已新增奖项「${name}」`, "success");
            }
        });

        // 抽奖参数与快捷键
        els.machineCountInput?.addEventListener("change", (e) => {
            state.machineCount = clampInt(e.target.value, 1, 5, 3);
            e.target.value = String(state.machineCount);
            saveSettings();
            if (!state.isSpinning) renderMachines(state.machineCount, true);
            updateStatus();
        });
        els.spinDurationInput?.addEventListener("change", (e) => {
            state.spinDuration = clampInt(e.target.value, 2, 20, 5);
            e.target.value = String(state.spinDuration);
            saveSettings();
        });
        els.drawModeSelect?.addEventListener("change", (e) => { state.drawMode = e.target.value; saveSettings(); });
        els.showIdlePosterToggle?.addEventListener("change", (e) => { state.showIdlePoster = !!e.target.checked; saveSettings(); updateStatus(); });
        els.hotkeyInput?.addEventListener("keydown", (e) => {
            e.preventDefault();
            state.hotkeyKey = ["Escape", "Backspace", "Delete"].includes(e.key) ? "" : normalizeHotkeyKey(e.key);
            els.hotkeyInput.value = state.hotkeyKey;
            saveSettings();
            updateStatus();
        });
        els.hotkeyEnabledToggle?.addEventListener("change", (e) => { state.hotkeyEnabled = !!e.target.checked; saveSettings(); updateStatus(); });
        els.continuousPressToggle?.addEventListener("change", (e) => { state.hotkeyContinuousPress = !!e.target.checked; saveSettings(); });

        // 音效与 BGM
        els.bgmUpload?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file || !audio) return;
            if (els.bgmFileName) els.bgmFileName.textContent = file.name;
            audio.loadBgmFile(file);
            state.bgmEnabled = true;
            syncAudioConfig();
            showToast(`已加载 BGM：${file.name}`, "success");
        });
        els.bgmToggle?.addEventListener("change", (e) => { state.bgmEnabled = !!e.target.checked; syncAudioConfig(); saveSettings(); });
        els.bgmVolume?.addEventListener("input", (e) => { state.bgmVolume = normalizeVolume(e.target.value, 0.38); syncAudioConfig(); });
        els.bgmVolume?.addEventListener("change", () => saveSettings());
        els.soundMasterToggle?.addEventListener("change", (e) => { state.masterSoundEnabled = !!e.target.checked; syncAudioConfig(); saveSettings(); });
        els.synthFallbackToggle?.addEventListener("change", (e) => { state.synthFallback = !!e.target.checked; syncAudioConfig(); saveSettings(); });

        [[els.soundLeverToggle, "lever"], [els.soundSpinToggle, "spin"], [els.soundReboundToggle, "rebound"], [els.soundWinToggle, "win"]]
            .forEach(([el, k]) => el?.addEventListener("change", (e) => { state.soundEnabled[k] = !!e.target.checked; syncAudioConfig(); saveSettings(); }));
        [[els.soundLeverVolume, "lever"], [els.soundSpinVolume, "spin"], [els.soundReboundVolume, "rebound"], [els.soundWinVolume, "win"]]
            .forEach(([el, k]) => {
                el?.addEventListener("input", (e) => { state.soundVolume[k] = normalizeVolume(e.target.value, state.soundVolume[k]); syncAudioConfig(); });
                el?.addEventListener("change", () => saveSettings());
            });

        document.querySelectorAll("[data-preview-sound]").forEach((btn) => {
            btn.addEventListener("click", () => audio?.playPreview(btn.dataset.previewSound));
        });
        els.testFiveLockBtn?.addEventListener("click", () => {
            const fired = audio?.playPreview("five-lock");
            showToast(`🔊 5 行并发落锁测试完成（合并触发 ${fired || 1} 次，已限幅 ≤ -1 dBFS）`, "info");
        });

        // 投影轻量档 & 照片墙
        els.liteModeToggle?.addEventListener("change", (e) => { applyLiteMode(!!e.target.checked); saveSettings(); broadcastStage(); });
        els.photoWallToggle?.addEventListener("change", (e) => { state.photoWallEnabled = !!e.target.checked; saveSettings(); setupPhotoWalls(); });
        els.photoWallColsInput?.addEventListener("change", (e) => { state.photoWallCols = clampInt(e.target.value, 1, 9, 3); saveSettings(); setupPhotoWalls(); });
        els.photoWallWidthInput?.addEventListener("change", (e) => { state.photoWallWidth = clampInt(e.target.value, 10, 50, 23); saveSettings(); setupPhotoWalls(); });

        // 主题与主标题
        els.customTitleInput?.addEventListener("input", (e) => { applyCustomTitle(e.target.value); broadcastStage(); });
        els.customTitleInput?.addEventListener("change", () => saveSettings());
        els.themePicker?.addEventListener("click", (e) => {
            const b = e.target.closest(".theme-swatch");
            if (!b) return;
            applyTheme(b.dataset.themeValue);
            saveSettings();
            broadcastStage();
        });

        // 离线名单导入（XLSX / CSV / TSV + 8 位滚筒码冲突定位）
        els.loadSampleBtn?.addEventListener("click", loadSampleParticipants);
        els.downloadTemplateBtn?.addEventListener("click", () => {
            const csv = backend?.buildTemplateCsv ? backend.buildTemplateCsv() : "\uFEFF工号,姓名,部门,人员分组\r\n20260001,陈思远,研发部,0\r\n";
            const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = "抽奖名单模板_v5.csv";
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast("已下载 v5.0 名单模板（含部门与分组列）", "success");
        });

        els.excelInput?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (locked() || state.mode === "live" || loadingRoster) return;
            loadingRoster = true;
            invalidRoster = true;
            updateStatus();
            const reader = new FileReader();
            reader.onload = (evt) => {
                try {
                    const result = backend?.parseExcelBuffer
                        ? backend.parseExcelBuffer(evt.target.result, typeof XLSX !== "undefined" ? XLSX : null, file.name)
                        : { participants: [], invalidCount: 0, dupCount: 0, collisions: [], mode: "two-col" };

                    const issues = [
                        ...(result.invalidRows || []).map(row=>"第 "+row+" 行缺少工号或姓名"),
                        ...(result.collisions || []).map(c=>"第 "+c.row+" 行 "+c.name+" 工号或数字码重复")
                    ];
                    if (issues.length || !result.participants?.length) {
                        throw new Error("未切换名单 · "+issues.length+" 行异常 "+issues.slice(0,8).join("，")+(issues.length?"":"未解析到人员"));
                    }
                    if (locked() || state.mode === "live") return;
                    invalidRoster = false;
                    resetTrial();
                    rosterLabel = file.name;
                    els.collisionAlert.hidden = true;
                    state.participants = result.participants;
                    state.rosterVersion = `${file.name}_${Date.now()}`;
                    saveCurrentBundle();
                    resetMainReels();
                    updateStatus();
                    document.getElementById("onboarding-overlay")?.setAttribute("hidden", "");
                    showToast(`成功离线导入 ${result.participants.length} 人（已通过 8 位唯一码校验）`, "success", 3200);
                } catch (err) {
                    els.collisionAlert.hidden = false;
                    els.collisionAlert.textContent = file.name+" 导入失败，操作暂停。"+err.message;
                    showToast(`导入失败：${err instanceof Error ? err.message : "格式异常"}`, "error", 4000);
                }
                e.target.value = "";
            };
            reader.onerror = () => { showToast("文件读取失败，请重新导入","error"); };
            reader.onloadend = () => { loadingRoster=false; saveCurrentBundle(); updateStatus(); };
            reader.readAsArrayBuffer(file);
        });

        // 审计与导出
        const exportAudit = async () => {
            const data = state.mode === "live" ? await backend.fetchAuditLog() : state.history;
            if (!Array.isArray(data)) return showToast("读取审计失败，请核对本地服务与场次","error");
            downloadJson({ exportedAt: new Date().toISOString(), mode: state.mode, records: data }, `lottery_audit_${Date.now()}.json`);
            showToast("完整轮次审计日志已导出", "success");
        };
        els.exportAuditBtn?.addEventListener("click", exportAudit);
        els.historyExportAuditBtn?.addEventListener("click", exportAudit);
        els.exportPublicAuditBtn?.addEventListener("click", async () => {
            const pub = state.mode === "live"
                ? await backend.fetchPublicAudit()
                : { mode: state.mode, rounds: state.history.filter((h) => h.type === "draw" && !h.undone).map((h) => ({ prizeName: h.prizeName, validPoolCount: h.validPoolCount, winnerCount: h.winnerCount })) };
            if (!pub?.rounds) return showToast("读取公示记录失败，请核对本地服务与场次","error");
            downloadJson(pub, `lottery_public_summary_${Date.now()}.json`);
            showToast("脱敏公示汇总已导出（不含完整工号与手机号）", "success");
        });

        els.exportBtn?.addEventListener("click", async () => {
            if (live.book && !live.owns) return showToast("请通过主控导出正式恢复包","warning");
            if (live.book && !confirm("该文件包含个人资料与未揭晓的封存结果，只交给授权保管人。继续导出？")) return;
            try {
                const data = live.book ? await live.request("/export") : buildFullSnapshot();
                if (data?.exists === false) throw new Error("场次已变化，请先核对");
                downloadJson(data, `lottery_backup_${Date.now()}.json`);
                showToast("完整进度已导出", "success");
            } catch (e) { showToast("恢复包导出失败 · "+e.message,"error",4800); }
        });
        els.exportCsvBtn?.addEventListener("click", exportWinnersCsv);
        els.winnersExportCsvBtn?.addEventListener("click", exportWinnersCsv);
        els.printWinnersBtn?.addEventListener("click", () => window.print());
        els.winnersSearchInput?.addEventListener("input", (e) => { winnersSearchQuery = e.target.value; renderWinnersUI(); });
        els.winnersFilterSelect?.addEventListener("change", (e) => { winnersFilterPrize = e.target.value; renderWinnersUI(); });

        els.importInput?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async (evt) => {
                try {
                    const data = JSON.parse(evt.target.result);
                    const ok = await showConfirm("导入进度", data.schema===5 ? "将核验完整记录并恢复正式场，请先停用原主机。" : "将替换本地彩排数据。旧版中奖将合并回原名单并重新计算剩余份数。", { okText: "导入" });
                    if (ok) await importProgress(data);
                } catch (err) { showToast(`导入失败：${err.message}`, "error"); }
                e.target.value = "";
            };
            reader.readAsText(file);
        });

        els.createBackupBtn?.addEventListener("click", async () => {
            if (!backendOnline || !backend?.createBackup) { showToast("请先启动本地服务", "warning"); return; }
            const res = await backend.createBackup(live.book ? {} : buildFullSnapshot());
            if (!res?.ok) return showToast("创建快照失败，请核对主控权限和本地服务","error");
            if (res?.ok) { showToast(`快照已创建：${res.name}`, "success"); refreshBackupList(); }
        });
        els.refreshBackupsBtn?.addEventListener("click", refreshBackupList);

        els.clearWinnersBtn?.addEventListener("click", async () => {
            if (live.book || locked()) return;
            const ok = await showConfirm("清空当前场次记录", "确定清空中奖名单与历史记录并恢复奖项剩余名额？", { okText: "确认清空", danger: true });
            if (!ok) return;
            restoredLegacy=false;
            state.winners = [];
            state.history = [];
            state.activeRound = null;
            prizes = prizes.map((p) => ({ ...p, issuedCount: 0, count: p.totalCount }));
            saveCurrentBundle();
            initPrizeSelector();
            renderWinnersUI();
            renderHistoryUI();
            updateStatus();
            showToast("已清空当前场次中奖与历史", "success");
        });

        // 底部主控与领奖弹窗按钮
        els.actionBtn?.addEventListener("click", () => {
            if (els.actionBtn.dataset.mode === "import-guide") { openSidebar("data"); return; }
            if (state.blackout || state.phase === "awarding" || state.isSpinning) return;
            if (state.isContinuousSpinning) {
                if (state.hotkeyContinuousPress) handleStepDrawPress();
                else stopContinuousAndDraw();
                return;
            }
            startContinuousSpin();
        });
        els.quickRevealBtn?.addEventListener("click", triggerQuickReveal);
        els.nextPrizeBtn?.addEventListener("click", () => {
            const next = findNextAvailablePrizeIndex(state.currentPrizeIndex);
            if (next >= 0) switchToPrizeIndex(next);
        });
        els.awardingFinishBtn?.addEventListener("click", finishAwardingPhase);
        els.awardingCloseIcon?.addEventListener("click", finishAwardingPhase);

        // 全局快捷键（严格上下文隔离防误触）
        window.addEventListener("keydown", async (e) => {
            if (e.key === "Escape") {
                if (confirmResolver) { confirmResolver(false); return; }
                if (!els.handoffModal?.hasAttribute("hidden")) { els.handoffModal.setAttribute("hidden", ""); return; }
                const about = document.getElementById("about-modal");
                if (about && !about.hasAttribute("hidden")) { about.setAttribute("hidden", ""); return; }
                const ob = document.getElementById("onboarding-overlay");
                if (ob && !ob.hasAttribute("hidden")) { ob.setAttribute("hidden", ""); return; }
                if (els.sidebar?.classList.contains("open")) { closeSidebar(); return; }
                return;
            }

            const t = e.target;
            if (t && (t === els.hotkeyInput || t.closest?.("input, textarea, select") || t.isContentEditable)) return;

            if (e.repeat || e.isComposing || confirmResolver || !els.handoffModal.hidden ||
                !el("onboarding-overlay").hidden || !el("about-modal").hidden || director?.open ||
                els.sidebar.classList.contains("open") || e.metaKey || e.ctrlKey || e.altKey) return;
            const k = e.key.toLowerCase();
            if (state.blackout && k !== "b") return;
            if (!e.metaKey && !e.ctrlKey && !e.altKey) {
                if (k === "b") { e.preventDefault(); toggleBlackout(); return; }
                if (k === "h") { e.preventDefault(); togglePureStage(); return; }
                if (k === "f") { e.preventDefault(); toggleFullscreen(); return; }
                if (k === "m") { e.preventDefault(); toggleTalkDuck(); return; }
                if (k === "q" && (state.isSpinning || (state.isContinuousSpinning && stepDrawState))) {
                    e.preventDefault(); triggerQuickReveal(); return;
                }
                if (k === "n" && !state.blackout && state.currentPage === 0 && !els.sidebar?.classList.contains("open")) {
                    const next = findNextAvailablePrizeIndex(state.currentPrizeIndex);
                    if (next >= 0) { e.preventDefault(); switchToPrizeIndex(next); }
                    return;
                }
            }

            // 抽奖主键严格拦截：黑场、设置面板、确认框、交接框、非抽奖页一律不触发！
            if (state.blackout) return;
            if (els.sidebar?.classList.contains("open")) return;
            if (confirmResolver || !els.handoffModal?.hasAttribute("hidden")) return;
            if (state.currentPage !== 0) return;
            if (!state.hotkeyEnabled || !state.hotkeyKey || e.repeat) return;

            const normalized = normalizeHotkeyKey(e.key);
            if (!normalized || normalized !== state.hotkeyKey) return;
            e.preventDefault();

            if (state.phase === "awarding" || live.blocked || liveError || loadingRoster || invalidRoster) return;
            if (state.isContinuousSpinning) {
                if (state.hotkeyContinuousPress) await handleStepDrawPress();
                else await stopContinuousAndDraw();
                return;
            }
            if (!els.actionBtn.disabled) els.actionBtn.click();
        });

        window.addEventListener("resize", resizeMachine);
    }

    // ====== 三屏滚动与首启/关于 ======
    function setupScrollController() {
        let lastTime = 0;
        const navDots = Array.from(document.querySelectorAll(".page-nav-dot"));
        const backBtn = document.getElementById("back-to-draw");

        function scrollToPage(idx) {
            if (locked() || director?.open || confirmResolver || !els.handoffModal.hidden || els.sidebar.classList.contains("open")) return;
            state.currentPage = Math.max(0, Math.min(2, idx));
            els.scrollContainer.style.transform = `translateY(-${state.currentPage * 100}vh)`;
            navDots.forEach((d, i) => d.classList.toggle("is-active", i === state.currentPage));
            if (backBtn) {
                if (state.currentPage === 0) backBtn.setAttribute("hidden", "");
                else backBtn.removeAttribute("hidden");
            }
        }

        navDots.forEach((d) => d.addEventListener("click", () => scrollToPage(Number(d.dataset.page))));
        backBtn?.addEventListener("click", () => scrollToPage(0));

        window.addEventListener("wheel", (e) => {
            if (e.target.closest(".sidebar") || state.phase === "awarding" || state.blackout) return;
            const now = Date.now();
            if (now - lastTime < 550) return;
            if (state.currentPage === 0 && e.deltaY > 0) { scrollToPage(1); lastTime = now; }
            else if (state.currentPage === 1) {
                const list = els.winnersList;
                if (e.deltaY < 0 && (!list || list.scrollTop <= 0)) { scrollToPage(0); lastTime = now; }
                else if (e.deltaY > 0 && (!list || list.scrollTop + list.clientHeight >= list.scrollHeight - 2)) { scrollToPage(2); lastTime = now; }
            } else if (state.currentPage === 2 && e.deltaY < 0 && (!els.historyList || els.historyList.scrollTop <= 0)) {
                scrollToPage(1); lastTime = now;
            }
        }, { passive: true });

        window.addEventListener("keydown", (e) => {
            if (e.target?.closest?.("input, textarea, select") || state.phase === "awarding" || state.blackout) return;
            if (e.key === "ArrowDown" && state.currentPage < 2) scrollToPage(state.currentPage + 1);
            else if (e.key === "ArrowUp" && state.currentPage > 0) scrollToPage(state.currentPage - 1);
        });
    }

    function setupOnboardingAndAbout() {
        const ob = document.getElementById("onboarding-overlay");
        const dismiss = document.getElementById("onboarding-dismiss");
        if (ob && localStorage.getItem(ONBOARDING_KEY) !== "1" && state.participants.length === 0) {
            ob.removeAttribute("hidden");
        }
        const closeOb = () => {
            ob?.setAttribute("hidden", "");
            if (dismiss?.checked) localStorage.setItem(ONBOARDING_KEY, "1");
        };
        document.getElementById("onboarding-sample")?.addEventListener("click", () => { loadSampleParticipants(); closeOb(); });
        document.getElementById("onboarding-start")?.addEventListener("click", () => { closeOb(); openSidebar("data"); });

        const aboutModal = document.getElementById("about-modal");
        document.getElementById("about-btn")?.addEventListener("click", () => aboutModal?.removeAttribute("hidden"));
        aboutModal?.querySelector(".about-close")?.addEventListener("click", () => aboutModal.setAttribute("hidden", ""));
        aboutModal?.addEventListener("click", (e) => { if (e.target === aboutModal) aboutModal.setAttribute("hidden", ""); });
    }

    // ====== 启动与后端握手 + 崩溃轮次恢复 ======
    async function poll() {
        if (live.busy) return;
        try {
            const prior = live.book;
            const changed = await live.sync(liveError || !backendOnline);
            backendOnline = true;
            const retry = liveError;
            liveError = false;
            if (changed && live.book) {
                const stillPrimary = live.owns && prior?.isOwner && prior?.session===live.book.session;
                if (stillPrimary && !retry && !live.uncertain && !state.activeRound && !live.book.activeRound &&
                    (state.isContinuousSpinning || state.phase==="idle")) {
                    adoptLive(live.book);
                    renderWinnersUI();
                    renderHistoryUI();
                    updateStatus();
                    return;
                }
                if (stillPrimary && !retry && state.isSpinning && state.activeRound?.roundId===live.book.activeRound?.roundId) {
                    state.winners=live.book.winners;
                    state.activeRound.seats=live.book.activeRound.seats;
                    return;
                }
                activeSpinAborted = true;
                clearSpinTimers();
                for (const resolve of spinWaiters) resolve();
                spinWaiters.clear();
                audio?.stopSpin(true);
                renderBook(true);
            } else if (!live.book && state.mode === "live") {
                location.reload();
                return;
            } else if (retry || changed) updateStatus();
        } catch {
            backendOnline = false;
            liveError = !!live.book || live.uncertain || !!localStorage.getItem("v5.official");
            if (liveError) updateStatus();
        }
        if (live.book) localStorage.setItem("v5.official",live.book.session);
        else if (backendOnline) localStorage.removeItem("v5.official");
        syncBadge();
    }

    async function init() {
        loadLocalBundle();
        setupConfirmModal();
        setupEvents();
        setupScrollController();
        setupOnboardingAndAbout();
        if (!prizes.length && !localStorage.getItem(STORAGE_KEY_REHEARSAL)) await loadPrizeConfigFromServer();
        if (!backendOnline) {
            const health = await backend.checkHealth();
            backendOnline = health.online && health.version === "5.0.0";
        }
        if (backendOnline && !state.participants.length) {
            const old = await backend.loadServerState();
            if (old?.mode==="rehearsal" && old.participants?.length) {
                await importProgress(old);
                el("onboarding-overlay").hidden = true;
            }
        }
        director = window.createDirector({state, live, getPrizes:()=>prizes, current:getCurrentPrize,
            choose:switchToPrizeIndex, configuration, command, locked, broadcast:broadcastStage,
            showToast, downloadJson, saveSettings, applyTheme, play:()=>els.actionBtn.click(),
            refresh:()=>renderBook(), preview:buildStagePayload, setCue:()=>updateStatus(), exportCSV:exportWinnersCsv});
        el("take-control").onclick = async () => {
            if (confirm("接管后旧控台将变为只读，是否继续？")) await command("takeover");
        };
        el("photo-mode").onclick = () => {
            state.photo = !state.photo;
            el("photo-mode").textContent = state.photo ? "退出合影" : "合影模式";
            broadcastStage();
        };
        initialized = true;
        await poll();
        if (!live.book) {
            if (state.activeRound) {
                state.phase = "awarding";
                state.machineCount = state.activeRound.seats.length;
            } else applyPrizeSettings(getCurrentPrize());
            syncControlsFromState();
            syncModeUI();
            initPrizeSelector();
            renderMachines(state.machineCount);
            renderWinnersUI();
            renderHistoryUI();
            if (state.activeRound) {
                snapMachinesToWinners(state.activeRound.seats.map(s=>s.winner));
                renderAwardingModal(state.activeRound);
            }
            updateStatus();
        }
        setupPhotoWalls().catch(()=>{});
        setInterval(poll,1800);
    }

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("./sw.js").catch(() => {});
        });
    }

    init().catch(err=>{ console.error(err); showToast("启动失败 · "+err.message,"error",12000); });
})();
