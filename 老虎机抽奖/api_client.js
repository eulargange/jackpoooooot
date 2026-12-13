(function (window) {
    'use strict';

    let syncTimer;
    let syncQueue = Promise.resolve();
    let stageQueue = Promise.resolve();

    async function request(path, method = 'GET', payload) {
        try {
            if (!['http:', 'https:'].includes(window.location.protocol)) return null;
            const options = { method, cache: 'no-store' };
            options.headers = { 'X-Control-Role': 'console', 'X-Console': window.ShowClient?.control || '' };
            if (window.ShowClient?.book) options.headers['X-Show-Session'] = window.ShowClient.book.session;
            if (payload !== undefined) {
                options.headers = { ...options.headers, 'Content-Type': 'application/json' };
                options.body = JSON.stringify(payload);
            }
            const response = await window.fetch('./api/' + path, options);
            return response.ok ? await response.json() : null;
        } catch {
            return null;
        }
    }

    function isObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function text(value) {
        return String(value ?? '').trim();
    }

    function integer(value, fallback) {
        if (typeof value === 'string' &&
            /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(value.trim())) {
            value = Number(value);
        }
        return Number.isFinite(value) ? Math.trunc(value) : fallback;
    }

    function sanitizePrizes(prizes) {
        return Array.isArray(prizes) ? prizes.map((prize, index) => normalizePrize(prize, index)) : [];
    }

    function normalizePrize(prize, index) {
        const groups = prize?.excludedGroups ?? prize?.blacklist;
        const excludedGroups = Array.isArray(groups)
            ? groups.filter(value => typeof value === 'string' || Number.isInteger(value)) : [];
        const hasTotal = isObject(prize) && Object.prototype.hasOwnProperty.call(prize, 'totalCount');
        const totalCount = Math.max(0, integer(hasTotal ? prize.totalCount : prize?.count, 0));
        const issuedCount = hasTotal ? Math.max(0, integer(prize.issuedCount, 0)) : 0;
        return {
            id: integer(prize?.id, index + 1), name: text(prize?.name), totalCount, issuedCount,
            count: Math.max(0, totalCount - issuedCount),
            drawCount: Math.max(0, Math.min(5, integer(prize?.drawCount, 3))),
            preset: ['warmup', 'standard', 'finale'].includes(prize?.preset) ? prize.preset : 'standard',
            isGrand: prize?.isGrand === true, posterUrl: text(prize?.posterUrl),
            excludedGroups, excludedIds: Array.isArray(prize?.excludedIds)
                ? prize.excludedIds.filter(value => typeof value === 'string') : [],
            blacklist: excludedGroups
        };
    }

    function reconcilePrizes(prizes, winners = []) {
        const warnings = [];
        const records = Array.isArray(winners) ? winners : [];
        const normalized = sanitizePrizes(prizes).map((prize, index) => {
            const original = prizes[index];
            const recorded = records.filter(record => record && !record.undone && record.mode !== 'rehearsal' &&
                (record.prizeId == null ? record.prizeName === prize.name : text(record.prizeId) === text(prize.id))).length;
            const issuedCount = recorded;
            const totalCount = Math.max(prize.totalCount, issuedCount);
            const count = totalCount - issuedCount;
            if (prize.totalCount < issuedCount || (original?.count != null && integer(original.count, -1) !== count) ||
                (original?.issuedCount != null && integer(original.issuedCount, -1) !== issuedCount)) {
                warnings.push(`${prize.name || prize.id} 的名额已校准（总额 ${totalCount}，已发 ${issuedCount}，剩余 ${count}）`);
            }
            return { ...prize, totalCount, issuedCount, count };
        });
        return { prizes: normalized, warnings };
    }

    function computeEligiblePool(participants, prize, winners = [], allowRepeatWinner = false, rounds = []) {
        const groups = new Set((prize?.excludedGroups ?? prize?.blacklist ?? []).map(text));
        const ids = new Set((prize?.excludedIds ?? []).map(text));
        for (const round of rounds) {
            if (round.undone) continue;
            for (const seat of round.seats) {
                for (const replacement of seat.redrawHistory) ids.add(text(replacement.previousWinner.id));
            }
        }
        const won = new Set(winners.filter(record => record && !record.undone && record.mode !== 'rehearsal')
            .map(record => text((record.winner ?? record).id)));
        const result = { pool: [], excludedByGroup: 0, excludedById: 0, excludedByWon: 0 };
        for (const participant of participants) {
            const id = text(participant.id);
            if (!allowRepeatWinner && won.has(id)) result.excludedByWon++;
            else if (ids.has(id)) result.excludedById++;
            else if (groups.has(text(participant.group ?? 0))) result.excludedByGroup++;
            else result.pool.push(participant);
        }
        return result;
    }

    function formatWinnerDisplay(winner, peerList = []) {
        const name = text(winner?.name);
        const department = text(winner?.department);
        const id = text(winner?.id);
        const idMasked = id ? '****' + id.slice(Math.max(1, id.length - 4)) : '';
        const namesakes = peerList.filter(peer => peer !== winner &&
            (!id || text(peer.id) !== id) && text(peer.name) === name);
        const needsId = namesakes.length && (!department || namesakes.some(peer => text(peer.department) === department));
        const subtitle = namesakes.length ? [department, needsId ? idMasked : ''].filter(Boolean).join(' · ') : '';
        return { name, subtitle, idMasked };
    }

    async function checkHealth() {
        const health = await request('health');
        if (health?.ok !== true) return { online: false };
        return { online: true, version: health.version, server: health.server };
    }

    async function loadServerState() {
        const state = await request('state');
        return isObject(state) && state.exists !== false ? state : null;
    }

    async function saveServerState(snapshot) {
        if (!isObject(snapshot)) return false;
        const result = await request('state', 'POST', snapshot);
        return result?.ok === true;
    }

    function syncState(getSnapshotFn) {
        window.clearTimeout(syncTimer);
        syncQueue = syncQueue
            .then(() => saveServerState(getSnapshotFn()))
            .catch(() => false);
        return syncQueue;
    }

    function scheduleStateSync(getSnapshotFn, delayMs = 600) {
        window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(() => syncState(getSnapshotFn), delayMs);
    }

    async function savePrizesToServer(prizes) {
        const sanitized = sanitizePrizes(prizes);
        const result = Array.isArray(prizes)
            ? await request('prizes', 'POST', sanitized)
            : null;
        return { savedToServer: result?.ok === true, sanitized };
    }

    async function listBackups() {
        const backups = await request('backups');
        return Array.isArray(backups) ? backups : [];
    }

    async function createBackup(snapshot) {
        const result = await request('backups', 'POST', snapshot);
        return result?.ok === true ? { ok: true, name: result.name } : { ok: false };
    }

    async function loadBackup(name) {
        if (typeof name !== 'string' || !/^[^/\\:]+\.json$/.test(name)) return null;
        const backup = await request('backups/' + encodeURIComponent(name));
        return isObject(backup) ? backup : null;
    }

    async function fetchPhotowall() {
        const photos = await request('photowall');
        return Array.isArray(photos) ? photos : [];
    }

    function commitRound(payload) {
        return request('rounds/commit', 'POST', payload);
    }

    function updateSeatAttendance(roundId, seatIndex, status) {
        return request('rounds/' + encodeURIComponent(roundId) + '/attendance', 'POST', { seatIndex, status });
    }

    function redrawSeat(roundId, seatIndex, replacementWinner, reason) {
        return request('rounds/' + encodeURIComponent(roundId) + '/redraw', 'POST', { seatIndex, replacementWinner, reason });
    }

    const fetchRounds = () => request('rounds');
    const fetchStageState = () => request('stage');
    function pushStageState(payload) {
        stageQueue = stageQueue.then(() => request('stage', 'POST', payload));
        return stageQueue;
    }
    const fetchAuditLog = () => request('audit');
    const fetchPublicAudit = () => request('audit/public');

    // Fisher–Yates on a copy, with rejection sampling to avoid modulo bias.
    function secureShuffle(array) {
        const shuffled = array.slice();
        const crypto = window.crypto;
        const word = new Uint32Array(1);
        const range = 0x100000000;
        for (let i = shuffled.length - 1; i > 0; i--) {
            const size = i + 1;
            let j;
            if (typeof crypto?.getRandomValues === 'function') {
                const limit = range - (range % size);
                do {
                    crypto.getRandomValues(word);
                } while (word[0] >= limit);
                j = word[0] % size;
            } else {
                j = Math.floor(Math.random() * size);
            }
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled;
    }

    function participantId(index) {
        return String(20260001 + index);
    }

    function normalizeIdTo8(id) {
        const raw = text(id);
        if (/^[0-9]{1,8}$/.test(raw)) return raw.padStart(8, '0');
        let code = 0;
        for (const c of raw) code = (code * 131 + c.codePointAt(0)) % 100000000;
        return String(code).padStart(8, '0');
    }

    function parseTextRoster(input) {
        const source = String(input ?? '').replace(/^\uFEFF/, '');
        let quoted = false;
        let delimiter = ',';
        for (const char of source.trimStart()) {
            if (char === '"') quoted = !quoted;
            else if (!quoted && char === '\t') {
                delimiter = '\t';
                break;
            } else if (!quoted && (char === '\r' || char === '\n')) break;
        }
        const rows = [];
        let row = [];
        let field = '';
        quoted = false;
        for (let i = 0; i < source.length; i++) {
            const char = source[i];
            if (quoted) {
                if (char !== '"') field += char;
                else if (source[i + 1] === '"') {
                    field += '"';
                    i++;
                } else quoted = false;
            } else if (char === '"' && field === '') quoted = true;
            else if (char === delimiter) {
                row.push(field);
                field = '';
            } else if (char === '\r' || char === '\n') {
                rows.push([...row, field]);
                row = [];
                field = '';
                if (char === '\r' && source[i + 1] === '\n') i++;
            } else field += char;
        }
        if (quoted) throw new Error('名单中有未闭合的引号');
        if (row.length || field) rows.push([...row, field]);
        return parseRosterRows(rows);
    }

    function parseExcelBuffer(arrayBuffer, XLSXRef, fileName = '') {
        if (/\.(csv|tsv)$/i.test(fileName) || !XLSXRef) {
            return parseTextRoster(new TextDecoder().decode(arrayBuffer));
        }
        const workbook = XLSXRef.read(arrayBuffer, { type: 'array' });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = worksheet ? XLSXRef.utils.sheet_to_json(worksheet, {
            header: 1,
            defval: '',
            raw: false,
            blankrows: true
        }) : [];

        return parseRosterRows(rows);
    }

    function parseRosterRows(rows) {
        const first = rows.findIndex(row => row.some(value => text(value)));
        const headers = (rows[first] || []).map(value => text(value).toLowerCase());
        const idColumn = headers.findIndex(value => value === '工号' || value === 'id');
        const nameColumn = headers.findIndex(value => value === '姓名' || value === 'name');
        const groupColumn = headers.findIndex(value => value === '人员分组' || value === 'group');
        const departmentColumn = headers.findIndex(value => ['部门', 'department', 'dept'].includes(value));
        const phoneColumn = headers.findIndex(value => ['手机', '手机号', 'phone'].includes(value));
        const hasHeader = nameColumn >= 0;
        const mode = hasHeader && idColumn >= 0 ? 'two-col' : 'single-col';
        const participants = [];
        const seenIds = new Set();
        const seenCodes = new Map();
        const collisions = [];
        let invalidCount = 0;
        const invalidRows = [];
        let dupCount = 0;

        if ((!hasHeader && idColumn >= 0) ||
            (!hasHeader && rows.some(row => row.slice(1).some(value => text(value))))) {
            throw new Error('名单需要工号和姓名表头，或使用单列姓名格式');
        }

        for (let i = first < 0 ? rows.length : first + Number(hasHeader); i < rows.length; i++) {
            const row = rows[i];
            if (!row.some(value => text(value))) continue;
            const name = text(row[hasHeader ? nameColumn : 0]);
            const id = mode === 'two-col' ? text(row[idColumn]) : participantId(participants.length);
            if (!id || !name) {
                invalidCount++;
                invalidRows.push(i + 1);
                continue;
            }
            const reelCode = normalizeIdTo8(id);
            const duplicate = seenIds.has(id);
            const conflictWith = duplicate ? id : seenCodes.get(reelCode);
            seenIds.add(id);
            if (conflictWith) {
                if (duplicate) dupCount++;
                collisions.push({ row: i + 1, type: duplicate ? 'dup-id' : 'reel-collision',
                    id, reelCode, name, conflictWith });
                continue;
            }
            seenCodes.set(reelCode, id);
            const groupValue = text(row[groupColumn]);
            const group = Number(groupValue);
            const phone = text(row[phoneColumn]).replace(/\D/g, '');
            const phoneMasked = phone.length >= 8 ? phone.slice(0, 3) + '****' + phone.slice(-4) : phone ? '****' : '';
            participants.push({ id, name, department: text(row[departmentColumn]),
                group: Number.isSafeInteger(group) ? group : groupValue, phoneMasked, reelCode });
        }
        return { participants, invalidRows, invalidCount, dupCount, collisions, mode };
    }

    function generateSampleParticipants(count = 40) {
        const surnames = ['陈', '林', '黄', '张', '李', '王', '赵', '周', '吴', '徐', '孙', '郑', '何',
            '朱', '罗', '高', '梁', '宋', '谢', '唐', '许', '邓', '曹', '彭', '曾', '萧', '沈',
            '程', '姚', '潘', '袁', '郭', '魏', '蒋', '叶', '苏', '董', '方', '田', '丁'];
        const givenNames = ['思远', '若晴', '嘉宁', '明轩', '书妍', '宇航', '晨曦', '子墨', '佳怡', '俊杰',
            '晓晓', '文博', '雨桐', '可欣', '启航', '一诺', '梦琪', '思源', '昊然', '静怡',
            '梓涵', '逸飞', '芷萱', '浩宇', '诗涵', '文静', '嘉诚', '奕辰', '婉清', '明哲',
            '嘉慧', '乐彤', '青禾', '景行', '安然', '婧怡', '昕悦', '知远', '思齐', '语桐'];
        const groups = [0, 0, 1, 0, 2, 0, 3, 0, 1, 0, 2, 0];
        const departments = ['研发部', '设计部', '产品部', '市场部', '运营部', '财务部'];
        return Array.from({ length: count }, (_, i) => ({
            id: participantId(i),
            name: i === 1 ? '陈思远' : surnames[i % surnames.length] +
                givenNames[(i + Math.floor(i / surnames.length)) % givenNames.length],
            department: departments[i % departments.length], group: groups[i % groups.length],
            phoneMasked: '', reelCode: normalizeIdTo8(participantId(i))
        }));
    }

    function buildTemplateCsv() {
        const lines = generateSampleParticipants(5).map(({ id, name, department, group }, index) =>
            [id, name, department, '1380000000' + (index + 1), group].join(','));
        return '\uFEFF' + ['工号,姓名,部门,手机,人员分组', ...lines].join('\r\n') + '\r\n';
    }

    function upgradeSnapshot(raw) {
        const data = raw?.state?.participants ? {...raw.state, prizes:raw.state.prizes ?? raw.prizes} : raw;
        if (!Array.isArray(data?.prizes) || !Array.isArray(data.participants)) throw new Error("进度缺少名单或奖项");
        const people = new Map();
        const codes = new Set();
        function register(p) {
            const id = text(p?.id), name = text(p?.name), reelCode = normalizeIdTo8(id);
            if (!id || !name || people.has(id) || codes.has(reelCode)) throw new Error("进度中的人员或数字码冲突");
            people.set(id,{...p,id,name,reelCode});
            codes.add(reelCode);
        }
        data.participants.forEach(register);
        const winners = (data.winners || []).filter(w=>!w.undone).map(rec => {
            const w = rec.winner || rec;
            if (!people.has(text(w.id))) register(w);
            const matches = data.prizes.filter(p=>rec.prizeId == null ? p.name === rec.prizeName : String(p.id) === String(rec.prizeId));
            if (matches.length !== 1 || people.get(text(w.id)).name !== text(w.name)) throw new Error("中奖记录无法唯一匹配名单或奖项");
            return {...rec, winner:people.get(text(w.id)), prizeId:Number(matches[0].id)};
        });
        const prizes = data.prizes.map((p,i) => {
            const issuedCount = winners.filter(w=>w.prizeId===Number(p.id)).length;
            const totalCount = p.totalCount ?? (Number(p.count) + issuedCount);
            if (!Number.isSafeInteger(totalCount) || totalCount < issuedCount) throw new Error("进度中的奖项数量错误");
            return normalizePrize({...p,issuedCount,totalCount},i);
        });
        return {...data, prizes, winners, participants:[...people.values()]};
    }

    window.LotteryBackend = {
        upgradeSnapshot,
        version: '5.0.0',
        checkHealth, loadServerState, saveServerState, syncState, scheduleStateSync, savePrizesToServer,
        listBackups, createBackup, loadBackup, fetchPhotowall, secureShuffle, parseExcelBuffer,
        generateSampleParticipants, buildTemplateCsv, parseTextRoster, normalizeIdTo8,
        reconcilePrizes, computeEligiblePool, formatWinnerDisplay, commitRound, updateSeatAttendance,
        redrawSeat, fetchRounds, fetchStageState, pushStageState, fetchAuditLog, fetchPublicAudit
    };
})(window);
