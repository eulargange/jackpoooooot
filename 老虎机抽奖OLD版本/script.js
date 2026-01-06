// 状态管理
let currentPrizeIndex = 0;
let remainingParticipants = []; // 将从 Excel 加载
let isSpinning = false;
const REEL_REPEAT = 30; // 列表重复次数
const ITEM_HEIGHT = 120; // 对应CSS中的 .reel-item height
const REEL_COUNT = 8; // 8个卷轴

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

// 获取所有卷轴元素
const reels = [];
for(let i=1; i<=REEL_COUNT; i++) {
    reels.push(document.getElementById(`reel-${i}`));
}

// 初始化
function init() {
    initPrizeSelector();
    updatePrizeInfo();
    renderReels(true); // 初始渲染（显示0或?）
    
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
        if (jsonData.length > 0 && (!jsonData[0].hasOwnProperty('工号') && !jsonData[0].hasOwnProperty('姓名'))) {
             // 尝试简单的列映射，如果没有表头，假设 A=工号, B=姓名
             // 但 XLSX.utils.sheet_to_json 默认把第一行当表头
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
        renderReels(true);
    };
    reader.readAsArrayBuffer(file);
}


// 渲染卷轴
// reset: 是否重置
function renderReels(reset = false) {
    // 卷轴内容：
    // 我们不再显示名字，而是显示字符（0-9, A-Z）
    // 为了效果，我们生成一个随机字符序列
    
    const charSet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    
    reels.forEach((reel, index) => {
        const container = reel.querySelector('.reel-container');
        container.innerHTML = '';
        
        // 生成长条带
        // 初始状态显示 '?' 或 '0'
        // 滚动时显示随机字符
        
        // 构造列表: [当前显示] + [随机字符 * N] + [最终目标] + [缓冲]
        // 但 renderReels 主要是初始化或重置用，我们填充随机字符即可
        
        let content = "";
        for (let i = 0; i < REEL_REPEAT; i++) {
            // 随机生成
            const randomChar = charSet.charAt(Math.floor(Math.random() * charSet.length));
            const div = document.createElement('div');
            div.className = 'reel-item';
            div.textContent = randomChar;
            container.appendChild(div);
        }
        
        // 确保最后一个元素是初始显示字符（比如 '0' 或 '?'）
        // 但由于我们是 transform translateY 向上移动，所以最上面的元素是最先显示的？
        // 不，通常 translateY(0) 显示的是顶部的元素。
        // 如果我们想让它看起来在滚动，我们通常初始显示第一个。
        
        if (reset) {
            reel.style.transition = 'none';
            reel.style.transform = 'translateY(0)';
            // 设置第一个元素为特定字符（如 '?' 或 '0'）
            container.firstChild.textContent = '?';
        }
    });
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

    startSpin();
}

// 开始抽奖逻辑
function startSpin() {
    isSpinning = true;
    actionBtn.disabled = true;
    actionBtn.textContent = "抽奖中...";

    // 1. 确定中奖者
    const winnerIndex = Math.floor(Math.random() * remainingParticipants.length);
    const winner = remainingParticipants[winnerIndex];
    
    // 处理 ID，确保它是 8 位，不足补空格或居中
    // 假设右对齐？或者居中？
    // 如果 ID 是 "1001"，8位显示可能是 "00001001" 或 "  1001  "
    // 通常工号是固定的。如果没有8位，我们用空格填充，或者循环填充？
    // 让我们用空格补齐到 8 位，居中显示
    let displayId = winner.id;
    if (displayId.length < 8) {
        // 居中补齐
        const pad = 8 - displayId.length;
        const left = Math.floor(pad / 2);
        const right = pad - left;
        displayId = ' '.repeat(left) + displayId + ' '.repeat(right);
    } else if (displayId.length > 8) {
        // 截断
        displayId = displayId.substring(0, 8);
    }
    
    // 将 displayId 拆分为字符数组
    const targetChars = displayId.split('');

    // 2. 准备卷轴动画
    const charSet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const targetPositions = [];
    
    reels.forEach((reel, index) => {
        const container = reel.querySelector('.reel-container');
        // 为了保证动画流畅，我们需要追加内容，而不是替换
        // 现在的 container 里已经有 REEL_REPEAT 个元素了
        // 我们在后面追加新的元素： [随机 * 10] + [目标字符]
        
        const currentItems = container.querySelectorAll('.reel-item');
        const currentCount = currentItems.length;
        
        // 追加 20 个随机字符
        const fragment = document.createDocumentFragment();
        const spinLength = 20 + index * 5; // 每个卷轴转的圈数不一样，产生错落感
        
        for(let i=0; i<spinLength; i++) {
            const div = document.createElement('div');
            div.className = 'reel-item';
            div.textContent = charSet.charAt(Math.floor(Math.random() * charSet.length));
            fragment.appendChild(div);
        }
        
        // 追加目标字符
        const targetDiv = document.createElement('div');
        targetDiv.className = 'reel-item';
        targetDiv.textContent = targetChars[index] || ' '; // 防止越界
        targetDiv.style.color = "#d32f2f"; // 目标字符高亮
        fragment.appendChild(targetDiv);
        
        container.appendChild(fragment);
        
        // 计算目标位置
        // 目标是最后一个元素 (currentCount + spinLength)
        // translateY = - (targetIndex * ITEM_HEIGHT)
        const targetIndex = currentCount + spinLength;
        const translateY = - (targetIndex * ITEM_HEIGHT);
        
        targetPositions.push(translateY);
    });

    // 3. 执行动画
    reels.forEach((reel, index) => {
        // 延迟启动
        const delay = index * 300; 
        const duration = 2000 + (index * 500); // 持续时间
        
        // 先强制重绘确保内容已添加
        reel.offsetHeight; 
        
        setTimeout(() => {
            reel.style.transition = `transform ${duration}ms cubic-bezier(0.15, 0.9, 0.25, 1)`;
            reel.style.transform = `translateY(${targetPositions[index]}px)`;
        }, delay);
    });

    // 4. 动画结束后处理
    const maxDuration = 2000 + (7 * 500) + (7 * 300); // 估算最大时间
    
    setTimeout(() => {
        showWinner(winner, winnerIndex);
    }, maxDuration + 500);
}

function showWinner(winner, originalIndex) {
    isSpinning = false;
    
    // 显示弹窗
    modalWinner.innerHTML = `<div style="font-size: 0.6em; color:#666; margin-bottom:10px;">${winner.id}</div>${winner.name}`;
    modalPrize.textContent = prizes[currentPrizeIndex].name;
    modal.classList.remove('hidden');
    
    // 逻辑更新
    const prize = prizes[currentPrizeIndex];
    prize.count--;
    
    // 从名单中移除
    remainingParticipants.splice(originalIndex, 1);
    
    // 添加到中奖列表
    addWinnerToUI(winner, prize.name);
    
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
    // 重置逻辑：
    // 动画结束后，卷轴停在很远的地方。
    // 为了下一轮，我们需要重置 DOM 和 transform。
    // 简单粗暴：清空并重新生成初始状态。
    renderReels(true);
    checkButtonStatus();
}

// 启动
init();
