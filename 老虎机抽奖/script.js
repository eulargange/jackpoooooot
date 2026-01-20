(function () {
    const REEL_COUNT = 8;// 列数
    const MAIN_REPEAT = 36;// 主循环次数
    const MAIN_ITEM_HEIGHT = 156;// 主循环项高度
    const CHAR_SET = "0123456789";
    
    // 状态持久化 Key
    const STORAGE_KEY_PRIZES = "lottery_prizes_v1";
    const STORAGE_KEY_WINNERS = "lottery_winners_v1";
    const STORAGE_KEY_SETTINGS = "lottery_settings_v1";
    // const STORAGE_KEY_PARTICIPANTS = "lottery_participants_v1"; // 可选：如果需要持久化名单

    let prizes = []; // 替代原 data.js 中的全局变量

    // 音效控制器
    const audioController = {
        spin: new Audio('wav/抽奖转盘声.mp3'),
        win: new Audio('wav/中奖音效.mp3'),
        lever: new Audio('wav/拉杆声.mp3'),
        init() {
            this.spin.loop = true;
            this.spin.volume = 0.6;
            this.win.volume = 1.0;
            this.lever.volume = 1.0;
        },
        playSpin() {
            if (typeof state !== 'undefined' && !state.soundEnabled.spin) return;
            this.spin.currentTime = 0;
            this.spin.volume = 0.6;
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
                    this.spin.volume = 0.6;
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
        }
    };
    audioController.init();

    const sidebarToggle = document.getElementById("sidebar-toggle");
    const sidebar = document.getElementById("sidebar");
    const sidebarClose = document.getElementById("sidebar-close");

    const excelInput = document.getElementById("excel-upload");
    const fileNameDisplay = document.getElementById("file-name");
    const prizeSelector = document.getElementById("prize-selector");
    const machineCountInput = document.getElementById("machine-count");
    const spinDurationInput = document.getElementById("spin-duration");
    const photoWallToggle = document.getElementById("photo-wall-toggle");
    const soundLeverToggle = document.getElementById("sound-lever-toggle");
    const soundSpinToggle = document.getElementById("sound-spin-toggle");
    const soundWinToggle = document.getElementById("sound-win-toggle");
    const allowRepeatWinnerToggle = document.getElementById("allow-repeat-winner");
    const sidebarPrizeLeft = document.getElementById("sidebar-prize-left");
    const exportBtn = document.getElementById("export-btn");
    const importInput = document.getElementById("import-json");
    const clearWinnersBtn = document.getElementById("clear-winners-btn");
    const scrollContainer = document.getElementById("scroll-container");

    // const currentPrizeName = document.getElementById("current-prize-name"); // 已移除
    const prizeCountInfo = document.getElementById("prize-count-info");
    const poolCountInfo = document.getElementById("pool-count-info");

    const machinesContainer = document.getElementById("machines-container");
    const actionBtn = document.getElementById("action-btn");
    const winnersList = document.getElementById("winners-list");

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
        winners: [], // 新增：中奖名单记录
        isSpinning: false,
        machineCount: 3,
        spinDuration: 5,
        soundEnabled: {
            spin: false,
            win: false,
            lever: false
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
    };

    function saveSettings() {
        try {
            localStorage.setItem(
                STORAGE_KEY_SETTINGS,
                JSON.stringify({ 
                    photoWallEnabled: !!state.photoWallEnabled,
                    photoWallCols: state.photoWallCols,
                    photoWallWidth: state.photoWallWidth,
                    allowRepeatWinner: !!state.allowRepeatWinner,
                    soundEnabled: state.soundEnabled
                })
            );
        } catch {}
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
            
            if (parsed?.soundEnabled) {
                if (typeof parsed.soundEnabled.spin === "boolean") state.soundEnabled.spin = parsed.soundEnabled.spin;
                if (typeof parsed.soundEnabled.win === "boolean") state.soundEnabled.win = parsed.soundEnabled.win;
                if (typeof parsed.soundEnabled.lever === "boolean") state.soundEnabled.lever = parsed.soundEnabled.lever;
            }
        } catch {}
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
    
    function renderWinnersUI() {
        winnersList.innerHTML = "";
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
        for (let i = 0; i < count; i++) {
            const url = shuffled[i % shuffled.length];

            const tile = document.createElement("div");
            const sizeClass = pickTileClass();
            tile.className = sizeClass ? `photo-tile ${sizeClass}` : "photo-tile";

            const img = document.createElement("img");
            img.loading = "eager";
            img.decoding = "async";
            img.src = url;
            img.addEventListener("error", () => {
                tile.remove();
            }, { once: true });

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

    async function loadPrizeConfig() {
        let loadedPrizes = [];
        let isFromJSON = false;

        // 1. 尝试 Fetch JSON (作为主要数据源)
        try {
            const res = await fetch(`./prizes.json?v=${Date.now()}`, { cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) {
                     loadedPrizes = data
                        .map((p, idx) => ({
                            id: Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1,
                            name: String(p?.name ?? "").trim(),
                            count: Number.isFinite(Number(p?.count)) ? Number(p.count) : 0,
                        }))
                        .filter((p) => p.name);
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
                loadedPrizes = localPrizes;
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
    }

    function getCurrentPrize() {
        return prizes[state.currentPrizeIndex];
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
        updateStatus();
    }

    function updateStatus() {
        const prize = getCurrentPrize();
        // currentPrizeName.textContent = prize?.name ?? "-"; // 已移除
        if (prizeCountInfo) prizeCountInfo.textContent = String(prize?.count ?? 0);
        sidebarPrizeLeft.textContent = String(prize?.count ?? 0);
        if (poolCountInfo) poolCountInfo.textContent = String(state.participants.length);
        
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
        actionBtn.textContent = `抽取 ${prize.name}`;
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
        for (let i = 0; i < repeatCount; i++) {
            const div = document.createElement("div");
            div.className = "reel-item";
            div.textContent = randomChar();
            container.appendChild(div);
        }
        if (firstChar != null && container.firstChild) {
            container.firstChild.textContent = firstChar;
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

        machine.style.transformOrigin = 'center center';
        machine.style.transform = `scale(${scale})`;
        if (!Number.isFinite(scale) || scale <= 0) {
            machine.style.transform = prevTransform || '';
        }
    }

    function renderMachines(count) {
        machinesContainer.innerHTML = buildRowsHtml(count);
        const rowEls = Array.from(machinesContainer.querySelectorAll(".slot-row"));
        state.machines = rowEls.map((row) => initRow(row)); 
        
        // 添加空闲动画
        state.machines.forEach(m => {
            m.mainReels.forEach(reel => {
                reel.parentElement.classList.add("reel-window"); // 确保父级有 window 类
                const reelDiv = reel.querySelector(".reel") || reel;
                reelDiv.classList.add("idle-mode");
            });
        });

        // 渲染完成后调整尺寸
        // 使用 setTimeout 确保 DOM 渲染完成
        setTimeout(resizeMachine, 0);
    }

    function resetMainReels() {
        state.machines.forEach((m) => {
            m.mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, randomChar()));
        });
    }

    function pickWinners(count) {
        const shuffled = shuffleInPlace([...state.participants]);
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

    async function spinMachine(machine, winner, machineIndex) {
        const displayId = normalizeIdTo8(winner.id);
        const targetChars = displayId.split("");
        // 基础动画时长
        const baseDuration = Math.max(2000, state.spinDuration * 1000 - 3000); 

        const targetPositions = [];
        const overshootPositions = []; // 新增：过冲位置
        const durations = [];
        const delays = []; 
        const reboundDurations = [];

        const itemHeight = machine.mainReels[0] ? getReelItemHeight(machine.mainReels[0]) : MAIN_ITEM_HEIGHT;
        const lastReelExtraTime = Math.floor(Math.random() * 500);

        // 优化2：转盘归位的时间改为从第一个转盘开始到最后一个（跨机器连续）
        const REEL_DELAY_MS = 600;
        // 每台机器之间的间隔 = (单台机器转盘数 * 转盘间隔) + 额外缓冲
        const MACHINE_DELAY_MS = (REEL_COUNT * REEL_DELAY_MS) + 1000;
        
        const machineExtraTime = machineIndex * MACHINE_DELAY_MS;

        // 优化1：点击抽奖时卡顿 -> 将同步 DOM 生成改为异步
        const reelPromises = machine.mainReels.map(async (reel, reelIndex) => {
            // 让出主线程，防止 UI 卡顿
            await new Promise(resolve => setTimeout(resolve, 0));

            const container = reel.querySelector(".reel-container");
            const currentItem = container.lastElementChild;
            const startChar = currentItem ? currentItem.textContent : randomChar();
            const startCharIndex = CHAR_SET.indexOf(startChar);
            const safeStartIndex = startCharIndex >= 0 ? startCharIndex : Math.floor(Math.random() * CHAR_SET.length);

            const targetChar = targetChars[reelIndex] ?? "0";
            const targetCharIndex = CHAR_SET.indexOf(targetChar);
            const safeTargetIndex = targetCharIndex >= 0 ? targetCharIndex : 0;

            const currentCount = container.querySelectorAll(".reel-item").length;
            
            const reelExtraTime = reelIndex * REEL_DELAY_MS;
            let totalDuration = baseDuration + machineExtraTime + reelExtraTime;
            if (reelIndex === REEL_COUNT - 1) totalDuration += lastReelExtraTime;
            
            durations[reelIndex] = totalDuration;

            const speedFactor = 15; 
            const minSpinLength = Math.max(50, Math.floor(totalDuration / speedFactor));
            
            const LEN = CHAR_SET.length;
            const delta = (safeTargetIndex - safeStartIndex + LEN) % LEN;
            
            let spinLength = delta;
            while (spinLength < minSpinLength) {
                spinLength += LEN;
            }

            const fragment = document.createDocumentFragment();

            // 1. 生成到达目标字符的序列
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

            // 2. 新增：生成回弹（过冲）所需的额外字符
            const reboundCount = 2; // 冲过 2 个位
            for (let k = 1; k <= reboundCount + 2; k++) { // 多预留一点 buffer
                const div = document.createElement("div");
                div.className = "reel-item reel-extra";
                const charIndex = (safeTargetIndex + k) % LEN; // 接在 target 后面
                div.textContent = CHAR_SET[charIndex];
                fragment.appendChild(div);
            }

            // --- 关键修改：在准备好 DOM 之后，再停止空闲动画并开始 JS 动画 ---
            const reelDiv = reel.querySelector(".reel") || reel;
            reelDiv.classList.remove("idle-mode");
            void reelDiv.offsetHeight; // 强制重绘

            container.appendChild(fragment);

            // 最终停止位置（对应 target 字符）
            const finalPos = -((currentCount + spinLength - 1) * itemHeight);
            targetPositions[reelIndex] = finalPos;
            
            // 过冲位置
            let visualReboundDistance = 0.2 + Math.random() * 0.5;
            if (Math.random() > 0.5) {
                visualReboundDistance = -visualReboundDistance;
            }
            overshootPositions[reelIndex] = finalPos - (visualReboundDistance * itemHeight);
            
            delays[reelIndex] = 50; 
            
            reboundDurations[reelIndex] = 100 + Math.floor(Math.random() * 300);
        });

        await Promise.all(reelPromises);

        // 计算所有转盘停止滚动的最晚时间（过冲阶段结束）
        // 以确保回弹动画统一开始
        let maxOvershootEndTime = 0;
        durations.forEach((d, i) => {
            const t = delays[i] + d;
            if (t > maxOvershootEndTime) maxOvershootEndTime = t;
        });

        // 统一的回弹开始时间
        const bounceStartTime = maxOvershootEndTime + 30; 

        let maxEndTime = 0;

        machine.mainReels.forEach((reel, reelIndex) => {
            reel.offsetHeight; // 触发重绘
            
            // 阶段1：减速滚动到过冲位置（模拟摩擦力减速）
            window.setTimeout(() => {
                // 优化曲线：使用 cubic-bezier(0.12, 0.8, 0.3, 1) 让刹车过程更绵长平滑
                reel.style.transition = `transform ${durations[reelIndex]}ms cubic-bezier(0.12, 0.8, 0.3, 1)`;
                reel.style.transform = `translateY(${overshootPositions[reelIndex]}px)`;
            }, delays[reelIndex]);

            // 阶段2：回弹到最终位置 (所有转盘统一时间开始)
            window.setTimeout(() => {
                // 极慢速回弹，保持平滑
                reel.style.transition = `transform ${reboundDurations[reelIndex]}ms cubic-bezier(0.2, 0.9, 0.05, 1)`;
                reel.style.transform = `translateY(${targetPositions[reelIndex]}px)`;
            }, bounceStartTime);

            // 计算该转盘动画总结束时间
            const thisEndTime = bounceStartTime + reboundDurations[reelIndex];
            if (thisEndTime > maxEndTime) maxEndTime = thisEndTime;
        });

        return new Promise((resolve) => window.setTimeout(resolve, maxEndTime + 200));
    }

    function cleanupMachine(machine, winner) {
        if (!machine || !machine.mainReels) return;
        const targetChars = winner ? normalizeIdTo8(winner.id).split("") : null;
        machine.mainReels.forEach((reel, reelIndex) => {
            const container = reel.querySelector(".reel-container");
            if (!container) return;
            
            // 恢复待机动画时，我们需要重新填充一长串随机字符
            // 否则如果只剩一个字符，CSS动画滚动起来会看到空白或者不连贯
            // 同时要把中奖字符放在最上面（或者说动画的起始位置）
            
            const firstChar = (targetChars ? targetChars[reelIndex] : "") || "0";
            
            // 使用 fillReelStrip 重新填充，它会生成 MAIN_REPEAT 个随机字符
            // 并把第一个字符设置为 firstChar
            // 这样待机动画（translateY 0 -> -50%）就能正常循环滚动了
            
            container.innerHTML = "";
            for (let i = 0; i < MAIN_REPEAT; i++) {
                const div = document.createElement("div");
                div.className = "reel-item";
                div.textContent = randomChar();
                container.appendChild(div);
            }
            if (container.firstChild) {
                container.firstChild.textContent = firstChar;
            }

            // 重置 transform
            reel.style.transition = "none";
            reel.style.transform = "translateY(0)";
            
            // 恢复空闲动画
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
        // div.appendChild(span);
        
        contentContainer.prepend(div);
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
        
        // 根据人数设置 grid 样式
        // 1人：单卡片全宽
        // 2-3人：一行2/3个
        // 4-5人：两行
        // 这里的样式由 CSS Grid 或 Flex 配合类名控制，这里简化处理，直接加卡片
        // 动态添加 grid 类名以便 CSS 适配
        const count = winners.length;
        bodyEl.className = "popup-body";
        if (count === 1) bodyEl.classList.add("layout-1");
        else if (count === 2) bodyEl.classList.add("layout-2");
        else if (count === 3) bodyEl.classList.add("layout-3");
        else if (count === 4) bodyEl.classList.add("layout-4");
        else if (count >= 5) bodyEl.classList.add("layout-5");

        winners.forEach(w => {
            const card = document.createElement("div");
            card.className = "winner-card-new";
            
            const nameDiv = document.createElement("div");
            nameDiv.className = "winner-name-new";
            nameDiv.textContent = w.name;
            
            const idDiv = document.createElement("div");
            idDiv.className = "winner-id-new";
            idDiv.textContent = w.id;
            
            card.appendChild(nameDiv);
            card.appendChild(idDiv);
            bodyEl.appendChild(card);
        });
        
        container.classList.remove("hidden");
        // document.body.classList.add("grayscale-bg"); // 移除背景去色
        
        triggerConfetti(prizeName);
    }

    function hideModal() {
        const popup = document.getElementById("lottery-popup");
        if (popup) popup.classList.add("hidden");
        // document.body.classList.remove("grayscale-bg"); // 移除背景去色
    }

    async function startDraw() {
        if (state.isSpinning) return;
        const prize = getCurrentPrize();
        if (!prize || prize.count <= 0) return;
        if (state.participants.length === 0) return;

        let count = state.machineCount;
        count = Math.min(count, prize.count, state.participants.length);
        if (count <= 0) return;

        if (count !== state.machines.length) {
            state.machineCount = count;
            machineCountInput.value = String(count);
            renderMachines(count);
        }

        // 停止空闲动画
        state.machines.forEach(m => {
            m.mainReels.forEach(reel => {
                const reelDiv = reel.querySelector(".reel") || reel;
                reelDiv.classList.remove("idle-mode");
                // 强制重绘以确保动画移除生效
                void reelDiv.offsetHeight;
            });
        });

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
        await Promise.all(winners.map((w, idx) => spinMachine(state.machines[idx], w, idx)));

        // 停止转盘音效，播放中奖音效
        audioController.stopSpin();
        audioController.playWin();

        // 抽奖结束后的数据处理
        if (!state.allowRepeatWinner) {
            const winnerIds = new Set(winners.map((w) => w.id));
            state.participants = state.participants.filter((p) => !winnerIds.has(p.id));
        }
        prize.count -= winners.length;

        // 更新状态并保存
        winners.forEach((w) => {
            state.winners.push({ 
                winner: w, 
                prizeName: prize.name,
                prizeId: prize.id // 新增：保存 ID 以便更精确地恢复
            }); 
            addWinnerToUI(w, prize.name, true);
        });
        saveState();   // 保存 prizes
        saveWinners(); // 保存 winners

        showWinnersModal(winners, prize.name);
        
        // 清理 DOM 防止膨胀，同时保留最终中奖数字
        state.machines.forEach((m, idx) => cleanupMachine(m, winners[idx]));

        state.isSpinning = false;
        updateStatus();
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
            state.currentPrizeIndex = Number(e.target.value);
            updateStatus();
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
            clearWinnersBtn.addEventListener("click", () => {
                if (confirm("确认清空中奖名单？此操作不可恢复。")) {
                    state.winners = [];
                    localStorage.removeItem(STORAGE_KEY_WINNERS);
                    winnersList.innerHTML = "";
                    alert("已清空中奖名单");
                }
            });
        }

        machineCountInput.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 1, 5, state.machineCount);
            e.target.value = String(next);
            state.machineCount = next;
            if (!state.isSpinning) renderMachines(next);
        });

        spinDurationInput.addEventListener("change", (e) => {
            const next = clampInt(e.target.value, 2, 20, state.spinDuration);
            e.target.value = String(next);
            state.spinDuration = next;
        });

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
                const data = new Uint8Array(evt.target.result);
                const workbook = XLSX.read(data, { type: "array" });
                const sheetName = workbook.SheetNames[0];
                const worksheet = workbook.Sheets[sheetName];
                const jsonData = XLSX.utils.sheet_to_json(worksheet);

                const parsed = jsonData
                    .map((row) => ({
                        id: String(row["工号"] ?? row["ID"] ?? row["id"] ?? "").trim(),
                        name: String(row["姓名"] ?? row["Name"] ?? row["name"] ?? "").trim(),
                    }))
                    .filter((p) => p.id && p.name);

                const seen = new Set();
                state.participants = parsed.filter((p) => {
                    if (seen.has(p.id)) return false;
                    seen.add(p.id);
                    return true;
                });

                applyNoRepeatFilter();
                window.alert(`成功导入 ${state.participants.length} 人！`);
                resetMainReels();
                updateStatus();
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
                participants: state.participants,
                settings: {
                    machineCount: state.machineCount,
                    spinDuration: state.spinDuration,
                    photoWallEnabled: !!state.photoWallEnabled,
                    photoWallCols: state.photoWallCols,
                    photoWallWidth: state.photoWallWidth,
                    allowRepeatWinner: !!state.allowRepeatWinner,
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
                        prizes = data.prizes;
                        state.winners = data.winners;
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
                            saveSettings();
                            setupPhotoWalls();
                        }
                        
                        applyNoRepeatFilter();

                        // 保存到本地
                        saveState();
                        saveWinners();

                        // 刷新 UI
                        renderWinnersUI();
                        initPrizeSelector();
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
            startDraw();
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
        
        let currentPage = 0; // 0: 抽奖页, 1: 中奖名单页
        let isScrolling = false;
        let lastTime = 0;
        const scrollDelay = 600; // 页面切换冷却时间
        const TRANS_DEFAULT_MS = 300;
        const TRANS_PHOTO_MS = 900; // 开启照片墙时，从中奖名单返回抽奖页的过渡时间加长
        let lastScrollTransitionMs = TRANS_DEFAULT_MS;
        
        // Parallax Elements
        const drawEl = document.querySelector("#page-draw .container");
        const winnersEl = document.querySelector("#page-winners .container");

        function updateParallax() {
            // 简单的视差效果：非当前页的内容稍微偏移
            const leftWall = document.getElementById("photo-wall");
            const rightWall = document.getElementById("photo-wall-right");

            if (currentPage === 0) {
                if(drawEl) drawEl.style.transform = 'translateY(0)';
                if(winnersEl) winnersEl.style.transform = 'translateY(30vh)'; // 下一页内容下沉
                
                // 显示照片墙
                if(leftWall) leftWall.classList.remove("hidden-left");
                if(rightWall) rightWall.classList.remove("hidden-right");
                
                // 恢复动画 - 延迟执行，避免与侧边栏滑入动画冲突导致卡顿
                const resumeDelay = Math.max(lastScrollTransitionMs, 600);
                setTimeout(() => {
                    if (currentPage === 0) {
                        togglePhotoWallAnimations(true);
                    }
                }, resumeDelay);
            } else {
                if(drawEl) drawEl.style.transform = 'translateY(-30vh)'; // 上一页内容上浮
                if(winnersEl) winnersEl.style.transform = 'translateY(0)';
                
                // 隐藏照片墙
                if(leftWall) leftWall.classList.add("hidden-left");
                if(rightWall) rightWall.classList.add("hidden-right");
                
                // 延迟暂停动画，等待过渡完成
                const pauseDelay = Math.max(lastScrollTransitionMs, 600);
                setTimeout(() => {
                    if (currentPage === 1) {
                        togglePhotoWallAnimations(false);
                    }
                }, pauseDelay);
            }
        }

        function scrollToPage(index) {
            if (index < 0) index = 0;
            if (index > 1) index = 1;
            
            const prev = currentPage;
            currentPage = index;

            // 根据场景动态设置滚动过渡时长
            // 当从中奖名单页返回抽奖页，且启用照片墙时，延长过渡时间
            const needLongTransition = (prev === 1 && index === 0 && !!state.photoWallEnabled);
            lastScrollTransitionMs = needLongTransition ? TRANS_PHOTO_MS : TRANS_DEFAULT_MS;
            scrollContainer.style.transition = `transform ${lastScrollTransitionMs}ms ease-in-out`;
            document.documentElement.style.setProperty("--photo-wall-slide-duration", `${Math.max(500, lastScrollTransitionMs)}ms`);

            scrollContainer.style.transform = `translateY(-${index * 100}vh)`;
            
            updateParallax();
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
                // 检查是否在中奖名单内部滚动
                const list = document.getElementById('winners-list');
                if (list) {
                    // 向上滚动
                    if (e.deltaY < 0) {
                        if (list.scrollTop > 0) return; // 列表还没到顶，允许列表滚动，不切页
                        // 列表到顶了，切换到上一页
                        scrollToPage(0);
                        lastTime = now;
                    } 
                    // 向下滚动
                    else if (e.deltaY > 0) {
                        // 如果列表还没到底，允许列表滚动
                        // 如果到底了，也没有下一页了，不做操作
                        return;
                    }
                } else {
                    // 没有列表元素，直接切页逻辑
                    if (e.deltaY < 0) {
                         scrollToPage(0);
                         lastTime = now;
                    }
                }
            } else {
                // Page 0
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
                }
            } else if (e.key === 'ArrowUp') {
                if (currentPage === 1) {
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

            if (diff < 0) { // 上滑 -> 下一页
                if (currentPage === 0) scrollToPage(1);
            } else { // 下滑 -> 上一页
                // 这里也应该检查 winners-list 的 scrollTop，但触摸判断比较复杂
                // 简单起见，如果在 Page 1 且 winners-list 到顶，则切页
                if (currentPage === 1) {
                    const list = document.getElementById('winners-list');
                    if (list && list.scrollTop > 0) return; 
                    scrollToPage(0);
                }
            }
        }, { passive: true });
    }

    async function init() {
        state.machineCount = clampInt(machineCountInput.value, 1, 5, 3);
        machineCountInput.value = String(state.machineCount);
        state.spinDuration = clampInt(spinDurationInput.value, 2, 20, 5);
        spinDurationInput.value = String(state.spinDuration);
        loadSettings();
        if (photoWallToggle) photoWallToggle.checked = !!state.photoWallEnabled;
        
        // 初始化音效开关 UI
        if (soundLeverToggle) soundLeverToggle.checked = !!state.soundEnabled.lever;
        if (soundSpinToggle) soundSpinToggle.checked = !!state.soundEnabled.spin;
        if (soundWinToggle) soundWinToggle.checked = !!state.soundEnabled.win;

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
        setupSidebar();
        setupEvents();
        setupScrollController();
        updateStatus();

        try {
            await loadPrizeConfig();
            // 加载完奖项配置后再次更新状态
            initPrizeSelector();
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

    // 全局错误捕获
    window.addEventListener('error', (event) => {
        console.error('Global Error:', event.error);
    });

    init();
})();
