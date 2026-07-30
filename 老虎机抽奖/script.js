(function () {
    const REEL_COUNT = 8;// 列数
    const MAIN_REPEAT = 36;// 主循环次数
    const MAIN_ITEM_HEIGHT = 156;// 主循环项高度
    const CHAR_SET = "2749135680";

    const ANIM_CONFIG = {
        // 每列之间的启停延迟（控制波浪式停靠节奏）
        REEL_DELAY_MS: 600,
        // 不同机器之间的额外缓冲，形成跨机器连续揭示
        MACHINE_DELAY_BUFFER_MS: 1000,
        // 从移除待机到开始 JS 动画的最小启动延迟
        DOM_START_DELAY_MS: 50,
        // 主滚动长度与时长的比例因子（越大越长）
        SPEED_FACTOR: 15,
        // 第一次回弹的越终点基础比例（单位：itemHeight）
        OVERSHOOT_MIN: 1.05,
        // 第一次回弹的越终点随机范围
        OVERSHOOT_RANGE: 0.25,
        // 第一次回弹最小时长
        REBOUND_MIN_MS: 200,
        // 第一次回弹随机时长范围
        REBOUND_RANGE_MS: 180,
        // 倒数第二位回弹时长放大倍数
        REBOUND_END_MULT_2: 1.25,
        // 最后一位回弹时长放大倍数
        REBOUND_END_MULT_1: 1.4,
        // 停滞基础时长（从过冲到回弹的停顿）
        HOLD_BASE: 200,
        // 不同列之间的停滞递减步长
        HOLD_STEP: 12,
        // 停滞时间的随机抖动范围
        HOLD_JITTER: 80,
        // 末两位停滞的额外缩减
        HOLD_END_REDUCTION: 40,
        // 停滞时间最小值
        HOLD_MIN: 20,
        // 全局停滞时间缩放（0.5 即减半）
        HOLD_SCALE: 0.5,
        // 第二段（最终定格）最小时长
        SETTLE_MIN_MS: 70,
        // 第二段（最终定格）随机范围
        SETTLE_RANGE_MS: 70,
        // 末两位第二段时长放大倍数
        SETTLE_END_MULT: 1.1,
        // 第二段速度放大（0.5 即时长减半，速度翻倍）
        FINAL_SETTLE_SPEED_MULT: 0.5,
        // 末三位主滚动额外延时（逐步加长以增强悬念）
        REEL_EXTRA_END_3: 120,
        REEL_EXTRA_END_2: 220,
        REEL_EXTRA_END_1: 320,
        // 最后一列的额外时长
        LAST_REEL_EXTRA_MS: 120,
        // 回弹统一开始的最长等待上限（避免长时间停住）
        MAX_WAIT_MS: 280
    };
    const FAST_STOP_SPEED_MULT = 6;
    const ALL_REEL_INDEXES = Array.from({ length: REEL_COUNT }, (_, i) => i);
    
    // 状态持久化 Key
    const STORAGE_KEY_PRIZES = "lottery_prizes_v1";
    const STORAGE_KEY_WINNERS = "lottery_winners_v1";
    const STORAGE_KEY_SETTINGS = "lottery_settings_v1";
    const STORAGE_KEY_HISTORY = "lottery_history_v1";
    // const STORAGE_KEY_PARTICIPANTS = "lottery_participants_v1"; // 可选：如果需要持久化名单

    let prizes = []; // 替代原 data.js 中的全局变量

    // 音效控制器
    const audioController = {
        spin: new Audio('wav/抽奖转盘声.mp3'),
        win: new Audio('wav/中奖音效.mp3'),
        lever: new Audio('wav/拉杆声.mp3'),
        rebound: new Audio('wav/回弹声.mp3'),
        init() {
            this.spin.loop = true;
            this.spin.volume = 0.6;
            this.win.volume = 1.0;
            this.lever.volume = 1.0;
            this.rebound.volume = 0.8;
        },
        playSpin() {
            if (typeof state !== 'undefined' && !state.soundEnabled.spin) return;
            this.spin.currentTime = 0;
            this.spin.volume = state?.soundVolume?.spin ?? 0.6;
            this.spin.play().catch(e => console.warn('Audio play failed', e));
        },
        stopSpin() {
            if (typeof state !== 'undefined' && !state.soundEnabled.spin) {
                this.spin.pause();
                this.spin.currentTime = 0;
                return;
            }
            // 简单的淡出效果
            const fade = setInterval(() => {
                if (this.spin.volume > 0.05) {
                    this.spin.volume = Math.max(0, this.spin.volume - 0.1);
                } else {
                    clearInterval(fade);
                    this.spin.pause();
                    this.spin.currentTime = 0;
                    this.spin.volume = state?.soundVolume?.spin ?? 0.6;
                }
            }, 50);
        },
        playWin() {
            if (typeof state !== 'undefined' && !state.soundEnabled.win) return;
            this.win.currentTime = 0;
            this.win.play().catch(e => console.warn('Audio play failed', e));
        },
        playLever() {
            if (typeof state !== 'undefined' && !state.soundEnabled.lever) return;
            this.lever.currentTime = 0;
            this.lever.play().catch(e => console.warn('Audio play failed', e));
        },
        playRebound() {
            if (typeof state !== 'undefined' && !state.soundEnabled.rebound) return;
            const reboundInstance = this.rebound.cloneNode(true);
            reboundInstance.volume = state?.soundVolume?.rebound ?? 0.8;
            setTimeout(() => {
                reboundInstance.play().catch(e => console.warn('Audio play failed', e));
            }, -500);// 回弹音效补充
        }
    };
    audioController.init();

    const sidebarToggle = document.getElementById("sidebar-toggle");
    const sidebar = document.getElementById("sidebar");
    const sidebarClose = document.getElementById("sidebar-close");

    const excelInput = document.getElementById("excel-upload");
    const fileNameDisplay = document.getElementById("file-name");
    const prizeSelector = document.getElementById("prize-selector");
    const addPrizeNameInput = document.getElementById("add-prize-name");
    const addPrizeCountInput = document.getElementById("add-prize-count");
    const addPrizeDrawCountInput = document.getElementById("add-prize-draw-count");
    const addPrizeBtn = document.getElementById("add-prize-btn");
    const machineCountInput = document.getElementById("machine-count");
    const spinDurationInput = document.getElementById("spin-duration");
    const photoWallToggle = document.getElementById("photo-wall-toggle");
    const soundLeverToggle = document.getElementById("sound-lever-toggle");
    const soundSpinToggle = document.getElementById("sound-spin-toggle");
    const soundWinToggle = document.getElementById("sound-win-toggle");
    const soundLeverVolumeInput = document.getElementById("sound-lever-volume");
    const soundSpinVolumeInput = document.getElementById("sound-spin-volume");
    const soundWinVolumeInput = document.getElementById("sound-win-volume");
    const soundReboundToggle = document.getElementById("sound-rebound-toggle");
    const soundReboundVolumeInput = document.getElementById("sound-rebound-volume");
    const drawModeSelect = document.getElementById("draw-mode");
    const allowRepeatWinnerToggle = document.getElementById("allow-repeat-winner");
    const sidebarPrizeLeft = document.getElementById("sidebar-prize-left");
    const validParticipantsCountEl = document.getElementById("valid-participants-count");
    const hotkeyInput = document.getElementById("hotkey-input");
    const hotkeyEnabledToggle = document.getElementById("hotkey-enabled");
    const continuousPressToggle = document.getElementById("continuous-press");
    const exportBtn = document.getElementById("export-btn");
    const exportCsvBtn = document.getElementById("export-csv-btn");
    const importInput = document.getElementById("import-json");
    const clearWinnersBtn = document.getElementById("clear-winners-btn");
    const scrollContainer = document.getElementById("scroll-container");

    // const currentPrizeName = document.getElementById("current-prize-name"); // 已移除
    const prizeCountInfo = document.getElementById("prize-count-info");
    const poolCountInfo = document.getElementById("pool-count-info");

    const machinesContainer = document.getElementById("machines-container");
    const actionBtn = document.getElementById("action-btn");
    const winnersList = document.getElementById("winners-list");
    const historyList = document.getElementById("history-list");

    const modal = document.getElementById("modal");
    const closeModalBtn = document.querySelector(".close-btn");
    const modalWinner = document.getElementById("modal-winner");
    const modalPrize = document.getElementById("modal-prize");

    const photoWallColsInput = document.getElementById("photo-wall-cols");
    const photoWallWidthInput = document.getElementById("photo-wall-width");
    
    const totalParticipantsCount = document.getElementById("total-participants-count");
    const totalWinnersCount = document.getElementById("total-winners-count");

    // ...existing code...
    
    const state = {
        currentPrizeIndex: 0,
        participants: [],
        winners: [],
        history: [],
        isSpinning: false,
        machineCount: 3,
        spinDuration: 5,
        drawMode: "row-sequence",
        soundEnabled: {
            spin: false,
            win: false,
            lever: false,
            rebound: false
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
            right: { anim: null, trackEl: null, gridEl: null },
        },
        photoWallResizeBound: false,
        isContinuousSpinning: false,
        hotkeyKey: "",
        hotkeyEnabled: false,
        hotkeyContinuousPress: false,
    };
    let stepDrawState = null;
    let stepDrawBusy = false;

    function normalizeHotkeyKey(key) {
        if (!key) return "";
        if (key === " ") return "Space";
        if (key.length === 1) return key.toUpperCase();
        return key;
    }

    function saveSettings() {
        try {
            localStorage.setItem(
                STORAGE_KEY_SETTINGS,
                JSON.stringify({
                    photoWallEnabled: !!state.photoWallEnabled,
                    photoWallCols: state.photoWallCols,
                    photoWallWidth: state.photoWallWidth,
                    allowRepeatWinner: !!state.allowRepeatWinner,
                    drawMode: state.drawMode,
                    soundEnabled: state.soundEnabled,
                    soundVolume: state.soundVolume,
                    hotkeyKey: state.hotkeyKey,
                    hotkeyEnabled: !!state.hotkeyEnabled,
                    hotkeyContinuousPress: !!state.hotkeyContinuousPress
                })
            );
            showSaveToast();
        } catch {}
    }

    // 设置保存提示 toast
    let saveToastTimer = null;
    function showSaveToast() {
        const toast = document.getElementById('save-toast');
        if (!toast) return;
        toast.classList.add('is-visible');
        if (saveToastTimer) clearTimeout(saveToastTimer);
        saveToastTimer = setTimeout(() => {
            toast.classList.remove('is-visible');
        }, 1400);
    }

    // 顶部信息条更新
    function updateDrawStats() {
        const prize = getCurrentPrize();
        const cur = document.getElementById('stat-current-prize');
        const left = document.getElementById('stat-prize-left');
        const pool = document.getElementById('stat-pool-count');
        const total = document.getElementById('stat-total-count');
        if (cur) cur.textContent = prize?.name || '—';
        if (left) left.textContent = String(prize?.count ?? 0);
        if (pool) pool.textContent = String(state.participants.length);
        if (total) {
            let t = state.participants.length;
            if (!state.allowRepeatWinner) {
                const uniqueIds = new Set([
                    ...state.participants.map(p => p.id),
                    ...state.winners.map(w => w.winner.id)
                ]);
                t = uniqueIds.size;
            }
            total.textContent = String(t);
        }
    }

    // 首次使用引导
    const ONBOARDING_KEY = 'lottery_onboarding_dismissed';
    function setupOnboarding() {
        const overlay = document.getElementById('onboarding-overlay');
        const startBtn = document.getElementById('onboarding-start');
        const dismissCb = document.getElementById('onboarding-dismiss');
        if (!overlay) return;

        const dismissed = localStorage.getItem(ONBOARDING_KEY) === '1';
        const showOverlay = !dismissed && state.participants.length === 0;
        if (showOverlay) {
            overlay.removeAttribute('hidden');
        }

        function close(dismissChecked) {
            overlay.setAttribute('hidden', '');
            if (dismissChecked) {
                localStorage.setItem(ONBOARDING_KEY, '1');
            }
        }

        if (startBtn) {
            startBtn.addEventListener('click', () => close(dismissCb?.checked));
        }
        // 点击遮罩关闭
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close(dismissCb?.checked);
        });
        // Esc 关闭
        document.addEventListener('keydown', function escHandler(e) {
            if (!overlay.hasAttribute('hidden') && e.key === 'Escape') {
                close(dismissCb?.checked);
                document.removeEventListener('keydown', escHandler);
            }
        });
    }

    // 关于弹窗
    function setupAbout() {
        const aboutBtn = document.getElementById('about-btn');
        const modal = document.getElementById('about-modal');
        const closeBtn = modal?.querySelector('.about-close');
        if (!aboutBtn || !modal) return;

        function open() {
            modal.removeAttribute('hidden');
        }
        function close() {
            modal.setAttribute('hidden', '');
        }

        aboutBtn.addEventListener('click', open);
        closeBtn?.addEventListener('click', close);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });
        document.addEventListener('keydown', (e) => {
            if (!modal.hasAttribute('hidden') && e.key === 'Escape') close();
        });
    }

    function loadSettings() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY_SETTINGS);
            if (!saved) return;
            const parsed = JSON.parse(saved);
            if (typeof parsed?.photoWallEnabled === "boolean") state.photoWallEnabled = parsed.photoWallEnabled;
            if (Number.isFinite(parsed?.photoWallCols)) state.photoWallCols = clampInt(parsed.photoWallCols, 1, 9, 3);
            if (Number.isFinite(parsed?.photoWallWidth)) state.photoWallWidth = clampInt(parsed.photoWallWidth, 10, 50, 23);
            if (typeof parsed?.allowRepeatWinner === "boolean") state.allowRepeatWinner = parsed.allowRepeatWinner;
            if (typeof parsed?.drawMode === "string" && ["row-sequence", "multi-stagger", "all-sync"].includes(parsed.drawMode)) {
                state.drawMode = parsed.drawMode;
            }
            if (typeof parsed?.hotkeyKey === "string") state.hotkeyKey = parsed.hotkeyKey;
            if (typeof parsed?.hotkeyEnabled === "boolean") state.hotkeyEnabled = parsed.hotkeyEnabled;
            if (typeof parsed?.hotkeyContinuousPress === "boolean") state.hotkeyContinuousPress = parsed.hotkeyContinuousPress;
            
            if (parsed?.soundEnabled) {
                if (typeof parsed.soundEnabled.spin === "boolean") state.soundEnabled.spin = parsed.soundEnabled.spin;
                if (typeof parsed.soundEnabled.win === "boolean") state.soundEnabled.win = parsed.soundEnabled.win;
                if (typeof parsed.soundEnabled.lever === "boolean") state.soundEnabled.lever = parsed.soundEnabled.lever;
                if (typeof parsed.soundEnabled.rebound === "boolean") state.soundEnabled.rebound = parsed.soundEnabled.rebound;
            }
            if (parsed?.soundVolume) {
                state.soundVolume.spin = normalizeVolume(parsed.soundVolume.spin, state.soundVolume.spin);
                state.soundVolume.win = normalizeVolume(parsed.soundVolume.win, state.soundVolume.win);
                state.soundVolume.lever = normalizeVolume(parsed.soundVolume.lever, state.soundVolume.lever);
                state.soundVolume.rebound = normalizeVolume(parsed.soundVolume.rebound, state.soundVolume.rebound);
            }
        } catch {}
    }

    function applySoundVolumes() {
        audioController.spin.volume = state.soundVolume.spin;
        audioController.win.volume = state.soundVolume.win;
        audioController.lever.volume = state.soundVolume.lever;
        audioController.rebound.volume = state.soundVolume.rebound;
    }

    function saveWinners() {
        try {
            localStorage.setItem(STORAGE_KEY_WINNERS, JSON.stringify(state.winners));
        } catch (e) {
            console.error("保存中奖名单失败", e);
        }
    }

    function loadWinners() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY_WINNERS);
            if (saved) {
                state.winners = JSON.parse(saved);
                // 恢复 UI
                // 注意：这里需要按时间倒序或者保持原序，原 UI 是 prepend，所以如果要保持顺序，应该倒序遍历或者清空重绘
                // 简单起见，我们假设 winners 存的是追加顺序，恢复时也按这个顺序 addWinnerToUI (会变成倒序显示)
                // 或者直接重绘
                renderWinnersUI();
            }
        } catch (e) {
            console.error("读取中奖名单失败", e);
        }
    }

    function saveHistory() {
        try {
            localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(state.history));
        } catch (e) {
            console.error("保存历史记录失败", e);
        }
    }

    function loadHistory() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY_HISTORY);
            if (saved) {
                state.history = JSON.parse(saved);
            }
        } catch (e) {
            console.error("读取历史记录失败", e);
        }
        renderHistoryUI();
    }

    function formatHistoryTime(timestamp) {
        const date = new Date(timestamp);
        if (!Number.isFinite(date.getTime())) return "-";
        return date.toLocaleString("zh-CN", { hour12: false });
    }

    function formatHistoryWinners(winners) {
        if (!Array.isArray(winners) || winners.length === 0) return "无中奖信息";
        return winners.map((w) => `${w.name}（${w.id}）`).join("，");
    }

    function renderHistoryUI() {
        if (!historyList) return;
        historyList.innerHTML = "";
        const entries = Array.isArray(state.history) ? [...state.history] : [];
        if (entries.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.innerHTML = `
                <div class="empty-state-icon">📋</div>
                <div class="empty-state-title">还没有抽奖记录</div>
                <div class="empty-state-desc">完成第一次抽奖后，记录会显示在这里</div>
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
            const actionLabel = entry?.type === "undo" ? "撤销" : "抽奖";
            const prizeLabel = entry?.prizeName || "未知奖项";
            titleEl.textContent = `${actionLabel} · ${prizeLabel} · ${count}人`;

            meta.appendChild(timeEl);
            meta.appendChild(titleEl);

            const actions = document.createElement("div");
            actions.className = "history-actions";
            if (entry?.type === "draw") {
                const btn = document.createElement("button");
                btn.className = "history-undo-btn";
                btn.textContent = "撤销中奖";
                btn.dataset.id = entry.id;
                btn.disabled = !!entry.undone;
                actions.appendChild(btn);
                if (entry.undone) {
                    const status = document.createElement("div");
                    status.className = "history-status";
                    status.textContent = "已撤销";
                    actions.appendChild(status);
                }
            } else {
                const status = document.createElement("div");
                status.className = "history-status";
                status.textContent = "撤销完成";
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

    function makeHistoryId(prefix) {
        return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }

    function undoDraw(entryId) {
        if (state.isSpinning) return;
        const entry = (state.history || []).find((h) => h?.id === entryId);
        if (!entry || entry.type !== "draw" || entry.undone) return;

        const removedRecords = state.winners.filter((w) => w.drawId === entryId);
        const removedWinners = removedRecords.map((r) => r.winner);
        state.winners = state.winners.filter((w) => w.drawId !== entryId);
        entry.undone = true;

        let prize = null;
        if (entry.prizeId !== undefined && entry.prizeId !== null) {
            prize = prizes.find((p) => String(p.id) === String(entry.prizeId));
        }
        if (!prize && entry.prizeName) {
            prize = prizes.find((p) => p.name === entry.prizeName);
        }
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
                state.participants.push({ id, name });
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
        saveWinners();
        saveHistory();
        renderWinnersUI();
        renderHistoryUI();
        updateStatus();
    }
    
    function renderWinnersUI() {
        winnersList.innerHTML = "";
        if (!Array.isArray(state.winners) || state.winners.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-state";
            empty.innerHTML = `
                <div class="empty-state-icon">🎯</div>
                <div class="empty-state-title">还没有中奖名单</div>
                <div class="empty-state-desc">导入名单后，按下空格开始第一次抽奖</div>
            `;
            winnersList.appendChild(empty);
            return;
        }
        state.winners.forEach(w => {
            // 注意 w 结构可能是 {winner: {...}, prizeName: "..."}
            // 我们需要确保存的时候存对了结构
            addWinnerToUI(w.winner, w.prizeName, false);
        });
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

    function normalizePrizeItem(p, idx) {
        const id = Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1;
        const name = String(p?.name ?? "").trim();
        const count = Number.isFinite(Number(p?.count)) ? Number(p.count) : 0;
        const rawDrawCount = Number(p?.drawCount);
        const drawCount = Number.isFinite(rawDrawCount)
            ? Math.max(0, Math.min(5, Math.trunc(rawDrawCount)))
            : 3;
        const blacklist = Array.isArray(p?.blacklist) ? p.blacklist : [];
        return { id, name, count, drawCount, blacklist };
    }

    function getNextPrizeId() {
        const maxId = prizes.reduce((max, p) => {
            const num = Number(p?.id);
            if (Number.isFinite(num) && num > max) return num;
            return max;
        }, 0);
        return maxId + 1;
    }

    function randomChar() {
        return CHAR_SET.charAt(Math.floor(Math.random() * CHAR_SET.length));
    }

    function shuffleInPlace(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
    }

    function waitImagesLoaded(imgEls) {
        const list = Array.from(imgEls || []);
        const TIMEOUT_MS = 2500; // 单批次图片加载最长等待 2.5 秒
        
        return Promise.all(
            list.map((img) => {
                if (img.complete) return Promise.resolve();
                return new Promise((resolve) => {
                    const timer = setTimeout(() => {
                         resolve(); // 超时强制放行
                    }, TIMEOUT_MS);
                    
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
        if (r < 0.10) return "tile-big";
        if (r < 0.28) return "tile-wide";
        if (r < 0.46) return "tile-tall";
        return "";
    }

    function buildPhotoWallGrid(urls, tileCount) {
        const grid = document.createElement("div");
        grid.className = "photo-wall-grid";

        const shuffled = shuffleInPlace([...urls]);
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
                const nextUrl = shuffled[(i + retry) % shuffled.length];
                img.dataset.retry = String(retry);
                img.src = nextUrl;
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

        const fromY = -normalizedOffset;
        const toY = -(distance + normalizedOffset);

        const anim = trackEl.animate(
            [
                { transform: `translate3d(0, ${fromY}px, 0)` },
                { transform: `translate3d(0, ${toY}px, 0)` },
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
        try {
            const res = await fetch(`./api/photowall?v=${Date.now()}`, { cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) urls = data.map((u) => String(u || "").trim()).filter(Boolean);
            }
        } catch {}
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
        
        // 应用列数
        const cols = state.photoWallCols || 3;
        leftEl.style.setProperty("--photo-wall-cols", cols);
        rightEl.style.setProperty("--photo-wall-cols", cols);

        const widthVal = state.photoWallWidth || 23;
        leftEl.style.setProperty("--photo-wall-width", widthVal + "vw");
        rightEl.style.setProperty("--photo-wall-width", widthVal + "vw");

        const leftViewport = leftEl.querySelector(".photo-wall-viewport");
        const viewportHeight = leftViewport ? leftViewport.clientHeight : window.innerHeight;
        const rowPitch = 100;
        const approxRows = Math.ceil(viewportHeight / rowPitch) + 14;
        const baseCells = approxRows * 3;
        const tileCount = Math.max(60, Math.min(120, Math.max(baseCells * 2, urls.length * 4)));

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

    function normalizeIdTo8(id) {
        const upper = String(id ?? "").trim().toUpperCase();
        if (upper.length >= 8) return upper.slice(0, 8);
        return upper.padStart(8, "0");
    }

    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY_PRIZES, JSON.stringify(prizes));
        } catch (e) {
            console.error("保存状态失败", e);
        }
    }

    function loadState() {
        try {
            const savedPrizes = localStorage.getItem(STORAGE_KEY_PRIZES);
            if (savedPrizes) {
                return JSON.parse(savedPrizes);
            }
        } catch (e) {
            console.error("读取状态失败", e);
        }
        return null;
    }

    async function savePrizeConfigFile(nextPrizes) {
        const sanitized = (nextPrizes || []).map((p, idx) => ({
            id: Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1,
            name: String(p?.name ?? "").trim(),
            count: Number.isFinite(Number(p?.count)) ? Number(p.count) : 0,
            drawCount: normalizePrizeItem(p, idx).drawCount
        })).filter((p) => p.name);
        const data = JSON.stringify(sanitized, null, 2);
        try {
            const res = await fetch("./api/prizes", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: data
            });
            if (res.ok) return;
        } catch {}
        if (window.showSaveFilePicker) {
            const handle = await window.showSaveFilePicker({
                suggestedName: "prizes.json",
                types: [
                    { description: "JSON", accept: { "application/json": [".json"] } }
                ]
            });
            const writable = await handle.createWritable();
            await writable.write(data);
            await writable.close();
            return;
        }
        const blob = new Blob([data], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "prizes.json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    async function loadPrizeConfig() {
        let loadedPrizes = [];
        let isFromJSON = false;

        // 1. 尝试 Fetch JSON (作为主要数据源)
        try {
            const res = await fetch(`./prizes.json?v=${Date.now()}`, { cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) {
                    loadedPrizes = data.map(normalizePrizeItem).filter((p) => p.name);
                    isFromJSON = true;
                }
            }
        } catch (e) {
            console.warn("prizes.json 加载失败，尝试使用本地存储", e);
            if (window.location.protocol === 'file:') {
                console.warn("提示：直接双击 index.html 可能会导致无法读取配置文件，建议使用 start_server.ps1 启动");
            }
        }

        // 2. 如果 Fetch 失败，尝试 LocalStorage (离线 Fallback)
        if (loadedPrizes.length === 0) {
            const localPrizes = loadState();
            if (localPrizes && Array.isArray(localPrizes)) {
                loadedPrizes = localPrizes.map(normalizePrizeItem).filter((p) => p.name);
                console.log("使用本地缓存的奖项配置");
            }
        }

        if (loadedPrizes.length === 0) {
            let msg = "未找到任何奖项配置";
            if (window.location.protocol === 'file:') {
                msg += "\n\n提示：直接双击打开可能导致读取失败。\n请尝试运行 start_server.ps1 启动服务，\n或者先在设置中导入之前的进度文件。";
            }
            throw new Error(msg);
        }

        // 3. 根据 state.winners 计算剩余名额 (仅当数据来自 JSON 时)
        if (isFromJSON) {
            // 统计已中奖情况 (优先匹配 ID，降级匹配 Name)
            const wonCountsById = {};
            const wonCountsByName = {};
            
            state.winners.forEach(w => {
                if (w.prizeId) {
                    wonCountsById[w.prizeId] = (wonCountsById[w.prizeId] || 0) + 1;
                }
                if (w.prizeName) {
                    wonCountsByName[w.prizeName] = (wonCountsByName[w.prizeName] || 0) + 1;
                }
            });
    
            prizes = loadedPrizes.map(p => {
                let won = 0;
                // 尝试通过 ID 匹配
                if (wonCountsById[p.id] !== undefined) {
                    won = wonCountsById[p.id];
                } 
                // 如果没 ID 记录（旧数据），尝试通过 Name 匹配
                else if (wonCountsByName[p.name] !== undefined) {
                    won = wonCountsByName[p.name];
                }
                
                return {
                    ...p,
                    count: Math.max(0, p.count - won),
                    _originalCount: p.count // 仅供调试
                };
            });
            saveState(); // 保存计算后的结果作为离线副本
        } else {
            // 如果来自 LocalStorage，直接使用
            prizes = loadedPrizes;
        }
    }

    function initPrizeSelector() {
        prizeSelector.innerHTML = "";
        prizes.forEach((prize, index) => {
            const option = document.createElement("option");
            option.value = String(index);
            option.textContent = prize.name;
            prizeSelector.appendChild(option);
        });
        prizeSelector.value = String(state.currentPrizeIndex);
        renderPrizeList();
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
            empty.style.color = "rgba(255,255,255,0.4)";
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
                state.currentPrizeIndex = index;
                prizeSelector.value = String(index);
                applyPrizeDrawCount(prize);
                updateStatus();
                renderPrizeList();
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "prize-list-item-btn danger";
            delBtn.title = "删除此奖项";
            delBtn.textContent = "×";
            delBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (confirm(`确定删除「${prize.name}」？`)) {
                    prizes.splice(index, 1);
                    if (state.currentPrizeIndex >= prizes.length) {
                        state.currentPrizeIndex = Math.max(0, prizes.length - 1);
                    }
                    initPrizeSelector();
                    applyPrizeDrawCount(getCurrentPrize());
                    updateStatus();
                }
            });

            actions.appendChild(useBtn);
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
        if (!prize) return;
        if (prize.drawCount === 0) return;
        const next = clampInt(prize.drawCount, 1, 5, state.machineCount);
        if (next === state.machineCount) return;
        state.machineCount = next;
        if (machineCountInput) machineCountInput.value = String(next);
        if (!state.isSpinning) renderMachines(next, true);
    }

    function findNextAvailablePrizeIndex(fromIndex) {
        for (let i = fromIndex + 1; i < prizes.length; i++) {
            const p = prizes[i];
            if (p && p.count > 0) return i;
        }
        return -1;
    }

    function switchToPrizeIndex(index) {
        if (!Number.isFinite(index)) return;
        if (index < 0 || index >= prizes.length) return;
        state.currentPrizeIndex = index;
        if (prizeSelector) prizeSelector.value = String(index);
        applyPrizeDrawCount(prizes[index]);
        updateStatus();
        renderPrizeList();
    }

    function updateStatus() {
        const prize = getCurrentPrize();
        // currentPrizeName.textContent = prize?.name ?? "-"; // 已移除
        if (prizeCountInfo) prizeCountInfo.textContent = String(prize?.count ?? 0);
        sidebarPrizeLeft.textContent = String(prize?.count ?? 0);

        // 显示当前奖项有效参与人数
        if (validParticipantsCountEl) {
             const validCount = getValidParticipants(prize).length;
             validParticipantsCountEl.textContent = String(validCount);
        }

        if (poolCountInfo) poolCountInfo.textContent = String(state.participants.length);

        // 同步顶部抽奖信息条
        updateDrawStats();
        
        // 更新总人数和中奖人数显示
        if (totalParticipantsCount) {
             // 总人数 = 当前奖池人数 + 已中奖人数（如果不允许重复，state.participants 会减少）
             // 如果允许重复，state.participants 保持不变
             // 这里逻辑稍微有点绕，取决于我们定义的“总人数”是最初导入的人数，还是当前池子里的
             // 按照常规理解，“总人数”应该是参与抽奖的总基数。
             // 
             // 在不允许重复模式下：state.participants 会被 filter 掉中奖者。
             // 所以总人数 = state.participants.length + state.winners.length
             // 
             // 在允许重复模式下：state.participants 包含所有人。
             // 所以总人数 = state.participants.length
             
             let total = state.participants.length;
             if (!state.allowRepeatWinner) {
                 // 简单相加可能不准确，如果有人还没中奖就被移除了（虽然目前逻辑不会）
                 // 或者为了准确，我们可以在导入时记录一个 initialCount
                 // 或者取并集
                 // 最简单的方式：
                 const uniqueIds = new Set([
                    ...state.participants.map(p => p.id),
                    ...state.winners.map(w => w.winner.id)
                 ]);
                 total = uniqueIds.size;
             }
             totalParticipantsCount.textContent = String(total);
        }
        if (totalWinnersCount) {
            totalWinnersCount.textContent = String(state.winners.length);
        }

        updateButtonStatus();
    }

    function updateButtonStatus() {
        const prize = getCurrentPrize();
        if (state.isSpinning) {
            actionBtn.disabled = true;
            actionBtn.textContent = "抽奖中...";
            delete actionBtn.dataset.mode;
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (state.isContinuousSpinning) {
            actionBtn.disabled = false;
            actionBtn.textContent = "停止";
            delete actionBtn.dataset.mode;
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (state.participants.length === 0) {
            actionBtn.disabled = true;
            actionBtn.textContent = "请先导入名单";
            delete actionBtn.dataset.mode;
            delete actionBtn.dataset.nextPrizeIndex;
            return;
        }
        if (!prize || prize.count <= 0) {
            const nextIndex = findNextAvailablePrizeIndex(state.currentPrizeIndex);
            if (nextIndex >= 0) {
                actionBtn.disabled = false;
                actionBtn.textContent = "切换下一个奖项";
                actionBtn.dataset.mode = "next-prize";
                actionBtn.dataset.nextPrizeIndex = String(nextIndex);
            } else {
                actionBtn.disabled = true;
                actionBtn.textContent = "本轮结束";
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

    function buildRowsHtml(rowCount) {
        const windows = (reelClass) =>
            Array.from({ length: REEL_COUNT }, (_, i) => {
                return `<div class="reel-window"><div class="reel ${reelClass}"><div class="reel-container"></div></div></div>`;
            }).join("");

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

        return `
            <div class="big-slot-machine">
                <div class="slot-rows-container">
                    ${rowsHtml}
                </div>
            </div>
        `.trim();
    }

    function fillReelStrip(reelEl, repeatCount, firstChar) {
        const container = reelEl.querySelector(".reel-container");
        container.innerHTML = "";
        const baseChars = [];
        for (let i = 0; i < repeatCount; i++) {
            baseChars.push(randomChar());
        }
        if (firstChar != null && baseChars.length > 0) {
            baseChars[0] = firstChar;
        }
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < baseChars.length; i++) {
                const div = document.createElement("div");
                div.className = "reel-item";
                div.textContent = baseChars[i];
                container.appendChild(div);
            }
        }
        reelEl.style.transition = "none";
        reelEl.style.transform = "translateY(0)";
    }

    function initRow(rowEl) {
        const mainReels = Array.from(rowEl.querySelectorAll(".main-reel"));
        mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, randomChar()));
        return {
            root: rowEl,
            mainReels,
        };
    }

    function resizeMachine() {
        const container = document.getElementById('machines-container');
        if (!container) return;
        const machine = container.querySelector('.big-slot-machine');
        if (!machine) return;
        const header = document.querySelector('#page-draw header');

        // 1. 先尝试显示 Header，以获取标准布局下的尺寸
        if (header) header.style.display = '';

        const prevTransform = machine.style.transform;
        machine.style.transform = 'none';

        const mw = machine.offsetWidth;
        const mh = machine.offsetHeight;
        
        // 第一次测量容器尺寸
        let cw = container.clientWidth;
        let ch = container.clientHeight;
        
        if (mw === 0 || mh === 0) return;

        let scaleX = cw / mw;
        let scaleY = ch / mh;

        // 2. 智能空间检测
        // 如果垂直缩放比例过小 (<0.6)，说明纵向空间严重不足
        // 此时隐藏标题，以腾出更多空间给老虎机
        if (header && scaleY < 0.6) {
            header.style.display = 'none';
            // 隐藏后，容器高度会增加（因为 flex: 1 1 auto），需重新测量
            ch = container.clientHeight;
            // 宽度通常不变，但为了保险也重新获取
            cw = container.clientWidth;
            
            // 重新计算比例
            scaleX = cw / mw;
            scaleY = ch / mh;
        }
        
        // 取较小值以同时适配宽高，并保留 10% 边距 (上下左右各5%)
        // 这样可以确保视觉上不会太满，也给标题留出更多视觉空间
        const scale = Math.min(scaleX, scaleY) * 0.90;
        const buttonScale = Math.max(0.85, Math.min(1.1, scale));
        document.documentElement.style.setProperty("--spin-button-scale", buttonScale.toFixed(3));

        machine.style.transformOrigin = 'center center';
        machine.style.transform = `scale(${scale})`;
        if (!Number.isFinite(scale) || scale <= 0) {
            machine.style.transform = prevTransform || '';
            document.documentElement.style.removeProperty("--spin-button-scale");
        }
    }

    function renderMachines(count, withTransition = false) {
        if (withTransition && machinesContainer) {
            return new Promise((resolve) => {
                machinesContainer.classList.add("machines-transition-out");
                setTimeout(() => {
                    machinesContainer.innerHTML = buildRowsHtml(count);
                    const rowEls = Array.from(machinesContainer.querySelectorAll(".slot-row"));
                    state.machines = rowEls.map((row) => initRow(row));
                    
                    state.machines.forEach(m => {
                        m.mainReels.forEach(reel => {
                            reel.parentElement.classList.add("reel-window");
                            const reelDiv = reel.querySelector(".reel") || reel;
                            reelDiv.classList.add("idle-mode");
                        });
                    });

                    machinesContainer.classList.remove("machines-transition-out");
                    machinesContainer.classList.add("machines-transition-in");
                    setTimeout(() => {
                        machinesContainer.classList.remove("machines-transition-in");
                        resolve();
                    }, 220);

                    setTimeout(resizeMachine, 0);
                }, 160);
            });
        }

        machinesContainer.innerHTML = buildRowsHtml(count);
        const rowEls = Array.from(machinesContainer.querySelectorAll(".slot-row"));
        state.machines = rowEls.map((row) => initRow(row)); 
        
        state.machines.forEach(m => {
            m.mainReels.forEach(reel => {
                reel.parentElement.classList.add("reel-window");
                const reelDiv = reel.querySelector(".reel") || reel;
                reelDiv.classList.add("idle-mode");
            });
        });

        setTimeout(resizeMachine, 0);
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

    function getValidParticipants(prize) {
        if (!prize) return [];
        let pool = [...state.participants];
        
        if (Array.isArray(prize.blacklist) && prize.blacklist.length > 0) {
            const blacklistSet = new Set(prize.blacklist.map(Number));
            pool = pool.filter(p => {
                const g = p.group !== undefined ? p.group : 0;
                const isBlocked = blacklistSet.has(g);
                return !isBlocked;
            });
        }
        return pool;
    }

    function pickWinners(count) {
        // 增加黑名单过滤逻辑
        const currentPrize = getCurrentPrize();
        const pool = getValidParticipants(currentPrize);
        const shuffled = shuffleInPlace(pool);
        return shuffled.slice(0, count);
    }

    function getReelItemHeight(reelEl) {
        const item = reelEl.querySelector(".reel-item");
        if (item) {
            const h = item.offsetHeight;
            if (h && Number.isFinite(h)) return Math.round(h);
        }
        const win = reelEl.closest(".reel-window");
        if (win) {
            const h = win.clientHeight;
            if (h && Number.isFinite(h)) return Math.round(h);
        }
        return MAIN_ITEM_HEIGHT;
    }

    function normalizeReelIndices(indices) {
        if (!Array.isArray(indices)) return [];
        const set = new Set();
        indices.forEach((i) => {
            if (!Number.isFinite(i)) return;
            const idx = Math.trunc(i);
            if (idx < 0 || idx >= REEL_COUNT) return;
            set.add(idx);
        });
        return Array.from(set).sort((a, b) => a - b);
    }

    async function spinReels(machine, targetChars, drawMode, reelIndices, options = {}) {
        if (!machine || !machine.mainReels) return Promise.resolve();
        const indices = normalizeReelIndices(reelIndices);
        if (!indices.length) return Promise.resolve();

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
            await new Promise(resolve => setTimeout(resolve, 0));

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
            if (reelIndex === REEL_COUNT - 1 && !isAllSync) totalDuration += lastReelExtraTime + ANIM_CONFIG.LAST_REEL_EXTRA_MS;
            totalDuration = Math.max(60, Math.floor(totalDuration / speedMult));
            durations[reelIndex] = totalDuration;

            const minSpinLength = Math.max(20, Math.floor(totalDuration / ANIM_CONFIG.SPEED_FACTOR));
            
            const LEN = CHAR_SET.length;
            const delta = (safeTargetIndex - safeStartIndex + LEN) % LEN;
            
            let spinLength = delta;
            while (spinLength < minSpinLength) {
                spinLength += LEN;
            }

            const fragment = document.createDocumentFragment();

            for (let i = 1; i <= spinLength; i++) {
                const div = document.createElement("div");
                div.className = "reel-item";
                if (i === spinLength) {
                    div.className += " reel-target";
                }
                const charIndex = (safeStartIndex + i) % LEN;
                div.textContent = CHAR_SET[charIndex];
                fragment.appendChild(div);
            }

            const reboundCount = 2;
            for (let k = 1; k <= reboundCount + 2; k++) {
                const div = document.createElement("div");
                div.className = "reel-item reel-extra";
                const charIndex = (safeTargetIndex + k) % LEN;
                div.textContent = CHAR_SET[charIndex];
                fragment.appendChild(div);
            }

            const reelDiv = reel.querySelector(".reel") || reel;
            reelDiv.classList.remove("idle-mode");
            void reelDiv.offsetHeight;

            container.appendChild(fragment);

            const finalPos = -((currentCount + spinLength - 1) * itemHeight);
            targetPositions[reelIndex] = finalPos;
            
            let visualReboundDistance = ANIM_CONFIG.OVERSHOOT_MIN + Math.random() * ANIM_CONFIG.OVERSHOOT_RANGE;
            overshootPositions[reelIndex] = finalPos - (visualReboundDistance * itemHeight);
            
            delays[reelIndex] = Math.max(0, Math.floor(ANIM_CONFIG.DOM_START_DELAY_MS / speedMult));
            
            let reboundDuration = ANIM_CONFIG.REBOUND_MIN_MS + Math.floor(Math.random() * ANIM_CONFIG.REBOUND_RANGE_MS);
            if (reelIndex === REEL_COUNT - 2) reboundDuration = Math.floor(reboundDuration * ANIM_CONFIG.REBOUND_END_MULT_2);
            if (reelIndex === REEL_COUNT - 1) reboundDuration = Math.floor(reboundDuration * ANIM_CONFIG.REBOUND_END_MULT_1);
            reboundDurations[reelIndex] = Math.max(1, Math.floor(reboundDuration / speedMult));

            let holdTime = ANIM_CONFIG.HOLD_BASE - (reelIndex * ANIM_CONFIG.HOLD_STEP) + Math.floor(Math.random() * ANIM_CONFIG.HOLD_JITTER);
            if (reelIndex >= REEL_COUNT - 2) holdTime -= ANIM_CONFIG.HOLD_END_REDUCTION;
            holdTimes[reelIndex] = Math.max(ANIM_CONFIG.HOLD_MIN, Math.floor((holdTime * ANIM_CONFIG.HOLD_SCALE) / speedMult));

            const settleDistance = (0.06 + Math.random() * 0.04) * itemHeight;
            settleOffsets[reelIndex] = settleDistance;
            let settleDuration = ANIM_CONFIG.SETTLE_MIN_MS + Math.floor(Math.random() * ANIM_CONFIG.SETTLE_RANGE_MS);
            if (reelIndex >= REEL_COUNT - 2) {
                settleDuration = Math.floor(settleDuration * ANIM_CONFIG.SETTLE_END_MULT);
            }
            settleDuration = Math.max(1, Math.floor((settleDuration * ANIM_CONFIG.FINAL_SETTLE_SPEED_MULT) / speedMult));
            settleDurations[reelIndex] = settleDuration;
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
            reel.offsetHeight;
            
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
        const displayId = normalizeIdTo8(winner.id);
        const targetChars = displayId.split("");
        return spinReels(machine, targetChars, drawMode, ALL_REEL_INDEXES, options);
    }

    function cleanupMachine(machine, winner) {
        if (!machine || !machine.mainReels) return;
        const targetChars = winner ? normalizeIdTo8(winner.id).split("") : null;
        machine.mainReels.forEach((reel, reelIndex) => {
            const firstChar = (targetChars ? targetChars[reelIndex] : "") || "0";
            fillReelStrip(reel, MAIN_REPEAT, firstChar);

            reel.style.transition = "none";
            reel.style.transform = "translateY(0)";
            
            setTimeout(() => {
                reel.classList.add("idle-mode");
            }, 50);
        });
    }

    function addWinnerToUI(winner, prizeName, animate = true) {
        // 查找或创建分组容器
        // 使用 CSS.escape 处理 prizeName 中可能含有的特殊字符
        const safeName = prizeName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, "_");
        let group = document.getElementById(`prize-group-${safeName}`);
        
        if (!group) {
            // 计算 order
            const prizeIndex = prizes.findIndex(p => p.name === prizeName);
            const order = prizeIndex >= 0 ? prizeIndex : 9999;
            
            group = document.createElement("div");
            group.id = `prize-group-${safeName}`;
            group.className = "prize-group";
            group.style.order = String(order);
            
            const title = document.createElement("div");
            title.className = "prize-group-title";
            title.textContent = prizeName;
            
            const content = document.createElement("div");
            content.className = "prize-group-content";
            
            group.appendChild(title);
            group.appendChild(content);
            winnersList.appendChild(group);
        }
        
        const contentContainer = group.querySelector(".prize-group-content");

        const div = document.createElement("div");
        div.className = "winner-card";
        if (!animate) {
            div.style.animation = "none";
        }
        
        const b = document.createElement("b");
        b.textContent = winner.name;
        
        const small = document.createElement("small");
        small.textContent = ` (${winner.id}) `;
        
        // 分组后 badge 可能不需要了，或者保留作为装饰？
        // 既然已经有大标题了，每个卡片上再写奖项名有点冗余。
        // 但为了信息完整，保留 badge 也可以，或者去掉。
        // 用户没说去掉，我们先保留，或者改成“第x位”？不，还是保留奖项名吧，或者去掉。
        // 为了界面清爽，去掉 badge (因为已经在分组标题下了)。
        // const span = document.createElement("span");
        // span.className = "badge";
        // span.textContent = prizeName;
        
        div.appendChild(b);
        div.appendChild(small);

        // 删除按钮（点击 × 可移除该中奖者）
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "winner-card-delete";
        delBtn.title = "移除此中奖者";
        delBtn.setAttribute("aria-label", `移除 ${winner.name}`);
        delBtn.textContent = "×";
        delBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (confirm(`确定移除「${winner.name}」的中奖记录？`)) {
                removeWinner(winner.id, prizeName);
            }
        });
        div.appendChild(delBtn);

        contentContainer.prepend(div);
    }

    function removeWinner(winnerId, prizeName) {
        const before = state.winners.length;
        state.winners = state.winners.filter(w => !(String(w.winner.id) === String(winnerId) && w.prizeName === prizeName));
        if (state.winners.length < before) {
            saveWinners();
            // 把对应奖项的 count 补回 1（如果是未超过总数）
            const prize = prizes.find(p => p.name === prizeName);
            if (prize) {
                prize.count = Math.max(0, (prize.count || 0) + 1);
            }
            applyNoRepeatFilter();
            renderWinnersUI();
            updateStatus();
            showSaveToast();
        }
    }

    // 特效配置
    const PRIZE_EFFECTS = {
        "特等奖": { type: "fireworks", colors: ['#ff0000', '#ffd700', '#ffffff'] },
        "一等奖": { type: "schoolPride", colors: ['#ffd700', '#ffeb3b'] },
        "二等奖": { type: "realistic", count: 200 },
        "default": { type: "stars" }
    };

    let modalAutoCloseTimer = null;
    let modalCountdown = 3000;
    let modalIsPaused = false;
    let modalProgressInterval = null;

    function triggerConfetti(effectName) {
        if (typeof confetti === "undefined") return;

        const config = PRIZE_EFFECTS[effectName] || PRIZE_EFFECTS["default"];
        const duration = 3000;
        const animationEnd = Date.now() + duration;

        if (config.type === "fireworks") {
            const interval = setInterval(function() {
                const timeLeft = animationEnd - Date.now();
                if (timeLeft <= 0) return clearInterval(interval);
                
                const particleCount = 50 * (timeLeft / duration);
                confetti(Object.assign({}, { 
                    startVelocity: 30, spread: 360, ticks: 60, zIndex: 2100,
                    origin: { x: Math.random(), y: Math.random() - 0.2 }
                }, config.colors ? { colors: config.colors } : {}));
            }, 250);
        } else if (config.type === "schoolPride") {
             const end = Date.now() + 3000;
             (function frame() {
                confetti({
                    particleCount: 2,
                    angle: 60,
                    spread: 55,
                    origin: { x: 0 },
                    colors: config.colors || ['#bb0000', '#ffffff'],
                    zIndex: 2100
                });
                confetti({
                    particleCount: 2,
                    angle: 120,
                    spread: 55,
                    origin: { x: 1 },
                    colors: config.colors || ['#bb0000', '#ffffff'],
                    zIndex: 2100
                });
                if (Date.now() < end) requestAnimationFrame(frame);
            }());
        } else if (config.type === "realistic") {
            const count = 200;
            const defaults = { origin: { y: 0.7 }, zIndex: 2100 };
            function fire(particleRatio, opts) {
                confetti(Object.assign({}, defaults, opts, {
                    particleCount: Math.floor(count * particleRatio)
                }));
            }
            fire(0.25, { spread: 26, startVelocity: 55 });
            fire(0.2, { spread: 60 });
            fire(0.35, { spread: 100, decay: 0.91, scalar: 0.8 });
            fire(0.1, { spread: 120, startVelocity: 25, decay: 0.92, scalar: 1.2 });
            fire(0.1, { spread: 120, startVelocity: 45 });
        } else {
             const defaults = { spread: 360, ticks: 50, gravity: 0, decay: 0.94, startVelocity: 30, shapes: ['star'], colors: ['FFE400', 'FFBD00', 'E89400', 'FFCA6C', 'FDFFB8'], zIndex: 2100 };
             function shoot() {
                 confetti({ ...defaults, particleCount: 40, scalar: 1.2, shapes: ['star'] });
                 confetti({ ...defaults, particleCount: 10, scalar: 0.75, shapes: ['circle'] });
             }
             setTimeout(shoot, 0);
             setTimeout(shoot, 100);
             setTimeout(shoot, 200);
        }
    }

    function showWinnersModal(winners, prizeName) {
        // 重置弹窗内容
        const popup = document.getElementById("lottery-popup");
        if (!popup) {
            // 如果还没创建，动态创建弹窗结构
            const div = document.createElement("div");
            div.id = "lottery-popup";
            div.className = "lottery-popup-container hidden";
            div.innerHTML = `
                <div class="lottery-popup">
                    <div class="popup-header">
                        <h2 class="award-name"></h2>
                        <button class="close-btn-icon">×</button>
                    </div>
                    <div class="popup-body"></div>
                    <div class="popup-footer">
                        <button class="popup-btn popup-btn-close">关闭</button>
                    </div>
                </div>
            `;
            document.body.appendChild(div);
            
            // 绑定关闭事件
            div.querySelector(".close-btn-icon").onclick = hideModal;
            div.querySelector(".popup-btn-close").onclick = hideModal;
        }
        
        const container = document.getElementById("lottery-popup");
        const awardNameEl = container.querySelector(".award-name");
        const bodyEl = container.querySelector(".popup-body");
        
        awardNameEl.textContent = prizeName;
        bodyEl.innerHTML = "";
        
        const count = winners.length;
        bodyEl.className = "popup-body";
        bodyEl.style.removeProperty("--popup-cols");
        bodyEl.style.removeProperty("--popup-rows");

        winners.forEach(w => {
            const card = document.createElement("div");
            card.className = "winner-card-new";
            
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
                const cardWidth = sampleCard.clientWidth;
                const cardHeight = sampleCard.clientHeight;
                if (cardWidth > 0 && cardHeight > 0) {
                    const nameSize = Math.max(14, Math.min(Math.floor(cardHeight * 0.38), Math.floor(cardWidth * 0.18)));
                    const idSize = Math.max(12, Math.min(Math.floor(cardHeight * 0.22), Math.floor(cardWidth * 0.12)));
                    bodyEl.style.setProperty("--popup-name-size", `${nameSize}px`);
                    bodyEl.style.setProperty("--popup-id-size", `${idSize}px`);
                    bodyEl.querySelectorAll(".winner-name-new").forEach((nameEl) => {
                        const len = Number(nameEl.dataset.nameLength) || 0;
                        let fontSize = nameSize;
                        if (len > 4) {
                            const scale = Math.max(0.68, 1 - (len - 4) * 0.06);
                            fontSize = Math.max(12, Math.floor(nameSize * scale));
                        }
                        nameEl.style.fontSize = `${fontSize}px`;
                        let step = 0;
                        while (nameEl.scrollWidth > nameEl.clientWidth && fontSize > 12 && step < 8) {
                            fontSize -= 1;
                            nameEl.style.fontSize = `${fontSize}px`;
                            step += 1;
                        }
                    });
                }
            }
        });
        // document.body.classList.add("grayscale-bg"); // 移除背景去色
        
        triggerConfetti(prizeName);
    }

    function hideModal() {
        const popup = document.getElementById("lottery-popup");
        if (popup) popup.classList.add("hidden");
        // document.body.classList.remove("grayscale-bg"); // 移除背景去色
    }

    function startContinuousSpin() {
        if (state.isSpinning || state.isContinuousSpinning) return;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;

        const validPool = getValidParticipants(prize);
        if (validPool.length === 0) {
            window.alert("当前奖项无符合条件的可参与人员（可能都被黑名单过滤了）");
            return;
        }

        let count = state.machineCount;
        count = Math.min(count, prize.count, validPool.length);
        if (count <= 0) return;

        if (count !== state.machines.length) {
            state.machineCount = count;
            machineCountInput.value = String(count);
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
        actionBtn.disabled = false;
        actionBtn.textContent = "停止";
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
             window.alert("当前奖项无符合条件的可参与人员（可能都被黑名单过滤了）");
             return;
        }

        let count = state.machineCount;
        count = Math.min(count, prize.count, validPool.length);
        if (count <= 0) return;

        if (count !== state.machines.length) {
            state.machineCount = count;
            machineCountInput.value = String(count);
            await renderMachines(count, true);
        }

        if (state.drawMode !== "row-sequence") {
            state.machines.forEach(m => {
                m.mainReels.forEach(reel => {
                    const reelDiv = reel.querySelector(".reel") || reel;
                    reelDiv.classList.remove("idle-mode");
                    void reelDiv.offsetHeight;
                });
            });
        }

        state.isSpinning = true;
        actionBtn.disabled = true;
        actionBtn.textContent = "抽奖中...";

        // 播放拉杆音效
    audioController.playLever();
    
    // 延迟一小段时间，模拟拉杆动作 (已移除，以消除停滞感)
    // await new Promise(resolve => setTimeout(resolve, 600));

    // 播放转盘音效
        audioController.playSpin();

        const winners = pickWinners(count);
        
        // 使用 map 创建所有 promise，但 spinMachine 内部利用 machineIndex 实现相位差
        // 这里不需要额外的 await sleep，因为 spinMachine 内部已经根据 idx 计算了 delays
        const speedMult = Number.isFinite(options?.speedMult) ? options.speedMult : 1;
        if (state.drawMode === "row-sequence") {
            for (let i = 0; i < winners.length; i += 1) {
                await spinMachine(state.machines[i], winners[i], i, state.drawMode, { speedMult });
            }
        } else {
            await Promise.all(winners.map((w, idx) => spinMachine(state.machines[idx], w, idx, state.drawMode, { speedMult })));
        }

        // 停止转盘音效，播放中奖音效
        audioController.stopSpin();
        audioController.playWin();

        finalizeDraw(prize, winners);
    }

    function finalizeDraw(prize, winners) {
        if (!state.allowRepeatWinner) {
            const winnerIds = new Set(winners.map((w) => w.id));
            state.participants = state.participants.filter((p) => !winnerIds.has(p.id));
        }
        prize.count -= winners.length;

        const drawId = makeHistoryId("draw");
        state.history.push({
            id: drawId,
            type: "draw",
            timestamp: Date.now(),
            prizeId: prize.id,
            prizeName: prize.name,
            winners: winners.map((w) => ({
                id: String(w.id ?? "").trim(),
                name: String(w.name ?? "").trim()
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
                drawId
            }); 
            addWinnerToUI(w, prize.name, true);
        });
        saveState();
        saveWinners();
        saveHistory();
        renderHistoryUI();

        showWinnersModal(winners, prize.name);
        
        state.machines.forEach((m, idx) => cleanupMachine(m, winners[idx]));

        state.isSpinning = false;
        state.isContinuousSpinning = false;
        actionBtn.disabled = false;
        const _cur = getCurrentPrize();
        const _hk = state.hotkeyEnabled && state.hotkeyKey ? ` [${state.hotkeyKey}]` : "";
        actionBtn.textContent = `开始抽取 ${_cur?.name ?? ""}${_hk}`;
        updateStatus();
    }

    async function ensureStepDrawState() {
        if (stepDrawState) return stepDrawState;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return null;

        const validPool = getValidParticipants(prize);
        if (validPool.length === 0) {
            window.alert("当前奖项无符合条件的可参与人员（可能都被黑名单过滤了）");
            return null;
        }

        let count = state.machineCount;
        count = Math.min(count, prize.count, validPool.length);
        if (count <= 0) return null;

        if (count !== state.machines.length) {
            state.machineCount = count;
            machineCountInput.value = String(count);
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
        const winners = stepState.winners;
        const targets = stepState.targets;

        if (stepState.mode === "row-sequence") {
            const rowIndex = stepState.rowIndex;
            if (rowIndex >= winners.length) return;
            const reelIndex = stepState.reelIndex;
            await spinReels(state.machines[rowIndex], targets[rowIndex], stepState.mode, [reelIndex], { speedMult });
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

    function setupSidebar() {
        const settingsHotspot = document.getElementById("settings-hotspot");
        let hideToggleTimer = null;

        function closeSidebar() {
            sidebar.classList.remove("open");

            const hoveringHotspot = !!settingsHotspot && settingsHotspot.matches(":hover");
            const hoveringToggle = sidebarToggle.matches(":hover");
            if (hoveringHotspot || hoveringToggle) return;

            hideSidebarToggle();
        }

        function showSidebarToggle() {
            if (hideToggleTimer) {
                window.clearTimeout(hideToggleTimer);
                hideToggleTimer = null;
            }
            sidebarToggle.classList.add("is-visible");
        }

        function hideSidebarToggle() {
            if (sidebar.classList.contains("open")) return;
            sidebarToggle.classList.remove("is-visible");
        }

        function scheduleHideSidebarToggle() {
            if (hideToggleTimer) window.clearTimeout(hideToggleTimer);
            hideToggleTimer = window.setTimeout(hideSidebarToggle, 220);
        }

        if (settingsHotspot) {
            settingsHotspot.addEventListener("mouseenter", showSidebarToggle);
            settingsHotspot.addEventListener("mouseleave", scheduleHideSidebarToggle);
        }

        sidebarToggle.addEventListener("mouseenter", showSidebarToggle);
        sidebarToggle.addEventListener("mouseleave", scheduleHideSidebarToggle);

        sidebarToggle.addEventListener("click", (e) => {
            e.stopPropagation(); // 阻止冒泡，防止触发 document 点击
            sidebar.classList.add("open");
            sidebarToggle.classList.remove("is-visible");
        });
        sidebarClose.addEventListener("click", closeSidebar);
        
        // 点击侧边栏内部不关闭
        sidebar.addEventListener("click", (e) => {
            e.stopPropagation();
        });

        // 点击页面其他区域关闭侧边栏
        document.addEventListener("click", (e) => {
            if (sidebar.classList.contains("open") && e.target !== sidebarToggle) {
                closeSidebar();
            }
        });
    }

    function setupEvents() {
        prizeSelector.addEventListener("change", (e) => {
            switchToPrizeIndex(Number(e.target.value));
        });
        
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
            hotkeyInput.value = state.hotkeyKey || "";
        }
        if (hotkeyEnabledToggle) {
            hotkeyEnabledToggle.checked = !!state.hotkeyEnabled;
            hotkeyEnabledToggle.addEventListener("change", (e) => {
                state.hotkeyEnabled = !!e.target.checked;
                saveSettings();
                updateStatus();
            });
        }
        if (continuousPressToggle) {
            continuousPressToggle.checked = !!state.hotkeyContinuousPress;
            continuousPressToggle.addEventListener("change", (e) => {
                state.hotkeyContinuousPress = !!e.target.checked;
                saveSettings();
            });
        }
        window.addEventListener("keydown", async (e) => {
            if (!state.hotkeyEnabled) return;
            if (!state.hotkeyKey) return;
            if (e.repeat) return;
            const target = e.target;
            if (target && (target === hotkeyInput || target.closest?.("input, textarea, select") || target.isContentEditable)) return;
            const key = normalizeHotkeyKey(e.key);
            if (!key || key !== state.hotkeyKey) return;
            e.preventDefault();
            if (actionBtn?.dataset?.mode === "next-prize") {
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

        if (allowRepeatWinnerToggle) {
            allowRepeatWinnerToggle.checked = !!state.allowRepeatWinner;
            allowRepeatWinnerToggle.addEventListener("change", (e) => {
                state.allowRepeatWinner = !!e.target.checked;
                saveSettings();
                if (!state.allowRepeatWinner) {
                    applyNoRepeatFilter();
                    updateStatus();
                }
            });
        }

        if (clearWinnersBtn) {
            clearWinnersBtn.addEventListener("click", async () => {
                if (confirm("确认清空中奖名单？此操作不可恢复。")) {
                    state.winners = [];
                    localStorage.removeItem(STORAGE_KEY_WINNERS);
                    winnersList.innerHTML = "";
                    state.history = [];
                    localStorage.removeItem(STORAGE_KEY_HISTORY);
                    renderHistoryUI();
                    try {
                        await loadPrizeConfig();
                        initPrizeSelector();
                    } catch (err) {
                        window.alert(err instanceof Error ? err.message : "奖项配置加载失败");
                    }
                    updateStatus();
                    alert("已清空中奖名单");
                }
            });
        }

        if (historyList) {
            historyList.addEventListener("click", (e) => {
                const btn = e.target.closest(".history-undo-btn");
                if (!btn) return;
                const entryId = btn.dataset.id;
                if (!entryId) return;
                undoDraw(entryId);
            });
        }

        if (addPrizeBtn) {
            addPrizeBtn.addEventListener("click", async () => {
                const name = String(addPrizeNameInput?.value ?? "").trim();
                if (!name) {
                    window.alert("请输入奖项名称");
                    return;
                }
                const count = clampInt(addPrizeCountInput?.value, 1, 999999, 1);
                const drawCount = clampInt(addPrizeDrawCountInput?.value, 1, 5, state.machineCount);
                const newPrize = {
                    id: getNextPrizeId(),
                    name,
                    count,
                    drawCount
                };
                prizes.push(newPrize);
                saveState();
                initPrizeSelector();
                switchToPrizeIndex(prizes.length - 1);
                if (addPrizeNameInput) addPrizeNameInput.value = "";
                if (addPrizeCountInput) addPrizeCountInput.value = "1";
                if (addPrizeDrawCountInput) addPrizeDrawCountInput.value = "3";
                try {
                    await savePrizeConfigFile(prizes);
                    window.alert("奖项已新增并更新配置文件");
                } catch (err) {
                    window.alert("奖项已新增，配置文件未更新");
                }
            });
        }

        machineCountInput.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 1, 5, state.machineCount);
            e.target.value = String(next);
            state.machineCount = next;
            if (!state.isSpinning) renderMachines(next, true);
        });

        spinDurationInput.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 2, 20, state.spinDuration);
            e.target.value = String(next);
            state.spinDuration = next;
        });
        if (drawModeSelect) {
            drawModeSelect.addEventListener("change", (e) => {
                state.drawMode = String(e.target.value || "multi-stagger");
                saveSettings();
            });
        }

        // 音效开关监听
        if (soundLeverToggle) {
            soundLeverToggle.addEventListener("change", (e) => {
                state.soundEnabled.lever = !!e.target.checked;
                saveSettings();
            });
        }
        if (soundSpinToggle) {
            soundSpinToggle.addEventListener("change", (e) => {
                state.soundEnabled.spin = !!e.target.checked;
                saveSettings();
            });
        }
        if (soundWinToggle) {
            soundWinToggle.addEventListener("change", (e) => {
                state.soundEnabled.win = !!e.target.checked;
                saveSettings();
            });
        }
        if (soundReboundToggle) {
            soundReboundToggle.addEventListener("change", (e) => {
                state.soundEnabled.rebound = !!e.target.checked;
                saveSettings();
            });
        }

        if (soundLeverVolumeInput) {
            soundLeverVolumeInput.addEventListener("input", (e) => {
                const next = normalizeVolume(e.target.value, state.soundVolume.lever);
                e.target.value = String(next);
                state.soundVolume.lever = next;
                audioController.lever.volume = next;
                saveSettings();
            });
        }
        if (soundSpinVolumeInput) {
            soundSpinVolumeInput.addEventListener("input", (e) => {
                const next = normalizeVolume(e.target.value, state.soundVolume.spin);
                e.target.value = String(next);
                state.soundVolume.spin = next;
                audioController.spin.volume = next;
                saveSettings();
            });
        }
        if (soundWinVolumeInput) {
            soundWinVolumeInput.addEventListener("input", (e) => {
                const next = normalizeVolume(e.target.value, state.soundVolume.win);
                e.target.value = String(next);
                state.soundVolume.win = next;
                audioController.win.volume = next;
                saveSettings();
            });
        }
        if (soundReboundVolumeInput) {
            soundReboundVolumeInput.addEventListener("input", (e) => {
                const next = normalizeVolume(e.target.value, state.soundVolume.rebound);
                e.target.value = String(next);
                state.soundVolume.rebound = next;
                audioController.rebound.volume = next;
                saveSettings();
            });
        }

        if (photoWallToggle) {
            photoWallToggle.addEventListener("change", (e) => {
                state.photoWallEnabled = !!e.target.checked;
                saveSettings();
                setupPhotoWalls();
            });
        }

        excelInput.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            fileNameDisplay.textContent = file.name;

            const reader = new FileReader();
            reader.onload = (evt) => {
                try {
                    const data = new Uint8Array(evt.target.result);
                    const workbook = XLSX.read(data, { type: "array" });
                    const sheetName = workbook.SheetNames[0];
                    if (!sheetName) throw new Error("文件没有可用工作表");
                    const worksheet = workbook.Sheets[sheetName];
                    const jsonData = XLSX.utils.sheet_to_json(worksheet);

                    if (jsonData.length === 0) {
                        window.alert(`"${file.name}" 似乎没有数据。\n\n请确认文件包含「姓名」和「工号」列。`);
                        return;
                    }

                    const totalRows = jsonData.length;
                    let invalidCount = 0;
                    const parsed = jsonData
                        .map((row) => {
                            // 尝试解析"人员分组"，默认为0
                            let groupVal = 0;
                            const rawGroup = row["人员分组"] ?? row["Group"] ?? row["group"];
                            if (rawGroup !== undefined && rawGroup !== null) {
                                const n = Number(rawGroup);
                                if (Number.isFinite(n)) {
                                    groupVal = n;
                                }
                            }

                            const id = String(row["工号"] ?? row["ID"] ?? row["id"] ?? "").trim();
                            const name = String(row["姓名"] ?? row["Name"] ?? row["name"] ?? "").trim();
                            if (!id || !name) invalidCount++;
                            return { id, name, group: groupVal };
                        })
                        .filter((p) => p.id && p.name);

                    const seen = new Set();
                    let dupCount = 0;
                    const deduped = parsed.filter((p) => {
                        if (seen.has(p.id)) {
                            dupCount++;
                            return false;
                        }
                        seen.add(p.id);
                        return true;
                    });
                    state.participants = deduped;

                    applyNoRepeatFilter();
                    resetMainReels();
                    updateStatus();

                    // 关掉引导（如果有）
                    const ov = document.getElementById("onboarding-overlay");
                    if (ov && !ov.hasAttribute("hidden")) ov.setAttribute("hidden", "");

                    const tips = [];
                    if (invalidCount > 0) tips.push(`已忽略 ${invalidCount} 行无效数据（缺工号或姓名）`);
                    if (dupCount > 0) tips.push(`已合并 ${dupCount} 个重复工号`);
                    const tipText = tips.length ? `\n\n${tips.join("；")}` : "";
                    window.alert(`成功导入 ${state.participants.length} 人！${tipText}`);
                } catch (err) {
                    console.error("Excel 解析失败", err);
                    const msg = err instanceof Error ? err.message : "未知错误";
                    window.alert(`"${file.name}" 解析失败：${msg}\n\n请确认是有效的 .xlsx 或 .xls 文件，且未加密。`);
                }
            };
            reader.onerror = () => {
                window.alert(`"${file.name}" 读取失败`);
            };
            reader.readAsArrayBuffer(file);
        });

    // 增加空值检查，防止 HTML 结构不匹配时报错
    if (exportBtn) {
        exportBtn.addEventListener("click", () => {
            const data = {
                timestamp: Date.now(),
                prizes: prizes,
                winners: state.winners,
                history: state.history,
                participants: state.participants,
                settings: {
                    machineCount: state.machineCount,
                    spinDuration: state.spinDuration,
                    photoWallEnabled: !!state.photoWallEnabled,
                    photoWallCols: state.photoWallCols,
                    photoWallWidth: state.photoWallWidth,
                    allowRepeatWinner: !!state.allowRepeatWinner,
                    hotkeyKey: state.hotkeyKey,
                    hotkeyEnabled: !!state.hotkeyEnabled,
                    hotkeyContinuousPress: !!state.hotkeyContinuousPress
                }
            };
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `lottery_backup_${new Date().toISOString().slice(0,10).replace(/-/g,"")}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        });

        if (exportCsvBtn) {
            exportCsvBtn.addEventListener("click", () => {
                if (!state.winners || state.winners.length === 0) {
                    window.alert("暂无中奖名单可导出");
                    return;
                }
                const rows = [["奖项", "工号", "姓名", "中奖时间"]];
                state.winners.forEach((w) => {
                    const time = w.timestamp ? new Date(w.timestamp).toLocaleString("zh-CN") : "";
                    rows.push([w.prizeName || "", String(w.winner?.id ?? ""), String(w.winner?.name ?? ""), time]);
                });
                // 简易 CSV 转义（含中文/逗号/引号）
                const esc = (v) => {
                    const s = String(v ?? "");
                    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
                };
                const csv = "\uFEFF" + rows.map(r => r.map(esc).join(",")).join("\r\n");
                const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `winners_${new Date().toISOString().slice(0,10).replace(/-/g,"")}.csv`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            });
        }
    }

    if (importInput) {
        importInput.addEventListener("change", (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            
            const reader = new FileReader();
            reader.onload = (evt) => {
                try {
                    const data = JSON.parse(evt.target.result);
                    if (!data.prizes || !Array.isArray(data.winners)) {
                        throw new Error("无效的进度文件");
                    }

                    if (confirm(`确认导入进度？\n这将覆盖当前状态！\n包含 ${data.winners.length} 条中奖记录，${data.participants?.length || 0} 名参与者。`)) {
                        // 恢复数据
                        prizes = data.prizes.map(normalizePrizeItem).filter((p) => p.name);
                        state.winners = data.winners;
                        state.history = Array.isArray(data.history) ? data.history : [];
                        if (Array.isArray(data.participants)) {
                            state.participants = data.participants;
                        }
                        if (data.settings) {
                            state.machineCount = data.settings.machineCount || 3;
                            state.spinDuration = data.settings.spinDuration || 5;
                            machineCountInput.value = String(state.machineCount);
                            spinDurationInput.value = String(state.spinDuration);
                            if (typeof data.settings.photoWallEnabled === "boolean") {
                                state.photoWallEnabled = data.settings.photoWallEnabled;
                                if (photoWallToggle) photoWallToggle.checked = state.photoWallEnabled;
                            }
                            if (Number.isFinite(data.settings.photoWallCols)) {
                                state.photoWallCols = clampInt(data.settings.photoWallCols, 1, 9, 3);
                                if (photoWallColsInput) photoWallColsInput.value = String(state.photoWallCols);
                            }
                            if (typeof data.settings.allowRepeatWinner === "boolean") {
                                state.allowRepeatWinner = data.settings.allowRepeatWinner;
                                if (allowRepeatWinnerToggle) allowRepeatWinnerToggle.checked = !!state.allowRepeatWinner;
                            }
                            if (typeof data.settings.hotkeyKey === "string") {
                                state.hotkeyKey = data.settings.hotkeyKey;
                                if (hotkeyInput) hotkeyInput.value = state.hotkeyKey || "";
                            }
                            if (typeof data.settings.hotkeyEnabled === "boolean") {
                                state.hotkeyEnabled = data.settings.hotkeyEnabled;
                                if (hotkeyEnabledToggle) hotkeyEnabledToggle.checked = !!state.hotkeyEnabled;
                            }
                            if (typeof data.settings.hotkeyContinuousPress === "boolean") {
                                state.hotkeyContinuousPress = data.settings.hotkeyContinuousPress;
                                if (continuousPressToggle) continuousPressToggle.checked = !!state.hotkeyContinuousPress;
                            }
                            saveSettings();
                            setupPhotoWalls();
                        }
                        
                        applyNoRepeatFilter();

                        // 保存到本地
                        saveState();
                        saveWinners();
                        saveHistory();

                        // 刷新 UI
                        renderWinnersUI();
                        renderHistoryUI();
                        initPrizeSelector();
                        applyPrizeDrawCount(getCurrentPrize());
                        renderMachines(state.machineCount);
                        updateStatus();
                        
                        window.alert("导入成功！");
                    }
                } catch (err) {
                    window.alert("导入失败：" + err.message);
                }
                // 清空 input 允许重复选择同一文件
                e.target.value = "";
            };
            reader.readAsText(file);
        });
    }

        window.addEventListener('resize', () => {
            resizeMachine();
        });

        actionBtn.addEventListener("click", () => {
            if (actionBtn.dataset.mode === "next-prize") {
                const nextIndex = Number(actionBtn.dataset.nextPrizeIndex);
                switchToPrizeIndex(nextIndex);
                return;
            }
            if (state.isSpinning) return;
            if (state.isContinuousSpinning) {
                stopContinuousAndDraw();
                return;
            }
            startContinuousSpin();
        });
        if (closeModalBtn) {
            closeModalBtn.addEventListener("click", () => {
                hideModal();
                resetMainReels();
                updateStatus();
            });
        }
    }

    function togglePhotoWallAnimations(shouldPlay) {
        ["left", "right"].forEach(key => {
            const wall = state.photoWalls[key];
            if (wall && wall.anim) {
                if (shouldPlay) {
                    if (wall.anim.playState !== 'running') wall.anim.play();
                } else {
                    if (wall.anim.playState !== 'paused') wall.anim.pause();
                }
            }
        });
    }

    function setupScrollController() {
        if (!scrollContainer) return;
        
        let currentPage = 0;
        let isScrolling = false;
        let lastTime = 0;
        const scrollDelay = 600; // 页面切换冷却时间
        const TRANS_DEFAULT_MS = 300;
        const TRANS_PHOTO_MS = 900; // 开启照片墙时，从中奖名单返回抽奖页的过渡时间加长
        let lastScrollTransitionMs = TRANS_DEFAULT_MS;
        
        // Parallax Elements
        const drawEl = document.querySelector("#page-draw .container");
        const winnersEl = document.querySelector("#page-winners .container");
        const historyEl = document.querySelector("#page-history .container");

        function updateParallax() {
            // 简单的视差效果：非当前页的内容稍微偏移
            const leftWall = document.getElementById("photo-wall");
            const rightWall = document.getElementById("photo-wall-right");

            if (currentPage === 0) {
                if(drawEl) drawEl.style.transform = 'translateY(0)';
                if(winnersEl) winnersEl.style.transform = 'translateY(30vh)';
                if(historyEl) historyEl.style.transform = 'translateY(60vh)';

                if(leftWall) leftWall.classList.remove("hidden-left");
                if(rightWall) rightWall.classList.remove("hidden-right");

                const resumeDelay = Math.max(lastScrollTransitionMs, 600);
                setTimeout(() => {
                    if (currentPage === 0) {
                        togglePhotoWallAnimations(true);
                    }
                }, resumeDelay);
            } else if (currentPage === 1) {
                if(drawEl) drawEl.style.transform = 'translateY(-30vh)';
                if(winnersEl) winnersEl.style.transform = 'translateY(0)';
                if(historyEl) historyEl.style.transform = 'translateY(30vh)';

                if(leftWall) leftWall.classList.add("hidden-left");
                if(rightWall) rightWall.classList.add("hidden-right");

                const pauseDelay = Math.max(lastScrollTransitionMs, 600);
                setTimeout(() => {
                    if (currentPage === 1) {
                        togglePhotoWallAnimations(false);
                    }
                }, pauseDelay);
            } else {
                if(drawEl) drawEl.style.transform = 'translateY(-60vh)';
                if(winnersEl) winnersEl.style.transform = 'translateY(-30vh)';
                if(historyEl) historyEl.style.transform = 'translateY(0)';

                if(leftWall) leftWall.classList.add("hidden-left");
                if(rightWall) rightWall.classList.add("hidden-right");

                const pauseDelay = Math.max(lastScrollTransitionMs, 600);
                setTimeout(() => {
                    if (currentPage === 2) {
                        togglePhotoWallAnimations(false);
                    }
                }, pauseDelay);
            }
        }

        function scrollToPage(index) {
            if (index < 0) index = 0;
            if (index > 2) index = 2;

            const prev = currentPage;
            currentPage = index;

            // 根据场景动态设置滚动过渡时长
            // 当从中奖名单页返回抽奖页，且启用照片墙时，延长过渡时间
            const needLongTransition = (index === 0 && prev !== 0 && !!state.photoWallEnabled);
            lastScrollTransitionMs = needLongTransition ? TRANS_PHOTO_MS : TRANS_DEFAULT_MS;
            scrollContainer.style.transition = `transform ${lastScrollTransitionMs}ms ease-in-out`;
            document.documentElement.style.setProperty("--photo-wall-slide-duration", `${Math.max(500, lastScrollTransitionMs)}ms`);

            scrollContainer.style.transform = `translateY(-${index * 100}vh)`;

            updateParallax();
            if (typeof syncPageNavUI === 'function') syncPageNavUI();
        }

        // 初始化视差位置
        updateParallax();

        // 滚轮事件
        window.addEventListener('wheel', (e) => {
            // 防止侧边栏滚动触发全屏翻页
            if (e.target.closest('.sidebar')) return;

            const now = Date.now();
            // 冷却检查
            if (now - lastTime < scrollDelay) return;

            if (currentPage === 1) {
                const list = document.getElementById('winners-list');
                if (list) {
                    if (e.deltaY < 0) {
                        if (list.scrollTop > 0) return;
                        scrollToPage(0);
                        lastTime = now;
                    } else if (e.deltaY > 0) {
                        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
                        if (!atBottom) return;
                        scrollToPage(2);
                        lastTime = now;
                    }
                } else if (e.deltaY < 0) {
                    scrollToPage(0);
                    lastTime = now;
                } else if (e.deltaY > 0) {
                    scrollToPage(2);
                    lastTime = now;
                }
            } else if (currentPage === 2) {
                const history = document.getElementById('history-list');
                if (history) {
                    if (e.deltaY < 0) {
                        if (history.scrollTop > 0) return;
                        scrollToPage(1);
                        lastTime = now;
                    } else if (e.deltaY > 0) {
                        return;
                    }
                } else if (e.deltaY < 0) {
                    scrollToPage(1);
                    lastTime = now;
                }
            } else {
                if (e.deltaY > 0) {
                    scrollToPage(1);
                    lastTime = now;
                }
            }
        }, { passive: false });

        // 键盘事件
        window.addEventListener('keydown', (e) => {
            const now = Date.now();
            if (now - lastTime < 200) return; // 键盘防抖略短一点

            if (e.key === 'ArrowDown') {
                if (currentPage === 0) {
                    scrollToPage(1);
                    lastTime = now;
                } else if (currentPage === 1) {
                    scrollToPage(2);
                    lastTime = now;
                }
            } else if (e.key === 'ArrowUp') {
                if (currentPage === 2) {
                    scrollToPage(1);
                    lastTime = now;
                } else if (currentPage === 1) {
                    scrollToPage(0);
                    lastTime = now;
                }
            }
        });

        // 触摸事件
        let touchStartY = 0;
        window.addEventListener('touchstart', (e) => {
            touchStartY = e.changedTouches[0].screenY;
        }, { passive: true });

        window.addEventListener('touchend', (e) => {
            const touchEndY = e.changedTouches[0].screenY;
            const diff = touchEndY - touchStartY;
            
            if (Math.abs(diff) < 50) return; // 滑动距离太短忽略

            if (diff < 0) {
                if (currentPage === 0) {
                    scrollToPage(1);
                } else if (currentPage === 1) {
                    const list = document.getElementById('winners-list');
                    const atBottom = list ? (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) : true;
                    if (!atBottom) return;
                    scrollToPage(2);
                }
            } else {
                if (currentPage === 2) {
                    const history = document.getElementById('history-list');
                    if (history && history.scrollTop > 0) return;
                    scrollToPage(1);
                } else if (currentPage === 1) {
                    const list = document.getElementById('winners-list');
                    if (list && list.scrollTop > 0) return; 
                    scrollToPage(0);
                }
            }
        }, { passive: true });

        // 分页指示器 & 返回抽奖按钮
        const pageNav = document.getElementById('page-nav');
        const backToDraw = document.getElementById('back-to-draw');
        const pageNavDots = pageNav ? Array.from(pageNav.querySelectorAll('.page-nav-dot')) : [];

        function syncPageNavUI() {
            pageNavDots.forEach((dot, idx) => {
                dot.classList.toggle('is-active', idx === currentPage);
                dot.setAttribute('aria-current', idx === currentPage ? 'page' : 'false');
            });
            if (backToDraw) {
                if (currentPage === 0) {
                    backToDraw.setAttribute('hidden', '');
                } else {
                    backToDraw.removeAttribute('hidden');
                }
            }
        }

        pageNavDots.forEach((dot) => {
            dot.addEventListener('click', () => {
                const idx = Number(dot.getAttribute('data-page'));
                if (Number.isFinite(idx)) {
                    scrollToPage(idx);
                }
            });
        });

        if (backToDraw) {
            backToDraw.addEventListener('click', () => scrollToPage(0));
        }

        // 初始同步（scrollToPage 内部已经会调用，但这里兜底一次）
        syncPageNavUI();
    }

    async function init() {
        state.machineCount = clampInt(machineCountInput.value, 1, 5, 3);
        machineCountInput.value = String(state.machineCount);
        state.spinDuration = clampInt(spinDurationInput.value, 2, 20, 5);
        spinDurationInput.value = String(state.spinDuration);
        loadSettings();
        if (photoWallToggle) photoWallToggle.checked = !!state.photoWallEnabled;
        
        if (soundLeverToggle) soundLeverToggle.checked = !!state.soundEnabled.lever;
        if (soundSpinToggle) soundSpinToggle.checked = !!state.soundEnabled.spin;
        if (soundWinToggle) soundWinToggle.checked = !!state.soundEnabled.win;
        if (soundReboundToggle) soundReboundToggle.checked = !!state.soundEnabled.rebound;
        if (soundLeverVolumeInput) soundLeverVolumeInput.value = String(state.soundVolume.lever);
        if (soundSpinVolumeInput) soundSpinVolumeInput.value = String(state.soundVolume.spin);
        if (soundWinVolumeInput) soundWinVolumeInput.value = String(state.soundVolume.win);
        if (soundReboundVolumeInput) soundReboundVolumeInput.value = String(state.soundVolume.rebound);
        if (drawModeSelect) drawModeSelect.value = state.drawMode || "row-sequence";
        applySoundVolumes();

        if (photoWallColsInput) {
            photoWallColsInput.value = String(state.photoWallCols || 3);
            photoWallColsInput.addEventListener("change", (e) => {
                const next = clampInt(e.target.value, 1, 9, state.photoWallCols);
                e.target.value = String(next);
                state.photoWallCols = next;
                saveSettings();
                setupPhotoWalls(); // 重新初始化照片墙以应用新列数
            });
        }

        if (photoWallWidthInput) {
            photoWallWidthInput.value = String(state.photoWallWidth || 23);
            photoWallWidthInput.addEventListener("input", (e) => {
                const next = clampInt(e.target.value, 10, 50, state.photoWallWidth);
                // e.target.value = String(next); // 实时输入时不强制重写 value，以免影响用户输入体验（比如删空时）
                state.photoWallWidth = next;
                
                const leftEl = document.getElementById("photo-wall");
                const rightEl = document.getElementById("photo-wall-right");
                if (leftEl) leftEl.style.setProperty("--photo-wall-width", next + "vw");
                if (rightEl) rightEl.style.setProperty("--photo-wall-width", next + "vw");
            });
            
            photoWallWidthInput.addEventListener("change", (e) => {
                 const next = clampInt(e.target.value, 10, 50, 23);
                 e.target.value = String(next);
                 state.photoWallWidth = next;
                 saveSettings();
            });
        }

        // 优先渲染老虎机，避免被网络请求阻塞
        initPrizeSelector();
        renderMachines(state.machineCount);
        loadWinners();
        loadHistory();
        setupSidebar();
        setupEvents();
        setupScrollController();
        setupOnboarding();
        setupAbout();
        updateStatus();

        try {
            await loadPrizeConfig();
            // 加载完奖项配置后再次更新状态
            initPrizeSelector();
            applyPrizeDrawCount(getCurrentPrize());
            updateStatus();
        } catch (err) {
            window.alert(err instanceof Error ? err.message : "奖项配置加载失败");
        }

        // 尝试从 data.js 加载默认参与者
        if (state.participants.length === 0 && typeof participants !== 'undefined' && Array.isArray(participants) && participants.length > 0) {
            const parsed = participants.map((p) => ({
                id: String(p.id ?? "").trim(),
                name: String(p.name ?? "").trim(),
            })).filter((p) => p.id && p.name);
            
            if (parsed.length > 0) {
                state.participants = parsed;
                applyNoRepeatFilter();
                console.log(`已加载默认名单：${state.participants.length} 人`);
                updateStatus(); // 名单加载后更新状态
            }
        }

        // 不等待照片墙加载，避免阻塞主流程
        setupPhotoWalls().catch(console.error);
    }

    // Service Worker 注册（提供离线能力 + PWA 体验）
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('./sw.js').catch((err) => {
                console.warn('Service Worker 注册失败', err);
            });
        });
    }

    // 全局错误捕获
    window.addEventListener('error', (event) => {
        console.error('Global Error:', event.error);
    });

    init();
})();
