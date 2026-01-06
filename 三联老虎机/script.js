// 状态管理
let currentPrizeIndex = 0;
let remainingParticipants = []; // 将从 Excel 加载
let isSpinning = false;
const REEL_REPEAT = 30; // 列表重复次数
const ITEM_HEIGHT = 80; // 对应CSS中的 .reel-item height
const REEL_COUNT = 8; // 8个卷轴

// 配置参数（默认值）
let spinDuration = 5; // 秒
let batchCount = 1; // 批量抽奖个数

// DOM 元素
const prizeSelector = document.getElementById('prize-selector');
const prizeCountInfo = document.querySelector('#prize-count-info span');
const actionBtn = document.getElementById('action-btn');
const excelInput = document.getElementById('excel-upload');
const fileNameDisplay = document.getElementById('file-name');
const winnersList = document.getElementById('winners-list');
const modal = document.getElementById('modal');
const closeModalBtn = document.querySelector('.close-btn');
const modalWinner = document.getElementById('modal-winner');
const modalPrize = document.getElementById('modal-prize');
const slotMachineContainer = document.getElementById('slot-machine-container');

// 侧边栏元素
const sidebarToggle = document.getElementById('sidebar-toggle');
const sidebar = document.getElementById('sidebar');
const sidebarClose = document.getElementById('sidebar-close');
const durationInput = document.getElementById('spin-duration');
const batchInput = document.getElementById('batch-count');

let activeReelRows = [];

// 初始化
function init() {
    initPrizeSelector();
    updatePrizeInfo();
    createSlotMachineRows(1);
    
    // 事件监听
    actionBtn.addEventListener('click', handleAction);
    prizeSelector.addEventListener('change', (e) => {
        currentPrizeIndex = parseInt(e.target.value);
        updatePrizeInfo();
    });
    closeModalBtn.addEventListener('click', () => {
        hideModal();
        resetMachine(); 
    });
    excelInput.addEventListener('change', handleFileUpload);

    // 侧边栏监听
    sidebarToggle.addEventListener('click', () => {
        sidebar.classList.add('open');
    });
    sidebarClose.addEventListener('click', () => {
        sidebar.classList.remove('open');
    });

    // 配置变更监听
    durationInput.addEventListener('change', (e) => {
        spinDuration = Math.max(2, parseInt(e.target.value) || 5);
    });
    batchInput.addEventListener('change', (e) => {
        const newVal = Math.max(1, Math.min(5, parseInt(e.target.value) || 1));
        batchCount = newVal;
        e.target.value = newVal;
        if (!isSpinning) {
            createSlotMachineRows(batchCount);
        }
    });
}

function createSlotMachineRows(count) {
    slotMachineContainer.innerHTML = '';
    slotMachineContainer.className = `rows-${count}`;
    activeReelRows = [];

    for (let rowIndex = 0; rowIndex < count; rowIndex++) {
        const rowDiv = document.createElement('div');
        rowDiv.className = 'slot-machine-row';

        const frameDiv = document.createElement('div');
        frameDiv.className = 'reel-frame';

        const rowReels = [];
        for (let reelIndex = 0; reelIndex < REEL_COUNT; reelIndex++) {
            const reelWindow = document.createElement('div');
            reelWindow.className = 'reel-window';

            const reel = document.createElement('div');
            reel.className = 'reel';

            const reelContainer = document.createElement('div');
            reelContainer.className = 'reel-container';

            reel.appendChild(reelContainer);
            reelWindow.appendChild(reel);
            frameDiv.appendChild(reelWindow);

            rowReels.push(reel);
        }

        rowDiv.appendChild(frameDiv);
        slotMachineContainer.appendChild(rowDiv);
        activeReelRows.push(rowReels);
    }

    renderAllReels(true);
}

function renderAllReels(reset = false) {
    const charSet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

    activeReelRows.forEach((rowReels) => {
        rowReels.forEach((reel) => {
            const container = reel.querySelector('.reel-container');
            container.innerHTML = '';

            for (let i = 0; i < REEL_REPEAT; i++) {
                const randomChar = charSet.charAt(Math.floor(Math.random() * charSet.length));
                const div = document.createElement('div');
                div.className = 'reel-item';
                div.textContent = randomChar;
                container.appendChild(div);
            }

            if (reset) {
                reel.style.transition = 'none';
                reel.style.transform = 'translateY(0)';
                if (container.firstChild) container.firstChild.textContent = '?';
            }
        });
    });
}

// 初始化奖品选择器
function initPrizeSelector() {
    prizeSelector.innerHTML = '';
    prizes.forEach((prize, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = prize.name;
        prizeSelector.appendChild(option);
    });
}

// 更新奖品信息
function updatePrizeInfo() {
    const prize = prizes[currentPrizeIndex];
    prizeCountInfo.textContent = prize.count;
    checkButtonStatus();
}

function checkButtonStatus() {
    const prize = prizes[currentPrizeIndex];
    if (remainingParticipants.length === 0) {
        actionBtn.disabled = true;
        actionBtn.textContent = "请先导入名单";
        return;
    }
    
    if (prize.count <= 0) {
        actionBtn.disabled = true;
        actionBtn.textContent = "本轮结束";
    } else {
        actionBtn.disabled = false;
        actionBtn.textContent = "开始抽奖";
    }
}

// 处理文件上传
function handleFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    fileNameDisplay.textContent = file.name;
    
    const reader = new FileReader();
    reader.onload = function(e) {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, {type: 'array'});
        
        // 假设数据在第一个 Sheet
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        
        // 解析 JSON
        const jsonData = XLSX.utils.sheet_to_json(worksheet);
        
        // 验证数据格式，期望包含 "工号" 和 "姓名"
        if (
            jsonData.length > 0 &&
            (!Object.prototype.hasOwnProperty.call(jsonData[0], '工号') || !Object.prototype.hasOwnProperty.call(jsonData[0], '姓名'))
        ) {
            alert("Excel 格式警告：未找到'工号'或'姓名'列。请确保表头正确。");
        }
        
        // 转换数据结构
        remainingParticipants = jsonData.map(row => ({
            id: String(row['工号'] || row['ID'] || row['id'] || '00000000').trim(),
            name: String(row['姓名'] || row['Name'] || row['name'] || '未知').trim()
        })).filter(p => p.id && p.name); // 过滤无效行
        
        alert(`成功导入 ${remainingParticipants.length} 人！`);
        checkButtonStatus();
        
        // 重置机器显示
        createSlotMachineRows(batchCount);
    };
    reader.readAsArrayBuffer(file);
}


// 处理按钮点击
function handleAction() {
    if (isSpinning) return;
    
    const prize = prizes[currentPrizeIndex];
    if (prize.count <= 0) {
        alert("该奖项已抽完！");
        return;
    }
    if (remainingParticipants.length === 0) {
        alert("请先导入人员名单！");
        return;
    }

    // 检查批量数量是否超过剩余名额或剩余人数
    let actualBatchCount = batchCount;
    if (actualBatchCount > prize.count) {
        actualBatchCount = prize.count;
        alert(`当前奖项剩余名额不足 ${batchCount} 个，将只抽取 ${actualBatchCount} 个。`);
    }
    if (actualBatchCount > remainingParticipants.length) {
        actualBatchCount = remainingParticipants.length;
    }

    if (actualBatchCount !== activeReelRows.length) {
        createSlotMachineRows(actualBatchCount);
    }

    startSpin(actualBatchCount);
}

// 开始抽奖逻辑
function startSpin(count) {
    isSpinning = true;
    actionBtn.disabled = true;
    actionBtn.textContent = "抽奖中...";

    // 1. 抽取 N 个中奖者
    const winners = [];
    const tempParticipants = [...remainingParticipants]; // 临时池，避免重复
    
    for (let i = 0; i < count; i++) {
        if (tempParticipants.length === 0) break;
        const randomIndex = Math.floor(Math.random() * tempParticipants.length);
        winners.push(tempParticipants[randomIndex]);
        tempParticipants.splice(randomIndex, 1); // 临时移除，防止同一轮重复
    }

    const charSet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const baseDuration = spinDuration * 1000;

    activeReelRows.forEach((rowReels, rowIndex) => {
        const winner = winners[rowIndex];
        if (!winner) return;

        let displayId = winner.id;
        if (displayId.length < 8) {
            const pad = 8 - displayId.length;
            const left = Math.floor(pad / 2);
            const right = pad - left;
            displayId = ' '.repeat(left) + displayId + ' '.repeat(right);
        } else if (displayId.length > 8) {
            displayId = displayId.substring(0, 8);
        }

        const targetChars = displayId.split('');
        const targetPositions = [];

        rowReels.forEach((reel, reelIndex) => {
            const container = reel.querySelector('.reel-container');
            const currentCount = container.querySelectorAll('.reel-item').length;

            const fragment = document.createDocumentFragment();
            const spinLength = 10 * spinDuration + reelIndex * 5 + rowIndex * 3;

            for (let i = 0; i < spinLength; i++) {
                const div = document.createElement('div');
                div.className = 'reel-item';
                div.textContent = charSet.charAt(Math.floor(Math.random() * charSet.length));
                fragment.appendChild(div);
            }

            const targetDiv = document.createElement('div');
            targetDiv.className = 'reel-item';
            targetDiv.textContent = targetChars[reelIndex] || ' ';
            targetDiv.style.color = '#d32f2f';
            fragment.appendChild(targetDiv);

            container.appendChild(fragment);

            const targetIndex = currentCount + spinLength;
            targetPositions[reelIndex] = -(targetIndex * ITEM_HEIGHT);
        });

        rowReels.forEach((reel, reelIndex) => {
            const delay = reelIndex * 150 + rowIndex * 100;
            const duration = baseDuration + reelIndex * 200;

            reel.offsetHeight;
            setTimeout(() => {
                reel.style.transition = `transform ${duration}ms cubic-bezier(0.15, 0.9, 0.25, 1)`;
                reel.style.transform = `translateY(${targetPositions[reelIndex]}px)`;
            }, delay);
        });
    });

    // 5. 动画结束后处理
    const maxDelay = 7 * 150 + (count - 1) * 100;
    const maxDuration = baseDuration + 7 * 200;
    
    setTimeout(() => {
        showWinners(winners);
    }, maxDelay + maxDuration + 300);
}

function showWinners(winners) {
    isSpinning = false;
    
    // 逻辑更新：从正式名单中移除所有中奖者
    winners.forEach(winner => {
        const index = remainingParticipants.findIndex(p => p.id === winner.id);
        if (index > -1) {
            remainingParticipants.splice(index, 1);
        }
    });

    const prize = prizes[currentPrizeIndex];
    prize.count -= winners.length;

    // 弹窗显示
    if (winners.length === 1) {
        // 单人展示
        const winner = winners[0];
        modalWinner.innerHTML = `<div style="font-size: 0.6em; color:#666; margin-bottom:10px;">${winner.id}</div>${winner.name}`;
    } else {
        // 多人展示
        let html = `<div style="display:flex; flex-wrap:wrap; justify-content:center; gap:10px; max-height: 300px; overflow-y:auto;">`;
        winners.forEach(w => {
            html += `<div style="background:#fff; padding:10px; border-radius:5px; border:1px solid #ddd; width:120px;">
                        <div style="font-size:0.8em; color:#666;">${w.id}</div>
                        <div style="font-weight:bold;">${w.name}</div>
                     </div>`;
        });
        html += `</div>`;
        modalWinner.innerHTML = html;
    }
    
    modalPrize.textContent = `${prize.name} (${winners.length}人)`;
    modal.classList.remove('hidden');
    
    // 添加到列表
    winners.forEach(winner => {
        addWinnerToUI(winner, prize.name);
    });
    
    updatePrizeInfo();
}

function addWinnerToUI(winner, prizeName) {
    const div = document.createElement('div');
    div.className = 'winner-card';
    div.innerHTML = `<b>${winner.name}</b> <small>(${winner.id})</small> <span class="badge">${prizeName}</span>`;
    winnersList.prepend(div);
}

function hideModal() {
    modal.classList.add('hidden');
}

function resetMachine() {
    renderAllReels(true);
    checkButtonStatus();
}

// 启动
init();
