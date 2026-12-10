(function () {
    const REEL_COUNT = 8;
    const MAIN_REPEAT = 36;
    const MAIN_ITEM_HEIGHT = 156;
    const CHAR_SET = "2749135680";

    const ANIM_CONFIG = {
        REEL_DELAY_MS: 600,
        MACHINE_DELAY_BUFFER_MS: 1000,
        DOM_START_DELAY_MS: 50,
        SPEED_FACTOR: 15,
        OVERSHOOT_MIN: 1.05,
        OVERSHOOT_RANGE: 0.25,
        REBOUND_MIN_MS: 200,
        REBOUND_RANGE_MS: 180,
        REBOUND_END_MULT_2: 1.25,
        REBOUND_END_MULT_1: 1.4,
        HOLD_BASE: 200,
        HOLD_STEP: 12,
        HOLD_JITTER: 80,
        HOLD_END_REDUCTION: 40,
        HOLD_MIN: 20,
        HOLD_SCALE: 0.5,
        SETTLE_MIN_MS: 70,
        SETTLE_RANGE_MS: 70,
        SETTLE_END_MULT: 1.1,
        FINAL_SETTLE_SPEED_MULT: 0.5,
        REEL_EXTRA_END_3: 120,
        REEL_EXTRA_END_2: 220,
        REEL_EXTRA_END_1: 320,
        LAST_REEL_EXTRA_MS: 120,
        MAX_WAIT_MS: 280
    };
    const FAST_STOP_SPEED_MULT = 6;
    const ALL_REEL_INDEXES = Array.from({ length: REEL_COUNT }, (_, i) => i);

    const STORAGE_KEY_PRIZES = "lottery_prizes_v1";
    const STORAGE_KEY_PENDING_PRIZE_CONFIG = "lottery_pending_prize_config_v1";
    const STORAGE_KEY_WINNERS = "lottery_winners_v1";
    const STORAGE_KEY_SETTINGS = "lottery_settings_v1";
    const STORAGE_KEY_HISTORY = "lottery_history_v1";
    const STORAGE_KEY_PARTICIPANTS = "lottery_participants_v1";
    const ONBOARDING_KEY = "lottery_onboarding_dismissed";

    const backend = window.LotteryBackend || null;

    let prizes = [];
    let prizeConfigWriteQueue = Promise.resolve();
    let backendOnline = false;
    let winnersSearchQuery = "";
    let winnersFilterPrize = "";
    let confirmResolver = null;

    // ====== 统一非阻塞 Toast & 自定义确认弹窗 ======
    function showToast(message, type = "info", durationMs = 2600) {
        const container = document.getElementById("toast-container");
        if (!container) return;
        const item = document.createElement("div");
        item.className = `toast-item toast-${type}`;
        item.textContent = String(message || "");
        container.appendChild(item);

        // 限制同时最多 3 条
        while (container.children.length > 3) {
            container.removeChild(container.firstChild);
        }

        window.setTimeout(() => {
            item.classList.add("is-leaving");
            window.setTimeout(() => {
                if (item.parentNode === container) container.removeChild(item);
            }, 220);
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
        const okBtn = document.getElementById("confirm-ok");
        const cancelBtn = document.getElementById("confirm-cancel");
        if (!modalEl) return;
        okBtn?.addEventListener("click", () => confirmResolver && confirmResolver(true));
        cancelBtn?.addEventListener("click", () => confirmResolver && confirmResolver(false));
        modalEl.addEventListener("click", (e) => {
            if (e.target === modalEl && confirmResolver) confirmResolver(false);
        });
    }

    // ====== 音效控制器（修复总开关与回弹负延迟 + 支持试听） ======
    const audioController = {
        spin: new Audio("wav/抽奖转盘声.mp3"),
        win: new Audio("wav/中奖音效.mp3"),
        lever: new Audio("wav/拉杆声.mp3"),
        rebound: new Audio("wav/回弹声.mp3"),
        fadeTimer: null,
        init() {
            this.spin.loop = true;
            this.spin.volume = 0.6;
            this.win.volume = 1.0;
            this.lever.volume = 1.0;
            this.rebound.volume = 0.8;
        },
        canPlay(channel) {
            if (typeof state === "undefined") return false;
            return !!state.masterSoundEnabled && !!state.soundEnabled[channel];
        },
        playSpin() {
            if (!this.canPlay("spin")) return;
            if (this.fadeTimer) {
                clearInterval(this.fadeTimer);
                this.fadeTimer = null;
            }
            this.spin.currentTime = 0;
            this.spin.volume = state.soundVolume.spin ?? 0.6;
            this.spin.play().catch((e) => console.warn("Audio play failed", e));
        },
        stopSpin() {
            if (this.fadeTimer) {
                clearInterval(this.fadeTimer);
                this.fadeTimer = null;
            }
            if (!this.canPlay("spin")) {
                this.spin.pause();
                this.spin.currentTime = 0;
                return;
            }
            this.fadeTimer = setInterval(() => {
                if (this.spin.volume > 0.06) {
                    this.spin.volume = Math.max(0, this.spin.volume - 0.1);
                } else {
                    clearInterval(this.fadeTimer);
                    this.fadeTimer = null;
                    this.spin.pause();
                    this.spin.currentTime = 0;
                    this.spin.volume = state.soundVolume.spin ?? 0.6;
                }
            }, 45);
        },
        playWin() {
            if (!this.canPlay("win")) return;
            this.win.currentTime = 0;
            this.win.volume = state.soundVolume.win ?? 1;
            this.win.play().catch((e) => console.warn("Audio play failed", e));
        },
        playLever() {
            if (!this.canPlay("lever")) return;
            this.lever.currentTime = 0;
            this.lever.volume = state.soundVolume.lever ?? 1;
            this.lever.play().catch((e) => console.warn("Audio play failed", e));
        },
        playRebound() {
            if (!this.canPlay("rebound")) return;
            const reboundInstance = this.rebound.cloneNode(true);
            reboundInstance.volume = state.soundVolume.rebound ?? 0.8;
            reboundInstance.play().catch((e) => console.warn("Audio play failed", e));
        },
        playPreview(channel) {
            const srcMap = {
                lever: this.lever,
                spin: this.spin,
                rebound: this.rebound,
                win: this.win
            };
            const base = srcMap[channel];
            if (!base) return;
            const clip = base.cloneNode(true);
            clip.loop = false;
            clip.volume = state.soundVolume[channel] ?? 0.8;
            clip.play().catch(() => showToast("音频播放被浏览器拦截，请先点击页面", "warning"));
            if (channel === "spin") {
                window.setTimeout(() => {
                    clip.pause();
                    clip.currentTime = 0;
                }, 1400);
            }
        }
    };
    audioController.init();

    // ====== DOM 引用 ======
    const sidebarToggle = document.getElementById("sidebar-toggle");
    const sidebar = document.getElementById("sidebar");
    const sidebarBackdrop = document.getElementById("sidebar-backdrop");
    const sidebarClose = document.getElementById("sidebar-close");
    const fullscreenToggle = document.getElementById("fullscreen-toggle");
    const fullscreenIcon = document.getElementById("fullscreen-icon");
    const syncStatusBadge = document.getElementById("sync-status-badge");
    const syncStatusText = document.getElementById("sync-status-text");

    const excelInput = document.getElementById("excel-upload");
    const fileNameDisplay = document.getElementById("file-name");
    const loadSampleBtn = document.getElementById("load-sample-btn");
    const downloadTemplateBtn = document.getElementById("download-template-btn");
    const prizeSelector = document.getElementById("prize-selector");
    const prizeFormTitle = document.getElementById("prize-form-title");
    const editPrizeIndexInput = document.getElementById("edit-prize-index");
    const cancelEditPrizeBtn = document.getElementById("cancel-edit-prize-btn");
    const addPrizeNameInput = document.getElementById("add-prize-name");
    const addPrizeCountInput = document.getElementById("add-prize-count");
    const addPrizeDrawCountInput = document.getElementById("add-prize-draw-count");
    const addPrizeBlacklistInput = document.getElementById("add-prize-blacklist");
    const addPrizeBtn = document.getElementById("add-prize-btn");

    const machineCountInput = document.getElementById("machine-count");
    const spinDurationInput = document.getElementById("spin-duration");
    const drawModeSelect = document.getElementById("draw-mode");
    const allowRepeatWinnerToggle = document.getElementById("allow-repeat-winner");
    const sidebarPrizeLeft = document.getElementById("sidebar-prize-left");
    const validParticipantsCountEl = document.getElementById("valid-participants-count");
    const hotkeyInput = document.getElementById("hotkey-input");
    const hotkeyEnabledToggle = document.getElementById("hotkey-enabled");
    const continuousPressToggle = document.getElementById("continuous-press");

    const soundMasterToggle = document.getElementById("sound-toggle");
    const soundChannelsEl = document.getElementById("sound-channels");
    const soundLeverToggle = document.getElementById("sound-lever-toggle");
    const soundSpinToggle = document.getElementById("sound-spin-toggle");
    const soundWinToggle = document.getElementById("sound-win-toggle");
    const soundReboundToggle = document.getElementById("sound-rebound-toggle");
    const soundLeverVolumeInput = document.getElementById("sound-lever-volume");
    const soundSpinVolumeInput = document.getElementById("sound-spin-volume");
    const soundWinVolumeInput = document.getElementById("sound-win-volume");
    const soundReboundVolumeInput = document.getElementById("sound-rebound-volume");

    const photoWallToggle = document.getElementById("photo-wall-toggle");
    const photoWallColsInput = document.getElementById("photo-wall-cols");
    const photoWallWidthInput = document.getElementById("photo-wall-width");

    const customTitleInput = document.getElementById("custom-title-input");
    const mainTitleEl = document.getElementById("main-title");
    const themePickerEl = document.getElementById("theme-picker");

    const exportBtn = document.getElementById("export-btn");
    const exportCsvBtn = document.getElementById("export-csv-btn");
    const importInput = document.getElementById("import-json");
    const clearWinnersBtn = document.getElementById("clear-winners-btn");
    const createBackupBtn = document.getElementById("create-backup-btn");
    const refreshBackupsBtn = document.getElementById("refresh-backups-btn");
    const backupListEl = document.getElementById("backup-list");

    const scrollContainer = document.getElementById("scroll-container");
    const machinesContainer = document.getElementById("machines-container");
    const actionBtn = document.getElementById("action-btn");
    const winnersList = document.getElementById("winners-list");
    const historyList = document.getElementById("history-list");
    const winnersSearchInput = document.getElementById("winners-search");
    const winnersFilterSelect = document.getElementById("winners-filter");
    const winnersExportCsvBtn = document.getElementById("winners-export-csv-btn");
    const printWinnersBtn = document.getElementById("print-winners-btn");
    const winnersPageCountEl = document.getElementById("winners-page-count");
    const historyPageCountEl = document.getElementById("history-page-count");

    const totalParticipantsCount = document.getElementById("total-participants-count");
    const totalWinnersCount = document.getElementById("total-winners-count");

    // ====== 应用状态 ======
    const state = {
        currentPrizeIndex: 0,
        participants: [],
        winners: [],
        history: [],
        isSpinning: false,
        machineCount: 3,
        spinDuration: 5,
        drawMode: "row-sequence",
        masterSoundEnabled: true,
        soundEnabled: {
            spin: true,
            win: true,
            lever: true,
            rebound: true
        },
        soundVolume: {
            spin: 0.6,
            win: 1,
            lever: 1,
            rebound: 0.8
        },
        machines: [],
        photoWallEnabled: false,
        photoWallCols: 3,
        photoWallWidth: 23,
        allowRepeatWinner: false,
        photoWallUrls: [],
        photoWallResizeTimer: null,
        photoWalls: {
            left: { anim: null, trackEl: null, gridEl: null },
            right: { anim: null, trackEl: null, gridEl: null }
        },
        photoWallResizeBound: false,
        isContinuousSpinning: false,
        hotkeyKey: "Space",
        hotkeyEnabled: true,
        hotkeyContinuousPress: false,
        theme: "classic",
        customTitle: "标定你的幸运"
    };
    let stepDrawState = null;
    let stepDrawBusy = false;

    // ====== 工具函数 ======
    function clampInt(value, min, max, fallback) {
        const num = Number.parseInt(String(value), 10);
        if (Number.isNaN(num)) return fallback;
        return Math.max(min, Math.min(max, num));
    }

    function normalizeVolume(value, fallback) {
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.min(1, num));
    }

    function normalizeHotkeyKey(key) {
        if (!key) return "";
        if (key === " ") return "Space";
        if (key.length === 1) return key.toUpperCase();
        return key;
    }

    function parseBlacklistText(raw) {
        if (!raw) return [];
        return String(raw)
            .split(/[,，\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => {
                const n = Number(s);
                return Number.isFinite(n) ? n : s;
            });
    }

    function normalizePrizeItem(p, idx) {
        const id = Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1;
        const name = String(p?.name ?? "").trim();
        const count = Number.isFinite(Number(p?.count)) ? Math.max(0, Number(p.count)) : 0;
        const rawDrawCount = Number(p?.drawCount);
        const drawCount = Number.isFinite(rawDrawCount)
            ? Math.max(0, Math.min(5, Math.trunc(rawDrawCount)))
            : 3;
        const blacklist = Array.isArray(p?.blacklist) ? p.blacklist : [];
        return { id, name, count, drawCount, blacklist };
    }

    function getNextPrizeId() {
        const ids = [
            ...prizes.map((prize) => prize.id),
            ...state.history.map((entry) => entry?.prizeId),
            ...state.winners.map((winner) => winner?.prizeId)
        ];
        const maxId = ids.reduce((max, id) => {
            const value = Number(id);
            return Number.isFinite(value) && value > max ? value : max;
        }, 0);
        return maxId + 1;
    }

    function randomChar() {
        return CHAR_SET.charAt(Math.floor(Math.random() * CHAR_SET.length));
    }

    function shuffleArray(arr) {
        if (backend && typeof backend.secureShuffle === "function") {
            return backend.secureShuffle(arr);
        }
        const copy = [...arr];
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    }

    function normalizeIdTo8(id) {
        const upper = String(id ?? "").trim().toUpperCase();
        if (upper.length >= 8) return upper.slice(0, 8);
        return upper.padStart(8, "0");
    }

    function makeHistoryId(prefix) {
        return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }

    // ====== 主题与标题应用 ======
    function applyTheme(themeName) {
        const allowed = ["classic", "obsidian", "cyber"];
        const next = allowed.includes(themeName) ? themeName : "classic";
        state.theme = next;
        document.documentElement.setAttribute("data-theme", next);
        if (themePickerEl) {
            themePickerEl.querySelectorAll(".theme-swatch").forEach((btn) => {
                btn.classList.toggle("is-active", btn.dataset.themeValue === next);
            });
        }
    }

    function applyCustomTitle(title) {
        const clean = String(title || "").trim() || "标定你的幸运";
        state.customTitle = clean;
        if (mainTitleEl) mainTitleEl.textContent = `🎉 ${clean} 🎉`;
        if (customTitleInput && customTitleInput.value !== clean) {
            customTitleInput.value = clean;
        }
        document.title = `${clean} · 年会抽奖系统`;
    }

    function syncVolumeLabels() {
        const map = [
            ["sound-lever-pct", state.soundVolume.lever],
            ["sound-spin-pct", state.soundVolume.spin],
            ["sound-rebound-pct", state.soundVolume.rebound],
            ["sound-win-pct", state.soundVolume.win]
        ];
        map.forEach(([id, val]) => {
            const el = document.getElementById(id);
            if (el) el.textContent = `${Math.round((val ?? 1) * 100)}%`;
        });
    }

    function applySoundVolumes() {
        audioController.spin.volume = state.soundVolume.spin;
        audioController.win.volume = state.soundVolume.win;
        audioController.lever.volume = state.soundVolume.lever;
        audioController.rebound.volume = state.soundVolume.rebound;
        syncVolumeLabels();
    }

    function syncSoundMasterUI() {
        if (soundMasterToggle) soundMasterToggle.checked = !!state.masterSoundEnabled;
        if (soundChannelsEl) soundChannelsEl.classList.toggle("is-muted", !state.masterSoundEnabled);
    }

    // ====== 状态构建与双写持久化（LocalStorage + 服务端 /api/state） ======
    function buildFullSnapshot() {
        return {
            timestamp: Date.now(),
            prizes,
            winners: state.winners,
            history: state.history,
            participants: state.participants,
            settings: {
                machineCount: state.machineCount,
                spinDuration: state.spinDuration,
                drawMode: state.drawMode,
                masterSoundEnabled: !!state.masterSoundEnabled,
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
            }
        };
    }

    function triggerServerSync() {
        if (!backendOnline || !backend || typeof backend.scheduleStateSync !== "function") return;
        backend.scheduleStateSync(() => buildFullSnapshot(), 500);
    }

    function saveSettings(silent = false) {
        try {
            localStorage.setItem(
                STORAGE_KEY_SETTINGS,
                JSON.stringify(buildFullSnapshot().settings)
            );
            triggerServerSync();
            if (!silent) showToast("✓ 设置已保存", "success", 1300);
        } catch {}
    }

    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY_PRIZES, JSON.stringify(prizes));
            triggerServerSync();
        } catch (e) {
            console.error("保存奖项状态失败", e);
        }
    }

    function saveParticipants() {
        try {
            localStorage.setItem(STORAGE_KEY_PARTICIPANTS, JSON.stringify(state.participants));
            triggerServerSync();
        } catch (e) {
            console.error("保存参与名单失败", e);
        }
    }

    function saveWinners() {
        try {
            localStorage.setItem(STORAGE_KEY_WINNERS, JSON.stringify(state.winners));
            triggerServerSync();
        } catch (e) {
            console.error("保存中奖名单失败", e);
        }
    }

    function saveHistory() {
        try {
            localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(state.history));
            triggerServerSync();
        } catch (e) {
            console.error("保存历史记录失败", e);
        }
    }

    function applySettingsObject(parsed) {
        if (!parsed || typeof parsed !== "object") return;
        if (Number.isFinite(parsed.machineCount)) state.machineCount = clampInt(parsed.machineCount, 1, 5, 3);
        if (Number.isFinite(parsed.spinDuration)) state.spinDuration = clampInt(parsed.spinDuration, 2, 20, 5);
        if (typeof parsed.photoWallEnabled === "boolean") state.photoWallEnabled = parsed.photoWallEnabled;
        if (Number.isFinite(parsed.photoWallCols)) state.photoWallCols = clampInt(parsed.photoWallCols, 1, 9, 3);
        if (Number.isFinite(parsed.photoWallWidth)) state.photoWallWidth = clampInt(parsed.photoWallWidth, 10, 50, 23);
        if (typeof parsed.allowRepeatWinner === "boolean") state.allowRepeatWinner = parsed.allowRepeatWinner;
        if (typeof parsed.drawMode === "string" && ["row-sequence", "multi-stagger", "all-sync"].includes(parsed.drawMode)) {
            state.drawMode = parsed.drawMode;
        }
        if (typeof parsed.hotkeyKey === "string") state.hotkeyKey = parsed.hotkeyKey;
        if (typeof parsed.hotkeyEnabled === "boolean") state.hotkeyEnabled = parsed.hotkeyEnabled;
        if (typeof parsed.hotkeyContinuousPress === "boolean") state.hotkeyContinuousPress = parsed.hotkeyContinuousPress;
        if (typeof parsed.masterSoundEnabled === "boolean") state.masterSoundEnabled = parsed.masterSoundEnabled;
        if (parsed.soundEnabled) {
            ["spin", "win", "lever", "rebound"].forEach((k) => {
                if (typeof parsed.soundEnabled[k] === "boolean") state.soundEnabled[k] = parsed.soundEnabled[k];
            });
        }
        if (parsed.soundVolume) {
            ["spin", "win", "lever", "rebound"].forEach((k) => {
                state.soundVolume[k] = normalizeVolume(parsed.soundVolume[k], state.soundVolume[k]);
            });
        }
        if (typeof parsed.theme === "string") applyTheme(parsed.theme);
        if (typeof parsed.customTitle === "string") applyCustomTitle(parsed.customTitle);
    }

    function syncControlsFromState() {
        if (machineCountInput) machineCountInput.value = String(state.machineCount);
        if (spinDurationInput) spinDurationInput.value = String(state.spinDuration);
        if (drawModeSelect) drawModeSelect.value = state.drawMode;
        if (allowRepeatWinnerToggle) allowRepeatWinnerToggle.checked = !!state.allowRepeatWinner;
        if (hotkeyInput) hotkeyInput.value = state.hotkeyKey || "";
        if (hotkeyEnabledToggle) hotkeyEnabledToggle.checked = !!state.hotkeyEnabled;
        if (continuousPressToggle) continuousPressToggle.checked = !!state.hotkeyContinuousPress;
        if (photoWallToggle) photoWallToggle.checked = !!state.photoWallEnabled;
        if (photoWallColsInput) photoWallColsInput.value = String(state.photoWallCols);
        if (photoWallWidthInput) photoWallWidthInput.value = String(state.photoWallWidth);
        if (soundLeverToggle) soundLeverToggle.checked = !!state.soundEnabled.lever;
        if (soundSpinToggle) soundSpinToggle.checked = !!state.soundEnabled.spin;
        if (soundWinToggle) soundWinToggle.checked = !!state.soundEnabled.win;
        if (soundReboundToggle) soundReboundToggle.checked = !!state.soundEnabled.rebound;
        if (soundLeverVolumeInput) soundLeverVolumeInput.value = String(state.soundVolume.lever);
        if (soundSpinVolumeInput) soundSpinVolumeInput.value = String(state.soundVolume.spin);
        if (soundWinVolumeInput) soundWinVolumeInput.value = String(state.soundVolume.win);
        if (soundReboundVolumeInput) soundReboundVolumeInput.value = String(state.soundVolume.rebound);
        syncSoundMasterUI();
        applySoundVolumes();
        applyTheme(state.theme);
        applyCustomTitle(state.customTitle);
    }

    function loadLocalData() {
        try {
            const savedSettings = localStorage.getItem(STORAGE_KEY_SETTINGS);
            if (savedSettings) applySettingsObject(JSON.parse(savedSettings));
        } catch {}
        try {
            const savedParticipants = localStorage.getItem(STORAGE_KEY_PARTICIPANTS);
            if (savedParticipants) {
                const arr = JSON.parse(savedParticipants);
                if (Array.isArray(arr)) state.participants = arr;
            }
        } catch {}
        try {
            const savedWinners = localStorage.getItem(STORAGE_KEY_WINNERS);
            if (savedWinners) {
                const arr = JSON.parse(savedWinners);
                if (Array.isArray(arr)) state.winners = arr;
            }
        } catch {}
        try {
            const savedHistory = localStorage.getItem(STORAGE_KEY_HISTORY);
            if (savedHistory) {
                const arr = JSON.parse(savedHistory);
                if (Array.isArray(arr)) state.history = arr;
            }
        } catch {}
    }

    function readStoredPrizes(key) {
        try {
            const savedPrizes = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(savedPrizes)) return savedPrizes.map(normalizePrizeItem).filter((p) => p.name);
        } catch {}
        return null;
    }

    // ====== 顶部状态条 ======
    function updateDrawStats() {
        const prize = getCurrentPrize();
        const cur = document.getElementById("stat-current-prize");
        const left = document.getElementById("stat-prize-left");
        const pool = document.getElementById("stat-pool-count");
        const total = document.getElementById("stat-total-count");
        if (cur) {
            cur.textContent = prize?.name || "—";
            cur.title = prize?.name || "";
        }
        if (left) left.textContent = String(prize?.count ?? 0);
        if (pool) pool.textContent = String(getValidParticipants(prize).length);
        if (total) {
            let t = state.participants.length;
            if (!state.allowRepeatWinner) {
                const uniqueIds = new Set([
                    ...state.participants.map((p) => String(p.id)),
                    ...state.winners.map((w) => String(w?.winner?.id ?? ""))
                ]);
                uniqueIds.delete("");
                t = uniqueIds.size;
            }
            total.textContent = String(t);
        }
    }

    // ====== 首次引导 ======
    function setupOnboarding() {
        const overlay = document.getElementById("onboarding-overlay");
        const startBtn = document.getElementById("onboarding-start");
        const sampleBtn = document.getElementById("onboarding-sample");
        const dismissCb = document.getElementById("onboarding-dismiss");
        if (!overlay) return;

        const dismissed = localStorage.getItem(ONBOARDING_KEY) === "1";
        if (!dismissed && state.participants.length === 0) {
            overlay.removeAttribute("hidden");
        }

        function close(dismissChecked) {
            overlay.setAttribute("hidden", "");
            if (dismissChecked) localStorage.setItem(ONBOARDING_KEY, "1");
        }

        startBtn?.addEventListener("click", () => {
            close(dismissCb?.checked);
            openSidebar("data");
        });
        sampleBtn?.addEventListener("click", () => {
            loadSampleParticipants();
            close(dismissCb?.checked);
        });
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) close(dismissCb?.checked);
        });
    }

    function setupAbout() {
        const aboutBtn = document.getElementById("about-btn");
        const modalEl = document.getElementById("about-modal");
        const closeBtn = modalEl?.querySelector(".about-close");
        if (!aboutBtn || !modalEl) return;
        aboutBtn.addEventListener("click", () => modalEl.removeAttribute("hidden"));
        closeBtn?.addEventListener("click", () => modalEl.setAttribute("hidden", ""));
        modalEl.addEventListener("click", (e) => {
            if (e.target === modalEl) modalEl.setAttribute("hidden", "");
        });
    }

    // ====== 历史记录 ======
    function formatHistoryTime(timestamp) {
        const date = new Date(timestamp);
        if (!Number.isFinite(date.getTime())) return "-";
        return date.toLocaleString("zh-CN", { hour12: false });
    }

    function formatHistoryWinners(winners) {
        if (!Array.isArray(winners) || winners.length === 0) return "无中奖信息";
        return winners.map((w) => `${w.name}（${w.id}）`).join("、");
    }

    function renderHistoryUI() {
        if (!historyList) return;
        historyList.innerHTML = "";
        const entries = Array.isArray(state.history) ? [...state.history] : [];
        if (historyPageCountEl) historyPageCountEl.textContent = `${entries.length} 条`;

        if (entries.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.innerHTML = `
                <div class="empty-state-icon">📋</div>
                <div class="empty-state-title">还没有抽奖记录</div>
                <div class="empty-state-desc">完成第一次抽奖后，每轮记录与撤销操作都会展示在这里</div>
            `;
            historyList.appendChild(empty);
            return;
        }

        entries.sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
        entries.forEach((entry) => {
            const item = document.createElement("div");
            item.className = "history-item";

            const header = document.createElement("div");
            header.className = "history-header";

            const meta = document.createElement("div");
            meta.className = "history-meta";

            const timeEl = document.createElement("div");
            timeEl.className = "history-time";
            timeEl.textContent = formatHistoryTime(entry?.timestamp);

            const titleEl = document.createElement("div");
            titleEl.className = "history-title";
            const count = Number.isFinite(entry?.winnerCount) ? entry.winnerCount : (entry?.winners?.length || 0);
            const type = entry?.type || "draw";
            const actionLabel = type === "undo" ? "撤销" : type === "remove" ? "移除" : "抽奖";
            const pill = document.createElement("span");
            pill.className = `history-type-pill history-type-${type}`;
            pill.textContent = actionLabel;
            titleEl.appendChild(pill);

            const textSpan = document.createElement("span");
            textSpan.textContent = `${entry?.prizeName || "未知奖项"} · ${count} 人`;
            titleEl.appendChild(textSpan);

            meta.appendChild(timeEl);
            meta.appendChild(titleEl);

            const actions = document.createElement("div");
            actions.className = "history-actions";
            if (type === "draw") {
                const btn = document.createElement("button");
                btn.className = "history-undo-btn";
                btn.textContent = entry.undone ? "已撤销" : "撤销本轮";
                btn.dataset.id = entry.id;
                btn.disabled = !!entry.undone;
                actions.appendChild(btn);
            } else {
                const status = document.createElement("div");
                status.className = "history-status";
                status.textContent = type === "remove" ? "已单个移除" : "撤销完成";
                actions.appendChild(status);
            }

            header.appendChild(meta);
            header.appendChild(actions);

            const winnersEl = document.createElement("div");
            winnersEl.className = "history-winners";
            winnersEl.textContent = formatHistoryWinners(entry?.winners);

            item.appendChild(header);
            item.appendChild(winnersEl);
            historyList.appendChild(item);
        });
    }

    async function undoDraw(entryId) {
        if (state.isSpinning) return;
        const entry = (state.history || []).find((h) => h?.id === entryId);
        if (!entry || entry.type !== "draw" || entry.undone) return;

        const ok = await showConfirm(
            "撤销本轮抽奖",
            `确定撤销「${entry.prizeName}」本轮 ${entry.winnerCount || entry.winners?.length || 0} 人的中奖记录吗？\n名额和奖池人员将自动回补。`,
            { okText: "确认撤销", danger: true }
        );
        if (!ok) return;

        const removedRecords = state.winners.filter((w) => w.drawId === entryId);
        const removedWinners = removedRecords.map((r) => r.winner);
        state.winners = state.winners.filter((w) => w.drawId !== entryId);
        entry.undone = true;

        const prize = findPrizeForRecord(entry);
        if (prize) {
            prize.count += removedWinners.length;
        }

        if (!entry.allowRepeatWinner) {
            const participantsSet = new Set(state.participants.map((p) => String(p.id)));
            const currentWinnersSet = new Set(state.winners.map((w) => String(w?.winner?.id ?? "")));
            removedWinners.forEach((w) => {
                const id = String(w?.id ?? "").trim();
                const name = String(w?.name ?? "").trim();
                if (!id || !name) return;
                if (participantsSet.has(id) || currentWinnersSet.has(id)) return;
                state.participants.push({ id, name, group: w?.group ?? 0 });
                participantsSet.add(id);
            });
        }

        state.history.push({
            id: makeHistoryId("undo"),
            type: "undo",
            timestamp: Date.now(),
            prizeId: entry.prizeId,
            prizeName: entry.prizeName,
            winners: removedWinners,
            winnerCount: removedWinners.length,
            refId: entry.id
        });

        saveState();
        saveParticipants();
        saveWinners();
        saveHistory();
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();
        updateStatus();
        showToast("已撤销本轮抽奖并回补名额", "success");
    }

    // ====== 中奖名单渲染（含搜索、奖项筛选与统计） ======
    function syncWinnersFilterOptions() {
        if (!winnersFilterSelect) return;
        const prev = winnersFilterSelect.value;
        const prizeNames = Array.from(new Set(state.winners.map((w) => w.prizeName).filter(Boolean)));
        winnersFilterSelect.innerHTML = '<option value="">全部奖项</option>';
        prizeNames.forEach((name) => {
            const opt = document.createElement("option");
            opt.value = name;
            opt.textContent = name;
            winnersFilterSelect.appendChild(opt);
        });
        if (prizeNames.includes(prev)) {
            winnersFilterSelect.value = prev;
        } else {
            winnersFilterPrize = "";
            winnersFilterSelect.value = "";
        }
    }

    function renderWinnersUI() {
        if (!winnersList) return;
        winnersList.innerHTML = "";
        syncWinnersFilterOptions();

        const totalCount = Array.isArray(state.winners) ? state.winners.length : 0;
        if (winnersPageCountEl) winnersPageCountEl.textContent = `${totalCount} 人`;

        if (totalCount === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.innerHTML = `
                <div class="empty-state-icon">🎯</div>
                <div class="empty-state-title">还没有中奖名单</div>
                <div class="empty-state-desc">导入名单后，按下空格或点击抽取按钮开始第一轮抽奖</div>
            `;
            winnersList.appendChild(empty);
            return;
        }

        const q = winnersSearchQuery.trim().toLowerCase();
        const filtered = state.winners.filter((item) => {
            if (winnersFilterPrize && item.prizeName !== winnersFilterPrize) return false;
            if (!q) return true;
            const name = String(item?.winner?.name ?? "").toLowerCase();
            const id = String(item?.winner?.id ?? "").toLowerCase();
            return name.includes(q) || id.includes(q);
        });

        if (filtered.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.innerHTML = `
                <div class="empty-state-icon">🔍</div>
                <div class="empty-state-title">没有匹配的中奖记录</div>
                <div class="empty-state-desc">请尝试更换搜索关键词或筛选条件</div>
            `;
            winnersList.appendChild(empty);
            return;
        }

        // 按奖项分组渲染
        const groups = new Map();
        filtered.forEach((record) => {
            const pName = record.prizeName || "未分类奖项";
            if (!groups.has(pName)) groups.set(pName, []);
            groups.get(pName).push(record);
        });

        const orderedNames = Array.from(groups.keys()).sort((a, b) => {
            const idxA = prizes.findIndex((p) => p.name === a);
            const idxB = prizes.findIndex((p) => p.name === b);
            return (idxA >= 0 ? idxA : 9999) - (idxB >= 0 ? idxB : 9999);
        });

        orderedNames.forEach((prizeName) => {
            const list = groups.get(prizeName);
            const group = document.createElement("div");
            group.className = "prize-group";

            const title = document.createElement("div");
            title.className = "prize-group-title";
            const nameSpan = document.createElement("span");
            nameSpan.textContent = prizeName;
            const countSpan = document.createElement("span");
            countSpan.className = "prize-group-count";
            countSpan.textContent = `${list.length} 人`;
            title.appendChild(nameSpan);
            title.appendChild(countSpan);

            const content = document.createElement("div");
            content.className = "prize-group-content";

            [...list].reverse().forEach((rec) => {
                const winner = rec.winner;
                const div = document.createElement("div");
                div.className = "winner-card";

                const b = document.createElement("b");
                b.textContent = winner.name;

                const small = document.createElement("small");
                small.textContent = winner.id;

                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "winner-card-delete";
                delBtn.title = "移除此中奖者（名额与奖池自动回补）";
                delBtn.setAttribute("aria-label", `移除 ${winner.name}`);
                delBtn.textContent = "×";
                delBtn.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    const ok = await showConfirm(
                        "移除中奖者",
                        `确定移除「${winner.name} (${winner.id})」在「${prizeName}」的中奖记录？\n该奖项名额将自动 +1，且人员将回到奖池。`,
                        { okText: "确认移除", danger: true }
                    );
                    if (ok) removeWinner(winner.id, prizeName, rec.drawId);
                });

                div.appendChild(b);
                div.appendChild(small);
                div.appendChild(delBtn);
                content.appendChild(div);
            });

            group.appendChild(title);
            group.appendChild(content);
            winnersList.appendChild(group);
        });
    }

    // 修复：移除中奖者时回补奖池并写入历史记录
    function removeWinner(winnerId, prizeName, drawId) {
        const targetIndex = state.winners.findIndex(
            (w) =>
                String(w?.winner?.id) === String(winnerId) &&
                w.prizeName === prizeName &&
                (!drawId || w.drawId === drawId)
        );
        if (targetIndex < 0) return;

        const [removed] = state.winners.splice(targetIndex, 1);
        const prize = findPrizeForRecord(removed);
        if (prize) {
            prize.count = Math.max(0, (prize.count || 0) + 1);
        }

        // 回补到参与奖池（如果不允许重复中奖且此人不再有其他中奖记录）
        if (!state.allowRepeatWinner && removed?.winner) {
            const idStr = String(removed.winner.id ?? "").trim();
            const existsInPool = state.participants.some((p) => String(p.id) === idStr);
            const stillWon = state.winners.some((w) => String(w?.winner?.id ?? "") === idStr);
            if (idStr && !existsInPool && !stillWon) {
                state.participants.push({
                    id: idStr,
                    name: String(removed.winner.name ?? "").trim(),
                    group: removed.winner.group ?? 0
                });
            }
        }

        state.history.push({
            id: makeHistoryId("remove"),
            type: "remove",
            timestamp: Date.now(),
            prizeId: prize?.id ?? removed?.prizeId ?? null,
            prizeName,
            winners: [removed.winner],
            winnerCount: 1
        });

        saveState();
        saveParticipants();
        saveWinners();
        saveHistory();
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();
        updateStatus();
        showToast(`已移除 ${removed.winner.name} 并回补名额`, "success");
    }

    function applyNoRepeatFilter() {
        if (state.allowRepeatWinner) return;
        if (!Array.isArray(state.participants) || state.participants.length === 0) return;
        const wonIds = new Set(
            (state.winners || [])
                .map((w) => String(w?.winner?.id ?? "").trim())
                .filter(Boolean)
        );
        if (wonIds.size === 0) return;
        state.participants = state.participants.filter((p) => !wonIds.has(String(p?.id ?? "").trim()));
    }

    // ====== 照片墙 ======
    function waitImagesLoaded(imgEls) {
        const list = Array.from(imgEls || []);
        const TIMEOUT_MS = 2500;
        return Promise.all(
            list.map((img) => {
                if (img.complete) return Promise.resolve();
                return new Promise((resolve) => {
                    const timer = setTimeout(resolve, TIMEOUT_MS);
                    const finish = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                    img.addEventListener("load", finish, { once: true });
                    img.addEventListener("error", finish, { once: true });
                });
            })
        );
    }

    function pickTileClass() {
        const r = Math.random();
        if (r < 0.1) return "tile-big";
        if (r < 0.28) return "tile-wide";
        if (r < 0.46) return "tile-tall";
        return "";
    }

    function buildPhotoWallGrid(urls, tileCount) {
        const grid = document.createElement("div");
        grid.className = "photo-wall-grid";
        const shuffled = shuffleArray(urls);
        const count = Math.max(1, tileCount);
        const maxRetry = Math.max(1, Math.min(shuffled.length, 6));
        for (let i = 0; i < count; i++) {
            const tile = document.createElement("div");
            const sizeClass = pickTileClass();
            tile.className = sizeClass ? `photo-tile ${sizeClass}` : "photo-tile";
            const img = document.createElement("img");
            img.loading = "eager";
            img.decoding = "async";
            const assignSrc = (attempt) => {
                const retry = Number.isFinite(attempt) ? attempt : 0;
                if (!shuffled.length || retry >= maxRetry) {
                    img.removeAttribute("src");
                    img.style.display = "none";
                    return;
                }
                img.dataset.retry = String(retry);
                img.src = shuffled[(i + retry) % shuffled.length];
            };
            assignSrc(0);
            img.addEventListener("error", () => {
                const next = Number.parseInt(img.dataset.retry || "0", 10) + 1;
                assignSrc(next);
            });
            tile.appendChild(img);
            grid.appendChild(tile);
        }
        return grid;
    }

    function startPhotoWallScroll(wallKey, trackEl, firstGridEl, speedMultiplier, startOffsetRatio) {
        if (!trackEl || !firstGridEl) return;
        const wall = state.photoWalls[wallKey];
        if (wall?.anim) {
            try { wall.anim.cancel(); } catch {}
            wall.anim = null;
        }
        const distance = Math.round(firstGridEl.getBoundingClientRect().height);
        if (!distance || distance < 50) return;
        const offset = Math.round(distance * (startOffsetRatio || 0));
        const normalizedOffset = ((offset % distance) + distance) % distance;
        const duration = Math.max(16000, (distance * 38) / Math.max(0.6, speedMultiplier || 1));
        const anim = trackEl.animate(
            [
                { transform: `translate3d(0, ${-normalizedOffset}px, 0)` },
                { transform: `translate3d(0, ${-(distance + normalizedOffset)}px, 0)` }
            ],
            { duration, iterations: Infinity, easing: "linear" }
        );
        if (wall) wall.anim = anim;
    }

    function stopPhotoWalls() {
        const leftEl = document.getElementById("photo-wall");
        const rightEl = document.getElementById("photo-wall-right");
        if (leftEl) leftEl.style.display = "none";
        if (rightEl) rightEl.style.display = "none";
        ["left", "right"].forEach((key) => {
            const wall = state.photoWalls[key];
            if (wall?.anim) {
                try { wall.anim.cancel(); } catch {}
                wall.anim = null;
            }
            if (wall) {
                wall.trackEl = null;
                wall.gridEl = null;
            }
        });
    }

    async function ensurePhotoWallUrls() {
        if (state.photoWallUrls && state.photoWallUrls.length) return state.photoWallUrls;
        let urls = [];
        if (backend && typeof backend.fetchPhotowall === "function") {
            urls = await backend.fetchPhotowall();
        } else {
            try {
                const res = await fetch(`./api/photowall?v=${Date.now()}`, { cache: "no-store" });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data)) urls = data.map((u) => String(u || "").trim()).filter(Boolean);
                }
            } catch {}
        }
        state.photoWallUrls = urls;
        return urls;
    }

    async function setupPhotoWalls() {
        const leftEl = document.getElementById("photo-wall");
        const leftTrack = document.getElementById("photo-wall-track");
        const rightEl = document.getElementById("photo-wall-right");
        const rightTrack = document.getElementById("photo-wall-track-right");
        if (!leftEl || !leftTrack || !rightEl || !rightTrack) return;

        if (!state.photoWallEnabled) {
            stopPhotoWalls();
            return;
        }

        const urls = await ensurePhotoWallUrls();
        if (!urls.length) {
            stopPhotoWalls();
            return;
        }

        leftEl.style.display = "block";
        rightEl.style.display = "block";
        const cols = state.photoWallCols || 3;
        leftEl.style.setProperty("--photo-wall-cols", cols);
        rightEl.style.setProperty("--photo-wall-cols", cols);
        const widthVal = state.photoWallWidth || 23;
        leftEl.style.setProperty("--photo-wall-width", `${widthVal}vw`);
        rightEl.style.setProperty("--photo-wall-width", `${widthVal}vw`);

        const leftViewport = leftEl.querySelector(".photo-wall-viewport");
        const viewportHeight = leftViewport ? leftViewport.clientHeight : window.innerHeight;
        const approxRows = Math.ceil(viewportHeight / 100) + 14;
        const tileCount = Math.max(60, Math.min(120, Math.max(approxRows * 6, urls.length * 4)));

        const leftGridA = buildPhotoWallGrid(urls, tileCount);
        leftTrack.replaceChildren(leftGridA);
        await waitImagesLoaded(leftGridA.querySelectorAll("img"));
        leftTrack.appendChild(leftGridA.cloneNode(true));
        await waitImagesLoaded(leftTrack.querySelectorAll("img"));
        state.photoWalls.left.trackEl = leftTrack;
        state.photoWalls.left.gridEl = leftGridA;

        const rightGridA = buildPhotoWallGrid(urls, tileCount);
        rightTrack.replaceChildren(rightGridA);
        await waitImagesLoaded(rightGridA.querySelectorAll("img"));
        rightTrack.appendChild(rightGridA.cloneNode(true));
        await waitImagesLoaded(rightTrack.querySelectorAll("img"));
        state.photoWalls.right.trackEl = rightTrack;
        state.photoWalls.right.gridEl = rightGridA;

        startPhotoWallScroll("left", leftTrack, leftGridA, 1, 0);
        startPhotoWallScroll("right", rightTrack, rightGridA, 1.12, 0.52);

        if (!state.photoWallResizeBound) {
            state.photoWallResizeBound = true;
            window.addEventListener("resize", () => {
                if (state.photoWallResizeTimer) window.clearTimeout(state.photoWallResizeTimer);
                state.photoWallResizeTimer = window.setTimeout(() => {
                    if (!state.photoWallEnabled) return;
                    const l = state.photoWalls.left;
                    const r = state.photoWalls.right;
                    if (l?.trackEl && l?.gridEl) startPhotoWallScroll("left", l.trackEl, l.gridEl, 1, 0);
                    if (r?.trackEl && r?.gridEl) startPhotoWallScroll("right", r.trackEl, r.gridEl, 1.12, 0.52);
                }, 140);
            });
        }
    }

    // 配置文件保存总名额，抽奖进度与快照保存剩余名额。
    function findPrizeForRecord(record) {
        return record.prizeId == null
            ? prizes.find((prize) => prize.name === record.prizeName)
            : prizes.find((prize) => String(prize.id) === String(record.prizeId));
    }

    function adjustPrizeCounts(prizeList, winners, direction) {
        const winsById = new Map();
        const legacyWinsByName = new Map();
        for (const winner of winners) {
            if (!winner) continue;
            const hasId = winner.prizeId != null;
            const counts = hasId ? winsById : legacyWinsByName;
            const key = hasId ? String(winner.prizeId) : winner.prizeName;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return prizeList.map((prize) => {
            const won = (winsById.get(String(prize.id)) ?? 0) + (legacyWinsByName.get(prize.name) ?? 0);
            return { ...prize, count: Math.max(0, prize.count + direction * won) };
        });
    }

    function writePrizeConfig(config) {
        const payload = JSON.stringify(config);
        prizeConfigWriteQueue = prizeConfigWriteQueue.then(async () => {
            const result = await backend?.savePrizesToServer(config);
            if (!result?.savedToServer) return false;
            try {
                if (localStorage.getItem(STORAGE_KEY_PENDING_PRIZE_CONFIG) === payload) {
                    localStorage.removeItem(STORAGE_KEY_PENDING_PRIZE_CONFIG);
                }
            } catch {}
            return true;
        }).catch(() => false);
        return prizeConfigWriteQueue;
    }

    function savePrizeConfigFile() {
        const config = adjustPrizeCounts(prizes, state.winners, 1);
        try {
            localStorage.setItem(STORAGE_KEY_PENDING_PRIZE_CONFIG, JSON.stringify(config));
        } catch {}
        return writePrizeConfig(config);
    }

    async function loadPrizeConfig(fallbackPrizes = readStoredPrizes(STORAGE_KEY_PRIZES)) {
        let config = readStoredPrizes(STORAGE_KEY_PENDING_PRIZE_CONFIG);
        if (!config) {
            try {
                const res = await fetch(`./prizes.json?v=${Date.now()}`, { cache: "no-store" });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data)) config = data.map(normalizePrizeItem).filter((p) => p.name);
                }
            } catch (e) {
                console.warn("prizes.json 加载失败，尝试使用本地存储", e);
            }
        }

        if (config) {
            prizes = adjustPrizeCounts(config, state.winners, -1);
        } else {
            prizes = fallbackPrizes ?? [
                { id: 1, name: "三等奖", count: 5, drawCount: 5, blacklist: [] },
                { id: 2, name: "二等奖", count: 3, drawCount: 3, blacklist: [] },
                { id: 3, name: "一等奖", count: 1, drawCount: 1, blacklist: [] }
            ];
        }
        saveState();
    }

    function initPrizeSelector() {
        if (!prizeSelector) return;
        prizeSelector.innerHTML = "";
        prizes.forEach((prize, index) => {
            const option = document.createElement("option");
            option.value = String(index);
            option.textContent = `${prize.name}（剩 ${prize.count}）`;
            prizeSelector.appendChild(option);
        });
        if (state.currentPrizeIndex >= prizes.length) {
            state.currentPrizeIndex = Math.max(0, prizes.length - 1);
        }
        prizeSelector.value = String(state.currentPrizeIndex);
        renderPrizeList();
    }

    function resetPrizeForm() {
        if (editPrizeIndexInput) editPrizeIndexInput.value = "";
        if (prizeFormTitle) prizeFormTitle.textContent = "➕ 新增奖项";
        if (cancelEditPrizeBtn) cancelEditPrizeBtn.setAttribute("hidden", "");
        if (addPrizeBtn) addPrizeBtn.textContent = "添加并保存配置";
        if (addPrizeNameInput) addPrizeNameInput.value = "";
        if (addPrizeCountInput) addPrizeCountInput.value = "1";
        if (addPrizeDrawCountInput) addPrizeDrawCountInput.value = "3";
        if (addPrizeBlacklistInput) addPrizeBlacklistInput.value = "";
    }

    function startEditPrize(index) {
        const prize = prizes[index];
        if (!prize) return;
        if (editPrizeIndexInput) editPrizeIndexInput.value = String(index);
        if (prizeFormTitle) prizeFormTitle.textContent = `✎ 编辑奖项`;
        if (cancelEditPrizeBtn) cancelEditPrizeBtn.removeAttribute("hidden");
        if (addPrizeBtn) addPrizeBtn.textContent = "保存奖项修改";
        if (addPrizeNameInput) addPrizeNameInput.value = prize.name;
        if (addPrizeCountInput) addPrizeCountInput.value = String(prize.count);
        if (addPrizeDrawCountInput) addPrizeDrawCountInput.value = String(prize.drawCount || 1);
        if (addPrizeBlacklistInput) {
            addPrizeBlacklistInput.value = Array.isArray(prize.blacklist) ? prize.blacklist.join(", ") : "";
        }
        document.getElementById("prize-editor-group")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function renderPrizeList() {
        const listEl = document.getElementById("prize-list");
        const countEl = document.getElementById("prize-count");
        if (!listEl) return;
        listEl.innerHTML = "";
        if (countEl) countEl.textContent = String(prizes.length);

        if (prizes.length === 0) {
            const empty = document.createElement("div");
            empty.className = "prize-list-item";
            empty.style.justifyContent = "center";
            empty.style.color = "rgba(255,255,255,0.45)";
            empty.textContent = "暂无奖项";
            listEl.appendChild(empty);
            return;
        }

        prizes.forEach((prize, index) => {
            const item = document.createElement("div");
            item.className = "prize-list-item";
            if (index === state.currentPrizeIndex) item.classList.add("is-current");

            const name = document.createElement("div");
            name.className = "prize-list-item-name";
            name.textContent = prize.name;
            name.title = prize.blacklist?.length
                ? `${prize.name}（排除分组：${prize.blacklist.join(",")}）`
                : prize.name;

            const count = document.createElement("div");
            count.className = "prize-list-item-count";
            count.textContent = `×${prize.count}`;

            const actions = document.createElement("div");
            actions.className = "prize-list-item-actions";

            const useBtn = document.createElement("button");
            useBtn.type = "button";
            useBtn.className = "prize-list-item-btn";
            useBtn.title = "切换为当前奖项";
            useBtn.textContent = "▶";
            useBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                switchToPrizeIndex(index);
            });

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "prize-list-item-btn";
            editBtn.title = "编辑此奖项";
            editBtn.textContent = "✎";
            editBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                startEditPrize(index);
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "prize-list-item-btn danger";
            delBtn.title = "删除此奖项";
            delBtn.textContent = "×";
            delBtn.addEventListener("click", async (e) => {
                e.stopPropagation();
                const ok = await showConfirm("删除奖项", `确定删除奖项「${prize.name}」？`, { okText: "删除", danger: true });
                if (!ok) return;
                prizes.splice(index, 1);
                if (state.currentPrizeIndex >= prizes.length) {
                    state.currentPrizeIndex = Math.max(0, prizes.length - 1);
                }
                saveState();
                await savePrizeConfigFile();
                initPrizeSelector();
                applyPrizeDrawCount(getCurrentPrize());
                updateStatus();
                showToast(`已删除「${prize.name}」`, "success");
            });

            actions.appendChild(useBtn);
            actions.appendChild(editBtn);
            actions.appendChild(delBtn);

            item.appendChild(name);
            item.appendChild(count);
            item.appendChild(actions);
            listEl.appendChild(item);
        });
    }

    function getCurrentPrize() {
        return prizes[state.currentPrizeIndex];
    }

    function applyPrizeDrawCount(prize) {
        if (!prize || !prize.drawCount) return;
        const next = clampInt(prize.drawCount, 1, 5, state.machineCount);
        if (next === state.machineCount) return;
        state.machineCount = next;
        if (machineCountInput) machineCountInput.value = String(next);
        if (!state.isSpinning) renderMachines(next, true);
    }

    function findNextAvailablePrizeIndex(fromIndex) {
        for (let i = fromIndex + 1; i < prizes.length; i++) {
            if (prizes[i] && prizes[i].count > 0) return i;
        }
        return -1;
    }

    function switchToPrizeIndex(index) {
        if (!Number.isFinite(index) || index < 0 || index >= prizes.length) return;
        state.currentPrizeIndex = index;
        if (prizeSelector) prizeSelector.value = String(index);
        applyPrizeDrawCount(prizes[index]);
        updateStatus();
        renderPrizeList();
    }

    function getValidParticipants(prize) {
        if (!prize) return [];
        let pool = [...state.participants];
        if (Array.isArray(prize.blacklist) && prize.blacklist.length > 0) {
            const blacklistSet = new Set(prize.blacklist.map((v) => String(v)));
            pool = pool.filter((p) => {
                const g = p.group !== undefined ? String(p.group) : "0";
                const n = String(p.name ?? "");
                return !blacklistSet.has(g) && !blacklistSet.has(n);
            });
        }
        return pool;
    }

    function updateStatus() {
        const prize = getCurrentPrize();
        if (sidebarPrizeLeft) sidebarPrizeLeft.textContent = String(prize?.count ?? 0);
        if (validParticipantsCountEl) validParticipantsCountEl.textContent = String(getValidParticipants(prize).length);
        updateDrawStats();

        if (totalParticipantsCount) {
            let total = state.participants.length;
            if (!state.allowRepeatWinner) {
                const uniqueIds = new Set([
                    ...state.participants.map((p) => String(p.id)),
                    ...state.winners.map((w) => String(w?.winner?.id ?? ""))
                ]);
                uniqueIds.delete("");
                total = uniqueIds.size;
            }
            totalParticipantsCount.textContent = String(total);
        }
        if (totalWinnersCount) totalWinnersCount.textContent = String(state.winners.length);

        // 同步下拉框剩余名额文案
        if (prizeSelector && prizeSelector.options[state.currentPrizeIndex] && prize) {
            prizeSelector.options[state.currentPrizeIndex].textContent = `${prize.name}（剩 ${prize.count}）`;
        }
        updateButtonStatus();
    }

    function updateButtonStatus() {
        const prize = getCurrentPrize();
        actionBtn.classList.remove("is-guide", "is-stop");

        if (state.isSpinning) {
            actionBtn.disabled = true;
            actionBtn.textContent = "抽奖中...";
            delete actionBtn.dataset.mode;
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (state.isContinuousSpinning) {
            actionBtn.disabled = false;
            actionBtn.classList.add("is-stop");
            actionBtn.textContent = "⏹ 停止揭晓";
            delete actionBtn.dataset.mode;
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (state.participants.length === 0) {
            actionBtn.disabled = false;
            actionBtn.classList.add("is-guide");
            actionBtn.textContent = "📂 导入名单或加载演示数据";
            actionBtn.dataset.mode = "import-guide";
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (!prize || prize.count <= 0) {
            const nextIndex = findNextAvailablePrizeIndex(state.currentPrizeIndex);
            if (nextIndex >= 0) {
                actionBtn.disabled = false;
                actionBtn.textContent = `切换下一奖项：${prizes[nextIndex].name}`;
                actionBtn.dataset.mode = "next-prize";
                actionBtn.dataset.nextPrizeIndex = String(nextIndex);
            } else {
                actionBtn.disabled = true;
                actionBtn.textContent = "🎉 全部奖项已抽完";
                delete actionBtn.dataset.mode;
                delete actionBtn.dataset.nextPrizeIndex;
            }
            return;
        }
        actionBtn.disabled = false;
        const hotkeyHint = state.hotkeyEnabled && state.hotkeyKey ? ` [${state.hotkeyKey}]` : "";
        actionBtn.textContent = `开始抽取 ${prize.name}${hotkeyHint}`;
        delete actionBtn.dataset.mode;
        delete actionBtn.dataset.nextPrizeIndex;
    }

    // ====== 老虎机渲染与滚动引擎 ======
    function buildRowsHtml(rowCount) {
        const windows = (reelClass) =>
            Array.from({ length: REEL_COUNT }, () =>
                `<div class="reel-window"><div class="reel ${reelClass}"><div class="reel-container"></div></div></div>`
            ).join("");

        let rowsHtml = "";
        for (let i = 0; i < rowCount; i++) {
            rowsHtml += `
                <div class="slot-row" data-row-index="${i}">
                    <div class="reel-frame reel-frame-grid">
                        ${windows("main-reel")}
                        <div class="payline"></div>
                    </div>
                </div>
            `.trim();
        }
        return `<div class="big-slot-machine"><div class="slot-rows-container">${rowsHtml}</div></div>`;
    }

    function fillReelStrip(reelEl, repeatCount, firstChar) {
        const container = reelEl.querySelector(".reel-container");
        container.innerHTML = "";
        const baseChars = [];
        for (let i = 0; i < repeatCount; i++) baseChars.push(randomChar());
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

    function initRow(rowEl) {
        const mainReels = Array.from(rowEl.querySelectorAll(".main-reel"));
        mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, randomChar()));
        return { root: rowEl, mainReels };
    }

    function resizeMachine() {
        const container = document.getElementById("machines-container");
        if (!container) return;
        const machine = container.querySelector(".big-slot-machine");
        if (!machine) return;
        const header = document.querySelector("#page-draw header");

        if (header) header.style.display = "";
        const prevTransform = machine.style.transform;
        machine.style.transform = "none";

        const mw = machine.offsetWidth;
        const mh = machine.offsetHeight;
        let cw = container.clientWidth;
        let ch = container.clientHeight;
        if (mw === 0 || mh === 0) return;

        let scaleX = cw / mw;
        let scaleY = ch / mh;

        if (header && scaleY < 0.56) {
            header.style.display = "none";
            ch = container.clientHeight;
            cw = container.clientWidth;
            scaleX = cw / mw;
            scaleY = ch / mh;
        }

        const scale = Math.min(scaleX, scaleY) * 0.92;
        const buttonScale = Math.max(0.85, Math.min(1.08, scale));
        document.documentElement.style.setProperty("--spin-button-scale", buttonScale.toFixed(3));
        machine.style.transformOrigin = "center center";
        machine.style.transform = `scale(${scale})`;
        if (!Number.isFinite(scale) || scale <= 0) {
            machine.style.transform = prevTransform || "";
            document.documentElement.style.removeProperty("--spin-button-scale");
        }
    }

    function renderMachines(count, withTransition = false) {
        const mount = () => {
            machinesContainer.innerHTML = buildRowsHtml(count);
            const rowEls = Array.from(machinesContainer.querySelectorAll(".slot-row"));
            state.machines = rowEls.map((row) => initRow(row));
            state.machines.forEach((m) => {
                m.mainReels.forEach((reel) => {
                    const reelDiv = reel.querySelector(".reel") || reel;
                    reelDiv.classList.add("idle-mode");
                });
            });
            setTimeout(resizeMachine, 0);
        };

        if (withTransition && machinesContainer) {
            return new Promise((resolve) => {
                machinesContainer.classList.add("machines-transition-out");
                setTimeout(() => {
                    mount();
                    machinesContainer.classList.remove("machines-transition-out");
                    machinesContainer.classList.add("machines-transition-in");
                    setTimeout(() => {
                        machinesContainer.classList.remove("machines-transition-in");
                        resolve();
                    }, 220);
                }, 150);
            });
        }
        mount();
        return Promise.resolve();
    }

    function resetMainReels() {
        state.machines.forEach((m) => {
            m.mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, randomChar()));
        });
    }

    function ensureIdleSpin() {
        state.machines.forEach((m) => {
            m.mainReels.forEach((reel) => {
                const reelDiv = reel.querySelector(".reel") || reel;
                reelDiv.classList.add("idle-mode");
            });
        });
    }

    function pickWinners(count) {
        const pool = getValidParticipants(getCurrentPrize());
        return shuffleArray(pool).slice(0, count);
    }

    function getReelItemHeight(reelEl) {
        const item = reelEl.querySelector(".reel-item");
        if (item && Number.isFinite(item.offsetHeight) && item.offsetHeight > 0) {
            return Math.round(item.offsetHeight);
        }
        const win = reelEl.closest(".reel-window");
        if (win && Number.isFinite(win.clientHeight) && win.clientHeight > 0) {
            return Math.round(win.clientHeight);
        }
        return MAIN_ITEM_HEIGHT;
    }

    function normalizeReelIndices(indices) {
        if (!Array.isArray(indices)) return [];
        const set = new Set();
        indices.forEach((i) => {
            if (!Number.isFinite(i)) return;
            const idx = Math.trunc(i);
            if (idx >= 0 && idx < REEL_COUNT) set.add(idx);
        });
        return Array.from(set).sort((a, b) => a - b);
    }

    async function spinReels(machine, targetChars, drawMode, reelIndices, options = {}) {
        if (!machine || !machine.mainReels) return;
        const indices = normalizeReelIndices(reelIndices);
        if (!indices.length) return;

        const speedMultRaw = Number(options?.speedMult);
        const speedMult = Number.isFinite(speedMultRaw) ? Math.max(0.25, speedMultRaw) : 1;
        const baseDurationRaw = Math.max(2000, state.spinDuration * 1000 - 3000);
        const baseDuration = Math.max(120, Math.floor(baseDurationRaw / speedMult));

        const isAllSync = drawMode === "all-sync";
        const targetPositions = [];
        const overshootPositions = [];
        const durations = [];
        const delays = [];
        const reboundDurations = [];
        const holdTimes = [];
        const bounceStarts = [];
        const settleOffsets = [];
        const settleDurations = [];

        const itemHeight = machine.mainReels[0] ? getReelItemHeight(machine.mainReels[0]) : MAIN_ITEM_HEIGHT;
        const lastReelExtraTime = Math.floor(Math.random() * 500);
        const REEL_DELAY_MS = isAllSync ? 0 : Math.max(0, Math.floor(ANIM_CONFIG.REEL_DELAY_MS / speedMult));

        const reelPromises = indices.map(async (reelIndex) => {
            await new Promise((resolve) => setTimeout(resolve, 0));
            const reel = machine.mainReels[reelIndex];
            if (!reel) return;
            const container = reel.querySelector(".reel-container");
            const currentItem = container.lastElementChild;
            const startChar = currentItem ? currentItem.textContent : randomChar();
            const startCharIndex = CHAR_SET.indexOf(startChar);
            const safeStartIndex = startCharIndex >= 0 ? startCharIndex : Math.floor(Math.random() * CHAR_SET.length);

            const targetChar = targetChars[reelIndex] ?? "0";
            const targetCharIndex = CHAR_SET.indexOf(targetChar);
            const safeTargetIndex = targetCharIndex >= 0 ? targetCharIndex : 0;

            const currentCount = container.querySelectorAll(".reel-item").length;

            let reelExtraTime = reelIndex * REEL_DELAY_MS;
            if (!isAllSync) {
                if (reelIndex === REEL_COUNT - 3) reelExtraTime += ANIM_CONFIG.REEL_EXTRA_END_3;
                if (reelIndex === REEL_COUNT - 2) reelExtraTime += ANIM_CONFIG.REEL_EXTRA_END_2;
                if (reelIndex === REEL_COUNT - 1) reelExtraTime += ANIM_CONFIG.REEL_EXTRA_END_1;
            }
            let totalDuration = baseDuration + reelExtraTime;
            if (reelIndex === REEL_COUNT - 1 && !isAllSync) {
                totalDuration += lastReelExtraTime + ANIM_CONFIG.LAST_REEL_EXTRA_MS;
            }
            totalDuration = Math.max(60, Math.floor(totalDuration / speedMult));
            durations[reelIndex] = totalDuration;

            const minSpinLength = Math.max(20, Math.floor(totalDuration / ANIM_CONFIG.SPEED_FACTOR));
            const LEN = CHAR_SET.length;
            const delta = (safeTargetIndex - safeStartIndex + LEN) % LEN;
            let spinLength = delta;
            while (spinLength < minSpinLength) spinLength += LEN;

            const fragment = document.createDocumentFragment();
            for (let i = 1; i <= spinLength; i++) {
                const div = document.createElement("div");
                div.className = i === spinLength ? "reel-item reel-target" : "reel-item";
                div.textContent = CHAR_SET[(safeStartIndex + i) % LEN];
                fragment.appendChild(div);
            }
            for (let k = 1; k <= 4; k++) {
                const div = document.createElement("div");
                div.className = "reel-item reel-extra";
                div.textContent = CHAR_SET[(safeTargetIndex + k) % LEN];
                fragment.appendChild(div);
            }

            const reelDiv = reel.querySelector(".reel") || reel;
            reelDiv.classList.remove("idle-mode");
            void reelDiv.offsetHeight;
            container.appendChild(fragment);

            const finalPos = -((currentCount + spinLength - 1) * itemHeight);
            targetPositions[reelIndex] = finalPos;
            const overshoot = ANIM_CONFIG.OVERSHOOT_MIN + Math.random() * ANIM_CONFIG.OVERSHOOT_RANGE;
            overshootPositions[reelIndex] = finalPos - overshoot * itemHeight;
            delays[reelIndex] = Math.max(0, Math.floor(ANIM_CONFIG.DOM_START_DELAY_MS / speedMult));

            let reboundDuration = ANIM_CONFIG.REBOUND_MIN_MS + Math.floor(Math.random() * ANIM_CONFIG.REBOUND_RANGE_MS);
            if (reelIndex === REEL_COUNT - 2) reboundDuration = Math.floor(reboundDuration * ANIM_CONFIG.REBOUND_END_MULT_2);
            if (reelIndex === REEL_COUNT - 1) reboundDuration = Math.floor(reboundDuration * ANIM_CONFIG.REBOUND_END_MULT_1);
            reboundDurations[reelIndex] = Math.max(1, Math.floor(reboundDuration / speedMult));

            let holdTime = ANIM_CONFIG.HOLD_BASE - reelIndex * ANIM_CONFIG.HOLD_STEP + Math.floor(Math.random() * ANIM_CONFIG.HOLD_JITTER);
            if (reelIndex >= REEL_COUNT - 2) holdTime -= ANIM_CONFIG.HOLD_END_REDUCTION;
            holdTimes[reelIndex] = Math.max(ANIM_CONFIG.HOLD_MIN, Math.floor((holdTime * ANIM_CONFIG.HOLD_SCALE) / speedMult));

            settleOffsets[reelIndex] = (0.06 + Math.random() * 0.04) * itemHeight;
            let settleDuration = ANIM_CONFIG.SETTLE_MIN_MS + Math.floor(Math.random() * ANIM_CONFIG.SETTLE_RANGE_MS);
            if (reelIndex >= REEL_COUNT - 2) settleDuration = Math.floor(settleDuration * ANIM_CONFIG.SETTLE_END_MULT);
            settleDurations[reelIndex] = Math.max(1, Math.floor((settleDuration * ANIM_CONFIG.FINAL_SETTLE_SPEED_MULT) / speedMult));
        });

        await Promise.all(reelPromises);

        let maxOvershootEndTime = 0;
        indices.forEach((i) => {
            const t = (delays[i] || 0) + (durations[i] || 0);
            if (t > maxOvershootEndTime) maxOvershootEndTime = t;
        });

        const maxWait = Math.max(0, Math.floor(ANIM_CONFIG.MAX_WAIT_MS / speedMult));
        indices.forEach((i) => {
            const overshootEnd = (delays[i] || 0) + (durations[i] || 0);
            const minStart = overshootEnd + 20;
            const targetStart = minStart + (holdTimes[i] || 0);
            const latestStart = Math.max(minStart, maxOvershootEndTime - maxWait);
            bounceStarts[i] = Math.min(targetStart, latestStart);
        });

        let maxEndTime = 0;
        indices.forEach((reelIndex) => {
            const reel = machine.mainReels[reelIndex];
            if (!reel) return;
            void reel.offsetHeight;

            window.setTimeout(() => {
                reel.style.transition = `transform ${durations[reelIndex]}ms cubic-bezier(0.1, 0.85, 0.25, 1)`;
                reel.style.transform = `translateY(${overshootPositions[reelIndex]}px)`;
            }, delays[reelIndex]);

            window.setTimeout(() => {
                reel.style.transition = `transform ${reboundDurations[reelIndex]}ms cubic-bezier(0.22, 0.9, 0.1, 1)`;
                reel.style.transform = `translateY(${targetPositions[reelIndex] + settleOffsets[reelIndex]}px)`;
                audioController.playRebound();
            }, bounceStarts[reelIndex]);

            const settleStart = bounceStarts[reelIndex] + reboundDurations[reelIndex];
            window.setTimeout(() => {
                reel.style.transition = `transform ${settleDurations[reelIndex]}ms cubic-bezier(0.2, 0.85, 0.3, 1)`;
                reel.style.transform = `translateY(${targetPositions[reelIndex]}px)`;
            }, settleStart);

            const thisEndTime = settleStart + settleDurations[reelIndex];
            if (thisEndTime > maxEndTime) maxEndTime = thisEndTime;
        });

        return new Promise((resolve) => window.setTimeout(resolve, maxEndTime + 200));
    }

    async function spinMachine(machine, winner, machineIndex, drawMode, options = {}) {
        const targetChars = normalizeIdTo8(winner.id).split("");
        return spinReels(machine, targetChars, drawMode, ALL_REEL_INDEXES, options);
    }

    function cleanupMachine(machine, winner) {
        if (!machine || !machine.mainReels) return;
        const targetChars = winner ? normalizeIdTo8(winner.id).split("") : null;
        machine.mainReels.forEach((reel, reelIndex) => {
            const firstChar = (targetChars ? targetChars[reelIndex] : "") || "0";
            fillReelStrip(reel, MAIN_REPEAT, firstChar);
            setTimeout(() => reel.classList.add("idle-mode"), 50);
        });
    }

    // ====== 彩纸特效与中奖弹窗 ======
    const PRIZE_EFFECTS = {
        "特等奖": { type: "fireworks", colors: ["#ff0000", "#ffd700", "#ffffff"] },
        "一等奖": { type: "schoolPride", colors: ["#ffd700", "#ffeb3b"] },
        "二等奖": { type: "realistic", count: 200 },
        "default": { type: "stars" }
    };

    function triggerConfetti(prizeName) {
        if (typeof confetti === "undefined") return;
        const matchedKey = Object.keys(PRIZE_EFFECTS).find((k) => k !== "default" && prizeName.includes(k));
        const config = PRIZE_EFFECTS[matchedKey] || PRIZE_EFFECTS.default;
        const duration = 2800;
        const animationEnd = Date.now() + duration;

        if (config.type === "fireworks") {
            const interval = setInterval(() => {
                const timeLeft = animationEnd - Date.now();
                if (timeLeft <= 0) return clearInterval(interval);
                confetti({
                    startVelocity: 30,
                    spread: 360,
                    ticks: 60,
                    zIndex: 2100,
                    particleCount: 45 * (timeLeft / duration),
                    origin: { x: Math.random(), y: Math.random() - 0.2 },
                    colors: config.colors
                });
            }, 250);
        } else if (config.type === "schoolPride") {
            (function frame() {
                confetti({ particleCount: 2, angle: 60, spread: 55, origin: { x: 0 }, colors: config.colors, zIndex: 2100 });
                confetti({ particleCount: 2, angle: 120, spread: 55, origin: { x: 1 }, colors: config.colors, zIndex: 2100 });
                if (Date.now() < animationEnd) requestAnimationFrame(frame);
            })();
        } else if (config.type === "realistic") {
            const count = 200;
            const defaults = { origin: { y: 0.7 }, zIndex: 2100 };
            const fire = (ratio, opts) => confetti({ ...defaults, ...opts, particleCount: Math.floor(count * ratio) });
            fire(0.25, { spread: 26, startVelocity: 55 });
            fire(0.2, { spread: 60 });
            fire(0.35, { spread: 100, decay: 0.91, scalar: 0.8 });
            fire(0.1, { spread: 120, startVelocity: 25, decay: 0.92, scalar: 1.2 });
            fire(0.1, { spread: 120, startVelocity: 45 });
        } else {
            const defaults = {
                spread: 360,
                ticks: 50,
                gravity: 0,
                decay: 0.94,
                startVelocity: 30,
                shapes: ["star"],
                colors: ["FFE400", "FFBD00", "E89400", "FFCA6C", "FDFFB8"],
                zIndex: 2100
            };
            const shoot = () => {
                confetti({ ...defaults, particleCount: 40, scalar: 1.2, shapes: ["star"] });
                confetti({ ...defaults, particleCount: 10, scalar: 0.75, shapes: ["circle"] });
            };
            setTimeout(shoot, 0);
            setTimeout(shoot, 120);
            setTimeout(shoot, 240);
        }
    }

    function showWinnersModal(winners, prizeName) {
        let container = document.getElementById("lottery-popup");
        if (!container) {
            container = document.createElement("div");
            container.id = "lottery-popup";
            container.className = "lottery-popup-container hidden";
            container.innerHTML = `
                <div class="lottery-popup" role="dialog" aria-modal="true">
                    <div class="popup-header">
                        <h2 class="award-name"></h2>
                        <button class="close-btn-icon" type="button" aria-label="关闭">×</button>
                    </div>
                    <div class="popup-body"></div>
                    <div class="popup-footer">
                        <button class="popup-btn popup-btn-close" type="button">收下好运 (Esc)</button>
                    </div>
                </div>
            `;
            document.body.appendChild(container);
            container.querySelector(".close-btn-icon").onclick = hideModal;
            container.querySelector(".popup-btn-close").onclick = hideModal;
            container.addEventListener("click", (e) => {
                if (e.target === container) hideModal();
            });
        }

        const awardNameEl = container.querySelector(".award-name");
        const bodyEl = container.querySelector(".popup-body");
        awardNameEl.textContent = `🏆 ${prizeName} 🏆`;
        bodyEl.innerHTML = "";

        const count = winners.length;
        winners.forEach((w, idx) => {
            const card = document.createElement("div");
            card.className = "winner-card-new";
            card.style.animationDelay = `${idx * 65}ms`;

            const nameDiv = document.createElement("div");
            nameDiv.className = "winner-name-new";
            nameDiv.textContent = w.name;
            nameDiv.dataset.nameLength = String(w.name?.length ?? 0);

            const idDiv = document.createElement("div");
            idDiv.className = "winner-id-new";
            idDiv.textContent = w.id;

            card.appendChild(nameDiv);
            card.appendChild(idDiv);
            bodyEl.appendChild(card);
        });

        container.classList.remove("hidden");
        requestAnimationFrame(() => {
            const width = bodyEl.clientWidth;
            const height = bodyEl.clientHeight;
            const ratio = width > 0 && height > 0 ? width / height : 1;
            let cols = Math.ceil(Math.sqrt(count * ratio));
            cols = Math.max(1, Math.min(count, cols));
            const rows = Math.max(1, Math.ceil(count / cols));
            bodyEl.style.setProperty("--popup-cols", String(cols));
            bodyEl.style.setProperty("--popup-rows", String(rows));

            const sampleCard = bodyEl.querySelector(".winner-card-new");
            if (sampleCard) {
                const cw = sampleCard.clientWidth;
                const ch = sampleCard.clientHeight;
                if (cw > 0 && ch > 0) {
                    const nameSize = Math.max(16, Math.min(Math.floor(ch * 0.36), Math.floor(cw * 0.18)));
                    const idSize = Math.max(12, Math.min(Math.floor(ch * 0.2), Math.floor(cw * 0.12)));
                    bodyEl.style.setProperty("--popup-name-size", `${nameSize}px`);
                    bodyEl.style.setProperty("--popup-id-size", `${idSize}px`);
                }
            }
        });

        triggerConfetti(prizeName);
    }

    function hideModal() {
        const popup = document.getElementById("lottery-popup");
        if (popup) popup.classList.add("hidden");
    }

    function isWinnerPopupOpen() {
        const popup = document.getElementById("lottery-popup");
        return !!popup && !popup.classList.contains("hidden");
    }

    // ====== 抽奖主流程 ======
    function startContinuousSpin() {
        if (state.isSpinning || state.isContinuousSpinning) return;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;

        const validPool = getValidParticipants(prize);
        if (validPool.length === 0) {
            showToast("当前奖项无符合条件的可参与人员（可能已被排除名单过滤）", "warning", 3500);
            return;
        }

        const count = Math.min(state.machineCount, prize.count, validPool.length);
        if (count <= 0) return;

        if (count !== state.machines.length) {
            state.machineCount = count;
            if (machineCountInput) machineCountInput.value = String(count);
            renderMachines(count, true).then(() => {
                resetMainReels();
                ensureIdleSpin();
            });
        } else {
            resetMainReels();
            ensureIdleSpin();
        }

        state.isContinuousSpinning = true;
        stepDrawState = null;
        updateButtonStatus();
        audioController.playLever();
        audioController.playSpin();
    }

    async function stopContinuousAndDraw(options = {}) {
        if (!state.isContinuousSpinning || state.isSpinning) return;
        state.isContinuousSpinning = false;
        stepDrawState = null;
        await startDraw(options);
    }

    async function startDraw(options = {}) {
        if (state.isSpinning) return;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;

        const validPool = getValidParticipants(prize);
        if (validPool.length === 0) {
            showToast("当前奖项无符合条件的可参与人员", "warning", 3500);
            return;
        }

        const count = Math.min(state.machineCount, prize.count, validPool.length);
        if (count <= 0) return;

        if (count !== state.machines.length) {
            state.machineCount = count;
            if (machineCountInput) machineCountInput.value = String(count);
            await renderMachines(count, true);
        }

        if (state.drawMode !== "row-sequence") {
            state.machines.forEach((m) => {
                m.mainReels.forEach((reel) => {
                    const reelDiv = reel.querySelector(".reel") || reel;
                    reelDiv.classList.remove("idle-mode");
                    void reelDiv.offsetHeight;
                });
            });
        }

        state.isSpinning = true;
        updateButtonStatus();
        audioController.playLever();
        audioController.playSpin();

        const winners = pickWinners(count);
        const speedMult = Number.isFinite(options?.speedMult) ? options.speedMult : 1;

        if (state.drawMode === "row-sequence") {
            for (let i = 0; i < winners.length; i += 1) {
                await spinMachine(state.machines[i], winners[i], i, state.drawMode, { speedMult });
            }
        } else {
            await Promise.all(
                winners.map((w, idx) => spinMachine(state.machines[idx], w, idx, state.drawMode, { speedMult }))
            );
        }

        audioController.stopSpin();
        audioController.playWin();
        finalizeDraw(prize, winners);
    }

    function finalizeDraw(prize, winners) {
        const now = Date.now();
        if (!state.allowRepeatWinner) {
            const winnerIds = new Set(winners.map((w) => String(w.id)));
            state.participants = state.participants.filter((p) => !winnerIds.has(String(p.id)));
        }
        prize.count = Math.max(0, prize.count - winners.length);

        const drawId = makeHistoryId("draw");
        state.history.push({
            id: drawId,
            type: "draw",
            timestamp: now,
            prizeId: prize.id,
            prizeName: prize.name,
            winners: winners.map((w) => ({
                id: String(w.id ?? "").trim(),
                name: String(w.name ?? "").trim(),
                group: w.group ?? 0
            })),
            winnerCount: winners.length,
            allowRepeatWinner: !!state.allowRepeatWinner,
            undone: false
        });

        winners.forEach((w) => {
            state.winners.push({
                winner: w,
                prizeName: prize.name,
                prizeId: prize.id,
                drawId,
                timestamp: now
            });
        });

        saveState();
        saveParticipants();
        saveWinners();
        saveHistory();
        renderWinnersUI();
        renderHistoryUI();
        renderPrizeList();

        showWinnersModal(winners, prize.name);
        state.machines.forEach((m, idx) => cleanupMachine(m, winners[idx]));

        state.isSpinning = false;
        state.isContinuousSpinning = false;
        updateStatus();
    }

    // 连续点按逐位/逐行模式
    async function ensureStepDrawState() {
        if (stepDrawState) return stepDrawState;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return null;
        const validPool = getValidParticipants(prize);
        if (validPool.length === 0) {
            showToast("当前奖项无符合条件的可参与人员", "warning");
            return null;
        }
        const count = Math.min(state.machineCount, prize.count, validPool.length);
        if (count <= 0) return null;
        if (count !== state.machines.length) {
            state.machineCount = count;
            if (machineCountInput) machineCountInput.value = String(count);
            await renderMachines(count, true);
        }
        const winners = pickWinners(count);
        const targets = winners.map((w) => normalizeIdTo8(w.id).split(""));
        stepDrawState = {
            prize,
            winners,
            targets,
            mode: state.drawMode,
            rowIndex: 0,
            colIndex: 0,
            reelIndex: 0
        };
        return stepDrawState;
    }

    async function stopStepByMode(speedMult) {
        const stepState = await ensureStepDrawState();
        if (!stepState) return;
        const { winners, targets } = stepState;

        if (stepState.mode === "row-sequence") {
            const rowIndex = stepState.rowIndex;
            if (rowIndex >= winners.length) return;
            await spinReels(state.machines[rowIndex], targets[rowIndex], stepState.mode, [stepState.reelIndex], { speedMult });
            stepState.reelIndex += 1;
            if (stepState.reelIndex >= REEL_COUNT) {
                stepState.reelIndex = 0;
                stepState.rowIndex += 1;
            }
            if (stepState.rowIndex >= winners.length) {
                audioController.stopSpin();
                audioController.playWin();
                finalizeDraw(stepState.prize, winners);
                stepDrawState = null;
            }
            return;
        }

        if (stepState.mode === "multi-stagger") {
            const colIndex = stepState.colIndex;
            if (colIndex >= REEL_COUNT) return;
            await Promise.all(state.machines.map((m, idx) => spinReels(m, targets[idx], stepState.mode, [colIndex], { speedMult })));
            stepState.colIndex += 1;
            if (stepState.colIndex >= REEL_COUNT) {
                audioController.stopSpin();
                audioController.playWin();
                finalizeDraw(stepState.prize, winners);
                stepDrawState = null;
            }
            return;
        }

        const rowIndex = stepState.rowIndex;
        if (rowIndex >= winners.length) return;
        await spinReels(state.machines[rowIndex], targets[rowIndex], stepState.mode, ALL_REEL_INDEXES, { speedMult });
        stepState.rowIndex += 1;
        if (stepState.rowIndex >= winners.length) {
            audioController.stopSpin();
            audioController.playWin();
            finalizeDraw(stepState.prize, winners);
            stepDrawState = null;
        }
    }

    // ====== 侧边栏与 Tab 切换 ======
    function switchSidebarTab(tabName) {
        document.querySelectorAll(".sidebar-tab").forEach((btn) => {
            const active = btn.dataset.tab === tabName;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.querySelectorAll(".sidebar-panel").forEach((panel) => {
            if (panel.dataset.panel === tabName) {
                panel.removeAttribute("hidden");
                panel.classList.add("is-active");
            } else {
                panel.setAttribute("hidden", "");
                panel.classList.remove("is-active");
            }
        });
        if (tabName === "system" && backendOnline) {
            refreshBackupList();
        }
    }

    function openSidebar(tabName) {
        if (tabName) switchSidebarTab(tabName);
        sidebar.classList.add("open");
        sidebarBackdrop?.removeAttribute("hidden");
    }

    function closeSidebar() {
        sidebar.classList.remove("open");
        sidebarBackdrop?.setAttribute("hidden", "");
    }

    function setupSidebar() {
        sidebarToggle?.addEventListener("click", (e) => {
            e.stopPropagation();
            if (sidebar.classList.contains("open")) closeSidebar();
            else openSidebar();
        });
        sidebarClose?.addEventListener("click", closeSidebar);
        sidebarBackdrop?.addEventListener("click", closeSidebar);

        document.querySelectorAll(".sidebar-tab").forEach((btn) => {
            btn.addEventListener("click", () => switchSidebarTab(btn.dataset.tab));
        });
    }

    // ====== 演示名单与模板下载 ======
    function loadSampleParticipants() {
        const list =
            backend && typeof backend.generateSampleParticipants === "function"
                ? backend.generateSampleParticipants(40)
                : Array.from({ length: 40 }, (_, i) => ({
                      id: `2026${String(i + 1).padStart(4, "0")}`,
                      name: `幸运伙伴${String(i + 1).padStart(2, "0")}`,
                      group: i % 10 === 0 ? 3 : 0
                  }));
        state.participants = list;
        applyNoRepeatFilter();
        saveParticipants();
        resetMainReels();
        updateStatus();
        if (fileNameDisplay) fileNameDisplay.textContent = `内置演示名单（${state.participants.length} 人）`;
        showToast(`已加载 ${state.participants.length} 位演示参与者，随时可以开抽！`, "success");
    }

    function downloadTemplateCsv() {
        const csv =
            backend && typeof backend.buildTemplateCsv === "function"
                ? backend.buildTemplateCsv()
                : "\uFEFF工号,姓名,人员分组\r\n20260001,张明远,0\r\n20260002,李思琪,0\r\n20260003,王嘉豪,1\r\n";
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "抽奖名单模板.csv";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast("已下载名单模板 CSV（可用 Excel 打开编辑）", "success");
    }

    function exportWinnersCsv() {
        if (!state.winners || state.winners.length === 0) {
            showToast("暂无中奖名单可导出", "warning");
            return;
        }
        const rows = [["奖项", "工号", "姓名", "中奖时间"]];
        state.winners.forEach((w) => {
            const time = w.timestamp ? new Date(w.timestamp).toLocaleString("zh-CN", { hour12: false }) : "";
            rows.push([w.prizeName || "", String(w.winner?.id ?? ""), String(w.winner?.name ?? ""), time]);
        });
        const esc = (v) => {
            const s = String(v ?? "");
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const csv = "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `winners_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast("中奖名单 CSV 已导出", "success");
    }

    // ====== 服务端快照管理 ======
    async function refreshBackupList() {
        if (!backupListEl) return;
        if (!backendOnline || !backend) {
            backupListEl.innerHTML = '<div class="sidebar-hint">当前为纯静态离线模式，启动本地服务后自动启用服务端快照。</div>';
            return;
        }
        const backups = await backend.listBackups();
        backupListEl.innerHTML = "";
        if (!backups.length) {
            backupListEl.innerHTML = '<div class="sidebar-hint">暂无服务端快照，点击上方按钮即可创建。</div>';
            return;
        }
        backups.slice(0, 12).forEach((b) => {
            const row = document.createElement("div");
            row.className = "backup-list-item";
            const nameEl = document.createElement("div");
            nameEl.className = "backup-list-item-name";
            nameEl.textContent = b.name.replace(/^backup_/, "").replace(/\.json$/, "");
            nameEl.title = `${b.name} (${b.updatedAt || ""})`;

            const restoreBtn = document.createElement("button");
            restoreBtn.type = "button";
            restoreBtn.className = "prize-list-item-btn";
            restoreBtn.textContent = "恢复";
            restoreBtn.title = "恢复此快照";
            restoreBtn.addEventListener("click", async () => {
                const ok = await showConfirm("恢复服务端快照", `确认恢复快照「${b.name}」？\n当前页面状态将被覆盖。`, { okText: "确认恢复", danger: true });
                if (!ok) return;
                const data = await backend.loadBackup(b.name);
                if (!data) {
                    showToast("读取快照失败", "error");
                    return;
                }
                let snapshot = data;
                if (data.state && Array.isArray(data.prizes)) {
                    const winners = Array.isArray(data.state.winners) ? data.state.winners : [];
                    snapshot = { ...data.state, prizes: adjustPrizeCounts(data.prizes.map(normalizePrizeItem), winners, -1) };
                }
                const synced = await restoreSnapshot(snapshot);
                showToast(synced ? `已恢复快照 ${b.name}` : "已在浏览器恢复快照，服务端同步未完成", synced ? "success" : "warning");
            });

            row.appendChild(nameEl);
            row.appendChild(restoreBtn);
            backupListEl.appendChild(row);
        });
    }

    async function restoreSnapshot(data) {
        applyImportedSnapshot(data);
        const [configSaved, stateSaved] = await Promise.all([
            savePrizeConfigFile(),
            backendOnline && backend.syncState(buildFullSnapshot)
        ]);
        return configSaved && stateSaved;
    }

    function applyImportedSnapshot(data) {
        if (Array.isArray(data.prizes)) {
            prizes = data.prizes.map(normalizePrizeItem).filter((p) => p.name);
        }
        if (Array.isArray(data.winners)) state.winners = data.winners;
        if (Array.isArray(data.history)) state.history = data.history;
        if (Array.isArray(data.participants)) state.participants = data.participants;
        if (data.settings) applySettingsObject(data.settings);

        applyNoRepeatFilter();
        syncControlsFromState();
        saveState();
        saveParticipants();
        saveWinners();
        saveHistory();
        saveSettings(true);

        renderWinnersUI();
        renderHistoryUI();
        initPrizeSelector();
        applyPrizeDrawCount(getCurrentPrize());
        renderMachines(state.machineCount);
        setupPhotoWalls();
        updateStatus();
    }

    // ====== 全屏控制 ======
    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
            document.exitFullscreen?.().catch(() => {});
        }
    }

    function setupFullscreen() {
        fullscreenToggle?.addEventListener("click", toggleFullscreen);
        document.addEventListener("fullscreenchange", () => {
            if (fullscreenIcon) {
                fullscreenIcon.textContent = document.fullscreenElement ? "🗗" : "⛶";
            }
            setTimeout(resizeMachine, 120);
        });
    }

    // ====== 事件绑定 ======
    function setupEvents() {
        prizeSelector?.addEventListener("change", (e) => switchToPrizeIndex(Number(e.target.value)));
        loadSampleBtn?.addEventListener("click", loadSampleParticipants);
        downloadTemplateBtn?.addEventListener("click", downloadTemplateCsv);
        cancelEditPrizeBtn?.addEventListener("click", resetPrizeForm);

        // 主题与主标题
        customTitleInput?.addEventListener("input", (e) => applyCustomTitle(e.target.value));
        customTitleInput?.addEventListener("change", () => saveSettings());
        themePickerEl?.addEventListener("click", (e) => {
            const btn = e.target.closest(".theme-swatch");
            if (!btn) return;
            applyTheme(btn.dataset.themeValue);
            saveSettings();
        });

        // 快捷键配置
        if (hotkeyInput) {
            hotkeyInput.addEventListener("keydown", (e) => {
                e.preventDefault();
                if (["Escape", "Backspace", "Delete"].includes(e.key)) {
                    state.hotkeyKey = "";
                    hotkeyInput.value = "";
                    saveSettings();
                    updateStatus();
                    return;
                }
                const key = normalizeHotkeyKey(e.key);
                state.hotkeyKey = key;
                hotkeyInput.value = key;
                saveSettings();
                updateStatus();
            });
        }
        hotkeyEnabledToggle?.addEventListener("change", (e) => {
            state.hotkeyEnabled = !!e.target.checked;
            saveSettings();
            updateStatus();
        });
        continuousPressToggle?.addEventListener("change", (e) => {
            state.hotkeyContinuousPress = !!e.target.checked;
            saveSettings();
        });

        // 全局键盘事件（含 Esc 统一关闭、F 全屏、抽奖快捷键）
        window.addEventListener("keydown", async (e) => {
            if (e.key === "Escape") {
                if (confirmResolver) { confirmResolver(false); return; }
                if (isWinnerPopupOpen()) { hideModal(); return; }
                const aboutModal = document.getElementById("about-modal");
                if (aboutModal && !aboutModal.hasAttribute("hidden")) { aboutModal.setAttribute("hidden", ""); return; }
                const onboarding = document.getElementById("onboarding-overlay");
                if (onboarding && !onboarding.hasAttribute("hidden")) { onboarding.setAttribute("hidden", ""); return; }
                if (sidebar.classList.contains("open")) { closeSidebar(); return; }
                return;
            }

            const target = e.target;
            const isTyping = target && (target === hotkeyInput || target.closest?.("input, textarea, select") || target.isContentEditable);
            if (isTyping) return;

            if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                toggleFullscreen();
                return;
            }

            if (!state.hotkeyEnabled || !state.hotkeyKey || e.repeat) return;
            const key = normalizeHotkeyKey(e.key);
            if (!key || key !== state.hotkeyKey) return;

            e.preventDefault();
            if (isWinnerPopupOpen()) {
                hideModal();
                return;
            }
            if (actionBtn?.dataset?.mode === "next-prize" || actionBtn?.dataset?.mode === "import-guide") {
                actionBtn.click();
                return;
            }
            if (state.hotkeyContinuousPress) {
                if (!state.isContinuousSpinning) {
                    startContinuousSpin();
                    return;
                }
                if (stepDrawBusy) return;
                stepDrawBusy = true;
                try {
                    await stopStepByMode(FAST_STOP_SPEED_MULT);
                } finally {
                    stepDrawBusy = false;
                }
                return;
            }
            if (state.isContinuousSpinning && !state.isSpinning) {
                await stopContinuousAndDraw({ speedMult: FAST_STOP_SPEED_MULT });
                return;
            }
            if (actionBtn && !actionBtn.disabled) actionBtn.click();
        });

        // 允许重复中奖
        allowRepeatWinnerToggle?.addEventListener("change", (e) => {
            state.allowRepeatWinner = !!e.target.checked;
            saveSettings();
            if (!state.allowRepeatWinner) {
                applyNoRepeatFilter();
                saveParticipants();
            }
            updateStatus();
        });

        // 清空中奖名单
        clearWinnersBtn?.addEventListener("click", async () => {
            const ok = await showConfirm(
                "清空中奖名单与历史",
                "此操作将清空中奖名单与全部历史记录，并重新加载默认奖项名额。\n建议先导出 JSON 备份。",
                { okText: "确认清空", danger: true }
            );
            if (!ok) return;
            const resetPrizes = adjustPrizeCounts(prizes, state.winners, 1);
            state.winners = [];
            state.history = [];
            localStorage.removeItem(STORAGE_KEY_WINNERS);
            localStorage.removeItem(STORAGE_KEY_HISTORY);
            renderWinnersUI();
            renderHistoryUI();
            await loadPrizeConfig(resetPrizes);
            initPrizeSelector();
            updateStatus();
            triggerServerSync();
            showToast("已清空中奖名单与历史记录", "success");
        });

        // 历史记录撤销
        historyList?.addEventListener("click", (e) => {
            const btn = e.target.closest(".history-undo-btn");
            if (!btn || btn.disabled) return;
            const entryId = btn.dataset.id;
            if (entryId) undoDraw(entryId);
        });

        // 新增 / 就地编辑奖项
        addPrizeBtn?.addEventListener("click", async () => {
            const name = String(addPrizeNameInput?.value ?? "").trim();
            if (!name) {
                showToast("请输入奖项名称", "warning");
                return;
            }
            const count = clampInt(addPrizeCountInput?.value, 0, 999999, 1);
            const drawCount = clampInt(addPrizeDrawCountInput?.value, 1, 5, state.machineCount);
            const blacklist = parseBlacklistText(addPrizeBlacklistInput?.value);
            const editIdxRaw = editPrizeIndexInput?.value;

            if (editIdxRaw !== "" && Number.isFinite(Number(editIdxRaw)) && prizes[Number(editIdxRaw)]) {
                const idx = Number(editIdxRaw);
                prizes[idx] = { ...prizes[idx], name, count, drawCount, blacklist };
                saveState();
                const persisted = await savePrizeConfigFile();
                initPrizeSelector();
                switchToPrizeIndex(idx);
                resetPrizeForm();
                showToast(persisted ? `奖项「${name}」已更新并写回配置` : `奖项「${name}」已更新（本地生效）`, "success");
            } else {
                prizes.push({ id: getNextPrizeId(), name, count, drawCount, blacklist });
                saveState();
                const persisted = await savePrizeConfigFile();
                initPrizeSelector();
                switchToPrizeIndex(prizes.length - 1);
                resetPrizeForm();
                showToast(persisted ? `奖项「${name}」已新增并写回配置` : `奖项「${name}」已新增（本地生效）`, "success");
            }
        });

        // 老虎机参数（持久化！）
        machineCountInput?.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 1, 5, state.machineCount);
            e.target.value = String(next);
            state.machineCount = next;
            saveSettings();
            if (!state.isSpinning) renderMachines(next, true);
        });
        spinDurationInput?.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 2, 20, state.spinDuration);
            e.target.value = String(next);
            state.spinDuration = next;
            saveSettings();
        });
        drawModeSelect?.addEventListener("change", (e) => {
            state.drawMode = String(e.target.value || "row-sequence");
            saveSettings();
        });

        // 音效总开关、分轨开关、音量、试听
        soundMasterToggle?.addEventListener("change", (e) => {
            state.masterSoundEnabled = !!e.target.checked;
            syncSoundMasterUI();
            if (!state.masterSoundEnabled) audioController.stopSpin();
            saveSettings();
        });

        const soundTogglePairs = [
            [soundLeverToggle, "lever"],
            [soundSpinToggle, "spin"],
            [soundWinToggle, "win"],
            [soundReboundToggle, "rebound"]
        ];
        soundTogglePairs.forEach(([el, key]) => {
            el?.addEventListener("change", (e) => {
                state.soundEnabled[key] = !!e.target.checked;
                saveSettings();
            });
        });

        const soundVolPairs = [
            [soundLeverVolumeInput, "lever"],
            [soundSpinVolumeInput, "spin"],
            [soundWinVolumeInput, "win"],
            [soundReboundVolumeInput, "rebound"]
        ];
        soundVolPairs.forEach(([el, key]) => {
            el?.addEventListener("input", (e) => {
                const next = normalizeVolume(e.target.value, state.soundVolume[key]);
                state.soundVolume[key] = next;
                applySoundVolumes();
            });
            el?.addEventListener("change", () => saveSettings());
        });

        document.querySelectorAll("[data-preview-sound]").forEach((btn) => {
            btn.addEventListener("click", () => audioController.playPreview(btn.dataset.previewSound));
        });

        // 照片墙设置
        photoWallToggle?.addEventListener("change", (e) => {
            state.photoWallEnabled = !!e.target.checked;
            saveSettings();
            setupPhotoWalls();
        });
        photoWallColsInput?.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 1, 9, state.photoWallCols);
            e.target.value = String(next);
            state.photoWallCols = next;
            saveSettings();
            setupPhotoWalls();
        });
        photoWallWidthInput?.addEventListener("input", (e) => {
            const next = clampInt(e.target.value, 10, 50, state.photoWallWidth);
            state.photoWallWidth = next;
            document.getElementById("photo-wall")?.style.setProperty("--photo-wall-width", `${next}vw`);
            document.getElementById("photo-wall-right")?.style.setProperty("--photo-wall-width", `${next}vw`);
        });
        photoWallWidthInput?.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 10, 50, 23);
            e.target.value = String(next);
            state.photoWallWidth = next;
            saveSettings();
        });

        // Excel 导入（接入 LotteryBackend.parseExcelBuffer，兼容单列与多列）
        excelInput?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (fileNameDisplay) fileNameDisplay.textContent = file.name;

            const reader = new FileReader();
            reader.onload = (evt) => {
                try {
                    if (typeof XLSX === "undefined") {
                        throw new Error("Excel 解析库未加载，请检查网络连接");
                    }
                    let result;
                    if (backend && typeof backend.parseExcelBuffer === "function") {
                        result = backend.parseExcelBuffer(evt.target.result, XLSX);
                    } else {
                        const workbook = XLSX.read(new Uint8Array(evt.target.result), { type: "array" });
                        const sheetName = workbook.SheetNames[0];
                        const jsonData = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName]);
                        const participants = jsonData
                            .map((row, idx) => ({
                                id: String(row["工号"] ?? row["ID"] ?? row["id"] ?? `2026${String(idx + 1).padStart(4, "0")}`).trim(),
                                name: String(row["姓名"] ?? row["Name"] ?? row["name"] ?? Object.values(row)[0] ?? "").trim(),
                                group: Number(row["人员分组"] ?? row["Group"] ?? row["group"] ?? 0) || 0
                            }))
                            .filter((p) => p.id && p.name);
                        result = { participants, invalidCount: 0, dupCount: 0, mode: "two-col" };
                    }

                    if (!result.participants || result.participants.length === 0) {
                        showToast(`"${file.name}" 未解析到有效参与人员`, "error", 3500);
                        return;
                    }

                    state.participants = result.participants;
                    applyNoRepeatFilter();
                    saveParticipants();
                    resetMainReels();
                    updateStatus();

                    const ov = document.getElementById("onboarding-overlay");
                    if (ov && !ov.hasAttribute("hidden")) ov.setAttribute("hidden", "");

                    const extras = [];
                    if (result.mode === "single-col") extras.push("已自动分配 8 位工号");
                    if (result.invalidCount > 0) extras.push(`忽略 ${result.invalidCount} 行无效数据`);
                    if (result.dupCount > 0) extras.push(`合并 ${result.dupCount} 个重复工号`);
                    const suffix = extras.length ? `（${extras.join("，")}）` : "";
                    showToast(`成功导入 ${state.participants.length} 人${suffix}`, "success", 3500);
                } catch (err) {
                    console.error("Excel 解析失败", err);
                    showToast(`"${file.name}" 解析失败：${err instanceof Error ? err.message : "未知错误"}`, "error", 4000);
                }
                e.target.value = "";
            };
            reader.onerror = () => showToast(`"${file.name}" 读取失败`, "error");
            reader.readAsArrayBuffer(file);
        });

        // 导出 JSON / CSV / 导入 JSON
        exportBtn?.addEventListener("click", () => {
            const data = buildFullSnapshot();
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `lottery_backup_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast("完整进度 JSON 已导出", "success");
        });

        exportCsvBtn?.addEventListener("click", exportWinnersCsv);
        winnersExportCsvBtn?.addEventListener("click", exportWinnersCsv);
        printWinnersBtn?.addEventListener("click", () => window.print());

        winnersSearchInput?.addEventListener("input", (e) => {
            winnersSearchQuery = e.target.value || "";
            renderWinnersUI();
        });
        winnersFilterSelect?.addEventListener("change", (e) => {
            winnersFilterPrize = e.target.value || "";
            renderWinnersUI();
        });

        importInput?.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async (evt) => {
                try {
                    const data = JSON.parse(evt.target.result);
                    if (!Array.isArray(data.prizes) || !Array.isArray(data.winners)) {
                        throw new Error("无效的进度文件格式");
                    }
                    const ok = await showConfirm(
                        "导入进度文件",
                        `包含 ${data.winners.length} 条中奖记录与 ${data.participants?.length || 0} 名参与者。\n导入后将覆盖当前状态，是否继续？`,
                        { okText: "确认导入" }
                    );
                    if (ok) {
                        const synced = await restoreSnapshot(data);
                        const pending = backendOnline && !synced;
                        showToast(pending ? "已在浏览器导入进度，服务端同步未完成" : "进度文件导入成功！",
                            pending ? "warning" : "success");
                    }
                } catch (err) {
                    showToast(`导入失败：${err.message}`, "error");
                }
                e.target.value = "";
            };
            reader.readAsText(file);
        });

        // 服务端快照按钮
        createBackupBtn?.addEventListener("click", async () => {
            if (!backendOnline || !backend) {
                showToast("请先启动本地服务（server.py / start_server.ps1）", "warning");
                return;
            }
            const res = await backend.createBackup(buildFullSnapshot());
            if (res.ok) {
                showToast(`已创建服务端快照：${res.name}`, "success");
                refreshBackupList();
            } else {
                showToast("创建快照失败", "error");
            }
        });
        refreshBackupsBtn?.addEventListener("click", refreshBackupList);

        window.addEventListener("resize", resizeMachine);

        // 主按钮
        actionBtn?.addEventListener("click", () => {
            if (actionBtn.dataset.mode === "import-guide") {
                openSidebar("data");
                return;
            }
            if (actionBtn.dataset.mode === "next-prize") {
                switchToPrizeIndex(Number(actionBtn.dataset.nextPrizeIndex));
                return;
            }
            if (state.isSpinning) return;
            if (state.isContinuousSpinning) {
                stopContinuousAndDraw();
                return;
            }
            startContinuousSpin();
        });
    }

    // ====== 三屏视差滚动控制器 ======
    function togglePhotoWallAnimations(shouldPlay) {
        ["left", "right"].forEach((key) => {
            const wall = state.photoWalls[key];
            if (wall && wall.anim) {
                if (shouldPlay && wall.anim.playState !== "running") wall.anim.play();
                else if (!shouldPlay && wall.anim.playState !== "paused") wall.anim.pause();
            }
        });
    }

    function setupScrollController() {
        if (!scrollContainer) return;
        let currentPage = 0;
        let lastTime = 0;
        const scrollDelay = 600;
        const TRANS_DEFAULT_MS = 300;
        const TRANS_PHOTO_MS = 900;
        let lastScrollTransitionMs = TRANS_DEFAULT_MS;

        const drawEl = document.querySelector("#page-draw .container");
        const winnersEl = document.querySelector("#page-winners .container");
        const historyEl = document.querySelector("#page-history .container");
        const pageNav = document.getElementById("page-nav");
        const backToDraw = document.getElementById("back-to-draw");
        const pageNavDots = pageNav ? Array.from(pageNav.querySelectorAll(".page-nav-dot")) : [];

        function updateParallax() {
            const leftWall = document.getElementById("photo-wall");
            const rightWall = document.getElementById("photo-wall-right");

            if (currentPage === 0) {
                if (drawEl) drawEl.style.transform = "translateY(0)";
                if (winnersEl) winnersEl.style.transform = "translateY(30vh)";
                if (historyEl) historyEl.style.transform = "translateY(60vh)";
                leftWall?.classList.remove("hidden-left");
                rightWall?.classList.remove("hidden-right");
                setTimeout(() => { if (currentPage === 0) togglePhotoWallAnimations(true); }, Math.max(lastScrollTransitionMs, 600));
            } else if (currentPage === 1) {
                if (drawEl) drawEl.style.transform = "translateY(-30vh)";
                if (winnersEl) winnersEl.style.transform = "translateY(0)";
                if (historyEl) historyEl.style.transform = "translateY(30vh)";
                leftWall?.classList.add("hidden-left");
                rightWall?.classList.add("hidden-right");
                setTimeout(() => { if (currentPage === 1) togglePhotoWallAnimations(false); }, Math.max(lastScrollTransitionMs, 600));
            } else {
                if (drawEl) drawEl.style.transform = "translateY(-60vh)";
                if (winnersEl) winnersEl.style.transform = "translateY(-30vh)";
                if (historyEl) historyEl.style.transform = "translateY(0)";
                leftWall?.classList.add("hidden-left");
                rightWall?.classList.add("hidden-right");
                setTimeout(() => { if (currentPage === 2) togglePhotoWallAnimations(false); }, Math.max(lastScrollTransitionMs, 600));
            }
        }

        function syncPageNavUI() {
            pageNavDots.forEach((dot, idx) => {
                dot.classList.toggle("is-active", idx === currentPage);
                dot.setAttribute("aria-current", idx === currentPage ? "page" : "false");
            });
            if (backToDraw) {
                if (currentPage === 0) backToDraw.setAttribute("hidden", "");
                else backToDraw.removeAttribute("hidden");
            }
        }

        function scrollToPage(index) {
            const target = Math.max(0, Math.min(2, index));
            const prev = currentPage;
            currentPage = target;
            const needLong = target === 0 && prev !== 0 && !!state.photoWallEnabled;
            lastScrollTransitionMs = needLong ? TRANS_PHOTO_MS : TRANS_DEFAULT_MS;
            scrollContainer.style.transition = `transform ${lastScrollTransitionMs}ms ease-in-out`;
            document.documentElement.style.setProperty("--photo-wall-slide-duration", `${Math.max(500, lastScrollTransitionMs)}ms`);
            scrollContainer.style.transform = `translateY(-${target * 100}vh)`;
            updateParallax();
            syncPageNavUI();
        }

        updateParallax();
        syncPageNavUI();

        window.addEventListener("wheel", (e) => {
            if (e.target.closest(".sidebar") || isWinnerPopupOpen()) return;
            const now = Date.now();
            if (now - lastTime < scrollDelay) return;

            if (currentPage === 1) {
                const list = document.getElementById("winners-list");
                if (e.deltaY < 0 && (!list || list.scrollTop <= 0)) {
                    scrollToPage(0);
                    lastTime = now;
                } else if (e.deltaY > 0 && (!list || list.scrollTop + list.clientHeight >= list.scrollHeight - 1)) {
                    scrollToPage(2);
                    lastTime = now;
                }
            } else if (currentPage === 2) {
                const hist = document.getElementById("history-list");
                if (e.deltaY < 0 && (!hist || hist.scrollTop <= 0)) {
                    scrollToPage(1);
                    lastTime = now;
                }
            } else if (e.deltaY > 0) {
                scrollToPage(1);
                lastTime = now;
            }
        }, { passive: false });

        window.addEventListener("keydown", (e) => {
            const target = e.target;
            if (target && (target.closest?.("input, textarea, select") || target.isContentEditable)) return;
            const now = Date.now();
            if (now - lastTime < 200) return;
            if (e.key === "ArrowDown" && currentPage < 2) {
                scrollToPage(currentPage + 1);
                lastTime = now;
            } else if (e.key === "ArrowUp" && currentPage > 0) {
                scrollToPage(currentPage - 1);
                lastTime = now;
            }
        });

        let touchStartY = 0;
        window.addEventListener("touchstart", (e) => {
            touchStartY = e.changedTouches[0].screenY;
        }, { passive: true });
        window.addEventListener("touchend", (e) => {
            const diff = e.changedTouches[0].screenY - touchStartY;
            if (Math.abs(diff) < 50) return;
            if (diff < 0 && currentPage < 2) scrollToPage(currentPage + 1);
            else if (diff > 0 && currentPage > 0) scrollToPage(currentPage - 1);
        }, { passive: true });

        pageNavDots.forEach((dot) => {
            dot.addEventListener("click", () => {
                const idx = Number(dot.getAttribute("data-page"));
                if (Number.isFinite(idx)) scrollToPage(idx);
            });
        });
        backToDraw?.addEventListener("click", () => scrollToPage(0));
    }

    // ====== 启动与后端握手 ======
    async function detectAndHydrateBackend() {
        if (!backend || typeof backend.checkHealth !== "function") return;
        const health = await backend.checkHealth();
        backendOnline = !!health?.online;
        if (syncStatusBadge && syncStatusText) {
            syncStatusBadge.classList.toggle("is-online", backendOnline);
            syncStatusBadge.classList.toggle("is-offline", !backendOnline);
            syncStatusText.textContent = backendOnline ? "本地服务已同步" : "离线模式";
        }
        if (!backendOnline) return;

        const pendingConfig = readStoredPrizes(STORAGE_KEY_PENDING_PRIZE_CONFIG);
        if (pendingConfig) {
            await Promise.all([writePrizeConfig(pendingConfig), backend.syncState(buildFullSnapshot)]);
            return;
        }

        // 若本地浏览器无数据，尝试从服务端 state.json 恢复
        const serverState = await backend.loadServerState();
        if (serverState && typeof serverState === "object") {
            const localHasData = state.participants.length > 0 || state.winners.length > 0 || state.history.length > 0;
            const serverHasData =
                (Array.isArray(serverState.participants) && serverState.participants.length > 0) ||
                (Array.isArray(serverState.winners) && serverState.winners.length > 0);
            if (!localHasData && serverHasData) {
                applyImportedSnapshot(serverState);
                showToast("已从本地服务自动恢复上次抽奖进度", "success", 2800);
            }
        }
    }

    async function init() {
        loadLocalData();
        syncControlsFromState();

        setupConfirmModal();
        setupSidebar();
        setupFullscreen();
        setupEvents();
        setupScrollController();
        setupAbout();

        initPrizeSelector();
        renderMachines(state.machineCount);
        renderWinnersUI();
        renderHistoryUI();
        updateStatus();

        await loadPrizeConfig();
        initPrizeSelector();
        applyPrizeDrawCount(getCurrentPrize());
        updateStatus();

        await detectAndHydrateBackend();
        setupOnboarding();
        setupPhotoWalls().catch(console.error);
    }

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("./sw.js").catch((err) => {
                console.warn("Service Worker 注册失败", err);
            });
        });
    }

    window.addEventListener("error", (event) => {
        console.error("Global Error:", event.error);
    });

    init();
})();
