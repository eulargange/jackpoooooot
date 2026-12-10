(function (window) {
    'use strict';

    let syncTimer;
    let syncQueue = Promise.resolve();

    async function request(path, method = 'GET', payload) {
        try {
            if (!['http:', 'https:'].includes(window.location.protocol)) return null;
            const options = { method, cache: 'no-store' };
            if (payload !== undefined) {
                options.headers = { 'Content-Type': 'application/json' };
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
        if (!Array.isArray(prizes)) return [];
        return prizes.map((prize, index) => ({
            id: integer(prize?.id, index + 1),
            name: text(prize?.name),
            count: Math.max(0, integer(prize?.count, 0)),
            drawCount: Math.max(0, Math.min(5, integer(prize?.drawCount, 3))),
            blacklist: Array.isArray(prize?.blacklist)
                ? prize.blacklist.filter(value => typeof value === 'string' || Number.isInteger(value))
                : []
        }));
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

    function parseExcelBuffer(arrayBuffer, XLSXRef) {
        const workbook = XLSXRef.read(arrayBuffer, { type: 'array' });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = worksheet ? XLSXRef.utils.sheet_to_json(worksheet, {
            header: 1,
            defval: '',
            raw: false,
            blankrows: true
        }) : [];

        const headers = (rows[0] || []).map(value => text(value).toLowerCase());
        const idColumn = headers.findIndex(value => value === '工号' || value === 'id');
        const nameColumn = headers.findIndex(value => value === '姓名' || value === 'name');
        const groupColumn = headers.findIndex(value => value === '人员分组' || value === 'group');
        const hasHeader = nameColumn >= 0;
        const mode = hasHeader && idColumn >= 0 ? 'two-col' : 'single-col';
        const participants = [];
        const seen = new Set();
        let invalidCount = 0;
        let dupCount = 0;

        if ((!hasHeader && idColumn >= 0) ||
            (!hasHeader && rows.some(row => row.slice(1).some(value => text(value))))) {
            throw new Error('名单需要工号和姓名表头，或使用单列姓名格式');
        }

        for (const row of rows.slice(hasHeader ? 1 : 0)) {
            const name = text(row[hasHeader ? nameColumn : 0]);
            const id = mode === 'two-col' ? text(row[idColumn]) : participantId(participants.length);
            if (!id || !name) {
                invalidCount++;
                continue;
            }
            const key = mode === 'two-col' ? id : name;
            if (seen.has(key)) {
                dupCount++;
                continue;
            }
            seen.add(key);
            const group = Number(text(row[hasHeader ? groupColumn : -1]));
            participants.push({ id, name, group: Number.isFinite(group) ? group : 0 });
        }
        return { participants, invalidCount, dupCount, mode };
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
        return Array.from({ length: count }, (_, i) => ({
            id: participantId(i),
            name: surnames[i % surnames.length] +
                givenNames[(i + Math.floor(i / surnames.length)) % givenNames.length],
            group: groups[i % groups.length]
        }));
    }

    function buildTemplateCsv() {
        const lines = generateSampleParticipants(5).map(({ id, name, group }) => [id, name, group].join(','));
        return '\uFEFF' + ['工号,姓名,人员分组', ...lines].join('\r\n') + '\r\n';
    }

    window.LotteryBackend = {
        checkHealth, loadServerState, saveServerState, syncState, scheduleStateSync, savePrizesToServer,
        listBackups, createBackup, loadBackup, fetchPhotowall, secureShuffle, parseExcelBuffer,
        generateSampleParticipants, buildTemplateCsv
    };
})(window);
