(function () {
    const REEL_COUNT = 8;
    const MAIN_REPEAT = 36;
    const MAIN_ITEM_HEIGHT = 120;
    const CHAR_SET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

    const sidebarToggle = document.getElementById("sidebar-toggle");
    const sidebar = document.getElementById("sidebar");
    const sidebarClose = document.getElementById("sidebar-close");

    const excelInput = document.getElementById("excel-upload");
    const fileNameDisplay = document.getElementById("file-name");
    const prizeSelector = document.getElementById("prize-selector");
    const machineCountInput = document.getElementById("machine-count");
    const spinDurationInput = document.getElementById("spin-duration");
    const sidebarPrizeLeft = document.getElementById("sidebar-prize-left");

    const currentPrizeName = document.getElementById("current-prize-name");
    const prizeCountInfo = document.getElementById("prize-count-info");
    const poolCountInfo = document.getElementById("pool-count-info");

    const machinesContainer = document.getElementById("machines-container");
    const actionBtn = document.getElementById("action-btn");
    const winnersList = document.getElementById("winners-list");

    const modal = document.getElementById("modal");
    const closeModalBtn = document.querySelector(".close-btn");
    const modalWinner = document.getElementById("modal-winner");
    const modalPrize = document.getElementById("modal-prize");

    const state = {
        currentPrizeIndex: 0,
        participants: [],
        isSpinning: false,
        machineCount: 3,
        spinDuration: 5,
        machines: [],
    };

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

    function normalizeIdTo8(id) {
        const upper = String(id ?? "").trim().toUpperCase();
        if (upper.length >= 8) return upper.slice(0, 8);
        return upper.padStart(8, "0");
    }

    async function loadPrizeConfig() {
        const res = await fetch(`./prizes.json?v=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`prizes.json 加载失败：${res.status}`);
        const data = await res.json();
        if (!Array.isArray(data)) throw new Error("prizes.json 必须是数组");
        const parsed = data
            .map((p, idx) => ({
                id: Number.isFinite(Number(p?.id)) ? Number(p.id) : idx + 1,
                name: String(p?.name ?? "").trim(),
                count: Number.isFinite(Number(p?.count)) ? Number(p.count) : 0,
            }))
            .filter((p) => p.name);
        if (parsed.length === 0) throw new Error("prizes.json 未配置任何奖项");
        prizes = parsed;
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

    function updateStatus() {
        const prize = getCurrentPrize();
        currentPrizeName.textContent = prize?.name ?? "-";
        if (prizeCountInfo) prizeCountInfo.textContent = String(prize?.count ?? 0);
        sidebarPrizeLeft.textContent = String(prize?.count ?? 0);
        if (poolCountInfo) poolCountInfo.textContent = String(state.participants.length);
        updateButtonStatus();
    }

    function updateButtonStatus() {
        const prize = getCurrentPrize();
        if (state.participants.length === 0) {
            actionBtn.disabled = true;
            actionBtn.textContent = "请先导入名单";
            return;
        }
        if (!prize || prize.count <= 0) {
            actionBtn.disabled = true;
            actionBtn.textContent = "本轮结束";
            return;
        }
        actionBtn.disabled = false;
        actionBtn.textContent = "抽取";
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
        mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, "?"));
        return {
            root: rowEl,
            mainReels,
        };
    }

    function renderMachines(count) {
        machinesContainer.innerHTML = buildRowsHtml(count);
        const rowEls = Array.from(machinesContainer.querySelectorAll(".slot-row"));
        state.machines = rowEls.map((row) => initRow(row)); // 这里 state.machines 实际上存的是 rows
    }

    function resetMainReels() {
        state.machines.forEach((m) => {
            m.mainReels.forEach((reel) => fillReelStrip(reel, MAIN_REPEAT, "?"));
        });
    }

    function pickWinners(count) {
        const shuffled = shuffleInPlace([...state.participants]);
        return shuffled.slice(0, count);
    }

    function getReelItemHeight(reelEl) {
        const item = reelEl.querySelector(".reel-item");
        if (item) {
            const h = item.getBoundingClientRect().height;
            if (h && Number.isFinite(h)) return Math.round(h);
        }
        const win = reelEl.closest(".reel-window");
        if (win) {
            const h = win.clientHeight;
            if (h && Number.isFinite(h)) return Math.round(h);
        }
        return MAIN_ITEM_HEIGHT;
    }

    function spinMachine(machine, winner, machineIndex) {
        const displayId = normalizeIdTo8(winner.id);
        const targetChars = displayId.split("");
        const baseDuration = state.spinDuration * 1000;

        const targetPositions = [];
        const durations = [];
        const delays = [];

        const itemHeight = machine.mainReels[0] ? getReelItemHeight(machine.mainReels[0]) : MAIN_ITEM_HEIGHT;

        machine.mainReels.forEach((reel, reelIndex) => {
            const container = reel.querySelector(".reel-container");
            const currentCount = container.querySelectorAll(".reel-item").length;
            const fragment = document.createDocumentFragment();
            const spinLength = Math.max(18, state.spinDuration * 10) + reelIndex * 5 + machineIndex * 3;

            for (let i = 0; i < spinLength; i++) {
                const div = document.createElement("div");
                div.className = "reel-item";
                div.textContent = randomChar();
                fragment.appendChild(div);
            }

            const targetDiv = document.createElement("div");
            targetDiv.className = "reel-item reel-target";
            targetDiv.textContent = targetChars[reelIndex] ?? "0";
            fragment.appendChild(targetDiv);

            container.appendChild(fragment);

            const targetIndex = currentCount + spinLength;
            targetPositions[reelIndex] = -(targetIndex * itemHeight);

            delays[reelIndex] = reelIndex * 100 + machineIndex * 150;
            durations[reelIndex] = baseDuration + reelIndex * 150;
        });

        machine.mainReels.forEach((reel, reelIndex) => {
            reel.offsetHeight;
            window.setTimeout(() => {
                reel.style.transition = `transform ${durations[reelIndex]}ms cubic-bezier(0.18, 0.92, 0.22, 1)`;
                reel.style.transform = `translateY(${targetPositions[reelIndex]}px)`;
            }, delays[reelIndex]);
        });

        const totalTime = Math.max(...durations.map((d, i) => d + delays[i]));
        return new Promise((resolve) => window.setTimeout(resolve, totalTime + 300));
    }

    function addWinnerToUI(winner, prizeName) {
        const div = document.createElement("div");
        div.className = "winner-card";
        div.innerHTML = `<b>${winner.name}</b> <small>(${winner.id})</small> <span class="badge">${prizeName}</span>`;
        winnersList.prepend(div);
    }

    function showWinnersModal(winners, prizeName) {
        if (winners.length === 1) {
            const w = winners[0];
            modalWinner.innerHTML = `<div class="winner-id">${w.id}</div><div class="winner-name-text">${w.name}</div>`;
            modalPrize.textContent = prizeName;
        } else {
            const html = winners
                .map(
                    (w) =>
                        `<div class="winner-card" style="animation:none; margin:6px;">` +
                        `<div style="font-size:0.9rem; color:#666; margin-bottom:4px;">${w.id}</div>` +
                        `<div style="font-weight:900; font-size:1.2rem;">${w.name}</div>` +
                        `</div>`
                )
                .join("");
            modalWinner.innerHTML = `<div style="display:flex; flex-wrap:wrap; justify-content:center; max-height:320px; overflow:auto; padding:4px;">${html}</div>`;
            modalPrize.textContent = `${prizeName}（${winners.length}人）`;
        }
        modal.classList.remove("hidden");
    }

    function hideModal() {
        modal.classList.add("hidden");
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

        state.isSpinning = true;
        actionBtn.disabled = true;
        actionBtn.textContent = "抽奖中...";

        const winners = pickWinners(count);
        await Promise.all(winners.map((w, idx) => spinMachine(state.machines[idx], w, idx)));

        const winnerIds = new Set(winners.map((w) => w.id));
        state.participants = state.participants.filter((p) => !winnerIds.has(p.id));
        prize.count -= winners.length;

        winners.forEach((w) => addWinnerToUI(w, prize.name));
        showWinnersModal(winners, prize.name);

        state.isSpinning = false;
        updateStatus();
    }

    function setupSidebar() {
        sidebarToggle.addEventListener("click", () => sidebar.classList.add("open"));
        sidebarClose.addEventListener("click", () => sidebar.classList.remove("open"));
    }

    function setupEvents() {
        prizeSelector.addEventListener("change", (e) => {
            state.currentPrizeIndex = Number(e.target.value);
            updateStatus();
        });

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

                window.alert(`成功导入 ${state.participants.length} 人！`);
                resetMainReels();
                updateStatus();
            };
            reader.readAsArrayBuffer(file);
        });

        actionBtn.addEventListener("click", startDraw);
        closeModalBtn.addEventListener("click", () => {
            hideModal();
            resetMainReels();
            updateStatus();
        });
    }

    async function init() {
        state.machineCount = clampInt(machineCountInput.value, 1, 5, 3);
        machineCountInput.value = String(state.machineCount);
        state.spinDuration = clampInt(spinDurationInput.value, 2, 20, 5);
        spinDurationInput.value = String(state.spinDuration);

        try {
            await loadPrizeConfig();
        } catch (err) {
            window.alert(err instanceof Error ? err.message : "奖项配置加载失败");
        }

        initPrizeSelector();
        renderMachines(state.machineCount);
        setupSidebar();
        setupEvents();
        updateStatus();
    }

    init();
})();
