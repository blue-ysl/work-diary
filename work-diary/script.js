const $ = id => document.getElementById(id);

const themes = new Set(['green', 'red', 'gray', 'yellow', 'blue']);

function applyTheme(theme, persist = true) {
    const selectedTheme = themes.has(theme) ? theme : 'blue';
    document.body.dataset.theme = selectedTheme;
    document.querySelectorAll('.theme-swatch').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.theme === selectedTheme));
    });
    if (persist) {
        try { localStorage.setItem('work-log-theme', selectedTheme); } catch { /* Storage may be unavailable. */ }
    }
}

let savedTheme = 'blue';
try { savedTheme = localStorage.getItem('work-log-theme') || 'blue'; } catch { /* Use the default theme. */ }
applyTheme(savedTheme, false);
document.querySelectorAll('.theme-swatch').forEach(button => {
    button.onclick = () => applyTheme(button.dataset.theme);
});

const pad = n => String(n).padStart(2, '0');

const dateKey = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

const sumSupportHours = records => Number(records.reduce((sum, record) => sum + record.supportHour, 0).toFixed(10));

const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const holidays = window.KOREAN_HOLIDAY_DATA?.holidays || {};

let byDate = new Map(), keys = [], months = [], index = 0, selected = '', loadId = 0, currentRecords = [];

const supportsFileSystemAccess = 'showDirectoryPicker' in window;
let directoryHandle = null, rememberedDirectoryHandle = null, savedDataHandle = null;

const fields = ['supportTime', 'supportName', 'supportHour', 'contents', 'redmineNum'];

function loadRecords(workRecords) {
    if (!Array.isArray(workRecords)) throw Error('가공된 JSON 배열이 필요합니다.');
    const grouped = new Map();
    for (const [i, r] of workRecords.entries()) {
        if (!r || typeof r !== 'object' || !fields.every(k => Object.hasOwn(r, k))) throw Error(`${i + 1}번째 기록의 필드가 누락되었습니다.`);
        if (typeof r.supportTime !== 'string' || !/^\d{4}\.\d{2}\.\d{2}/.test(r.supportTime)) throw Error(`${i + 1}번째 기록의 날짜 형식 오류`);
        const key = r.supportTime.slice(0, 10).replaceAll('.', '-');
        const [y, m, d] = key.split('-').map(Number); const dt = new Date(y, m - 1, d);
        if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) throw Error(`${i + 1}번째 기록의 날짜 오류`);
        if (typeof r.supportName !== 'string' || (r.contents !== null && typeof r.contents !== 'string') || typeof r.supportHour !== 'number' || !Number.isFinite(r.supportHour) || !['string', 'number'].includes(typeof (r.redmineNum ?? 0))) throw Error(`${i + 1}번째 기록의 데이터 형식 오류`);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push({ ...r, redmineNum: r.redmineNum ?? 0 });
    }
    currentRecords = workRecords.map(record => ({ ...record }));
    byDate = grouped; keys = [...grouped.keys()].sort(); months = []; index = 0; selected = keys[0] || '';
    $('month').replaceChildren(); $('records').replaceChildren();
    $('save').disabled = !keys.length || !supportsFileSystemAccess;
    $('clear').disabled = !keys.length;
    $('calendarPanel').hidden = $('detailPanel').hidden = !keys.length;
    $('range').textContent = keys.length ? `${keys[0]} ~ ${keys.at(-1)} · 전체 ${workRecords.length}건` : '업무 기록 0건';
    if (!keys.length) return;
    let [y, m] = keys[0].split('-').map(Number); const [ey, em] = keys.at(-1).split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) { months.push([y, m]); if (++m === 13) { m = 1; y++; } }
    months.forEach(([y, m], i) => $('month').add(new Option(`${y}년 ${m}월`, i)));
    show();
}

// Rebuild only permitted markup; never insert untrusted HTML into the live page.
function safeContents(value) {
    const template = document.createElement('template'); template.innerHTML = value || '';
    const out = document.createDocumentFragment();
    const allowed = new Set(['p', 'div', 'br', 'span', 'b', 'strong', 'i', 'em', 'ul', 'ol', 'li']);
    function copy(node, parent) {
        if (node.nodeType === 3) { parent.append(document.createTextNode(node.textContent)); return; }
        if (node.nodeType !== 1) return;
        const tag = node.localName;
        if (['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math'].includes(tag)) return;
        let target = parent;
        if (allowed.has(tag)) {
            target = document.createElement(tag);
            for (const part of (node.getAttribute('style') || '').split(';')) {
                if (/^\s*(margin-left|font-weight|white-space|text-indent)\s*:\s*(\d+px|bold|normal|pre|pre-wrap|[1-9]00)\s*$/.test(part)) {
                    const [k, v] = part.split(':'); target.style.setProperty(k.trim(), v.trim());
                }
            }
            parent.append(target);
        }
        for (const child of node.childNodes) copy(child, target);
    }
    for (const child of template.content.childNodes) copy(child, out);
    return out;
}

function setFolderStatus(message, isError = false) {
    $('folderStatus').textContent = message;
    $('folderStatus').classList.toggle('error', isError);
}

function openHandleDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('work-log-file-system', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('handles');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function getStoredDirectoryHandle() {
    const db = await openHandleDatabase();
    try {
        return await new Promise((resolve, reject) => {
            const request = db.transaction('handles').objectStore('handles').get('project-directory');
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error);
        });
    } finally {
        db.close();
    }
}

async function storeDirectoryHandle(handle) {
    const db = await openHandleDatabase();
    try {
        await new Promise((resolve, reject) => {
            const transaction = db.transaction('handles', 'readwrite');
            transaction.objectStore('handles').put(handle, 'project-directory');
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error);
        });
    } finally {
        db.close();
    }
}

async function hasDirectoryPermission(handle, requestPermission = false) {
    const options = { mode: 'readwrite' };
    if (await handle.queryPermission(options) === 'granted') return true;
    return requestPermission && await handle.requestPermission(options) === 'granted';
}

async function activateDirectory(handle) {
    savedDataHandle = await handle.getDirectoryHandle('saved-data', { create: true });
    directoryHandle = handle;
    rememberedDirectoryHandle = handle;
    $('connectFolder').textContent = '저장 폴더 변경';
    setFolderStatus(`${handle.name} / saved-data 연결됨`);
    await refreshSavedFiles();
}

async function connectFolder() {
    if (!supportsFileSystemAccess) return false;
    try {
        if (rememberedDirectoryHandle && !directoryHandle) {
            if (await hasDirectoryPermission(rememberedDirectoryHandle, true)) {
                await activateDirectory(rememberedDirectoryHandle);
                await storeDirectoryHandle(rememberedDirectoryHandle);
                return true;
            }
            rememberedDirectoryHandle = null;
            setFolderStatus('저장 권한이 허용되지 않았습니다. 다시 눌러 폴더를 선택하세요.', true);
            return false;
        }
        const options = { id: 'work-log-project', mode: 'readwrite' };
        if (directoryHandle) options.startIn = directoryHandle;
        const handle = await window.showDirectoryPicker(options);
        await activateDirectory(handle);
        try { await storeDirectoryHandle(handle); } catch { /* Saving the handle is optional. */ }
        return true;
    } catch (err) {
        if (err.name !== 'AbortError') setFolderStatus(`폴더 연결 실패: ${err.message}`, true);
        return false;
    }
}

async function restoreFolderConnection() {
    if (!supportsFileSystemAccess) {
        $('connectFolder').disabled = true;
        $('save').disabled = true;
        setFolderStatus('이 기능은 Chrome 또는 Edge에서 사용할 수 있습니다.', true);
        return;
    }
    try {
        rememberedDirectoryHandle = await getStoredDirectoryHandle();
        if (!rememberedDirectoryHandle) return;
        if (await hasDirectoryPermission(rememberedDirectoryHandle)) {
            await activateDirectory(rememberedDirectoryHandle);
        } else {
            $('connectFolder').textContent = '폴더 권한 승인';
            setFolderStatus(`${rememberedDirectoryHandle.name} 폴더의 권한을 다시 승인해주세요.`);
        }
    } catch {
        setFolderStatus('저장 폴더 정보를 복원하지 못했습니다. 폴더를 다시 연결해주세요.', true);
    }
}

async function refreshSavedFiles() {
    $('savedFiles').replaceChildren();
    if (!savedDataHandle) return;
    try {
        const files = [];
        for await (const [name, handle] of savedDataHandle.entries()) {
            if (handle.kind !== 'file' || !name.toLowerCase().endsWith('.json')) continue;
            const file = await handle.getFile();
            files.push({ name, handle, modified: file.lastModified });
        }
        files.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name, 'ko'));
        if (!files.length) {
            const empty = document.createElement('p'); empty.className = 'saved-empty';
            empty.textContent = '저장된 기록이 없습니다.'; $('savedFiles').append(empty); return;
        }
        for (const item of files) {
            const button = document.createElement('button'), name = document.createElement('span'), time = document.createElement('small');
            button.type = 'button'; button.className = 'saved-file';
            name.textContent = item.name; time.textContent = new Date(item.modified).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
            button.append(name, time); button.onclick = () => loadSavedFile(item.handle, item.name); $('savedFiles').append(button);
        }
    } catch (err) {
        setFolderStatus(`저장 목록을 읽지 못했습니다: ${err.message}`, true);
    }
}

async function loadSavedFile(handle, fileName) {
    const id = ++loadId;
    try {
        const file = await handle.getFile(), payload = JSON.parse(await file.text());
        if (payload?.schemaVersion !== 1 || !Array.isArray(payload.records)) throw new Error('지원하지 않는 저장 파일 형식입니다.');
        if (id !== loadId) return;
        loadRecords(payload.records);
        $('status').classList.remove('error');
        $('status').textContent = `${fileName} · 저장 기록 ${payload.records.length}건 불러옴`;
    } catch (err) {
        if (id !== loadId) return;
        $('status').classList.add('error');
        $('status').textContent = `저장 기록 불러오기 실패: ${err.message} (기존 화면 유지)`;
    }
}

async function loadParsedFile(file) {
    if (!file) return;
    const id = ++loadId;
    try {
        const payload = decodeJsonBuffer(await file.arrayBuffer());
        const records = payload?.schemaVersion === 1 && Array.isArray(payload.records)
            ? payload.records
            : Array.isArray(payload) ? payload : null;
        if (!records) throw new Error('저장된 파싱 결과 또는 가공된 JSON 배열이 필요합니다.');
        const recordsWithSource = records.map(record => ({
            ...record,
            sourceFileName: record?.sourceFileName || file.name
        }));
        if (id !== loadId) return;
        loadRecords(recordsWithSource);
        $('status').classList.remove('error');
        $('status').textContent = `${file.name} · 파싱된 기록 ${records.length}건 불러옴`;
    } catch (err) {
        if (id !== loadId) return;
        $('status').classList.add('error');
        $('status').textContent = `파싱 결과 불러오기 실패: ${err.message} (기존 화면 유지)`;
    }
}

function clearLoadedRecords() {
    loadId++;
    loadRecords([]);
    $('calendar').replaceChildren();
    $('date').textContent = '';
    $('summary').textContent = '';
    $('file').value = '';
    $('savedFile').value = '';
    $('status').classList.remove('error');
    $('status').textContent = '화면을 초기화했습니다. 저장된 파일은 삭제되지 않았습니다.';
}

function makeSavedFileName(date = new Date()) {
    return `work-record_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}_${String(date.getMilliseconds()).padStart(3, '0')}.json`;
}

async function saveCurrentRecords() {
    if (!currentRecords.length) return;
    if (!directoryHandle && !await connectFolder()) return;
    try {
        if (!await hasDirectoryPermission(directoryHandle, true)) throw new Error('폴더 쓰기 권한이 필요합니다.');
        const fileName = makeSavedFileName(), fileHandle = await savedDataHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        const payload = {
            schemaVersion: 1,
            savedAt: new Date().toISOString(),
            sourceFiles: [...new Set(currentRecords.map(record => record.sourceFileName).filter(Boolean))],
            records: currentRecords
        };
        await writable.write(JSON.stringify(payload, null, 2));
        await writable.close();
        $('status').classList.remove('error');
        $('status').textContent = `${fileName} · ${currentRecords.length}건 저장 완료`;
        await refreshSavedFiles();
    } catch (err) {
        $('status').classList.add('error');
        $('status').textContent = `저장 실패: ${err.message}`;
    }
}

async function readFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const id = ++loadId;
    if (files.length > 2) {
        $('status').classList.add('error');
        $('status').textContent = '파일은 한 번에 최대 두 개까지 넣어주세요. (기존 화면 유지)';
        return;
    }
    $('status').classList.remove('error');
    try {
        const results = await Promise.all(files.map(async file => {
            try {
                const records = await processWorkRecordFile(file);
                return records.map(record => ({ ...record, sourceFileName: file.name }));
            } catch (err) {
                throw new Error(`${file.name}: ${err.message}`);
            }
        }));
        if (id !== loadId) return;
        const data = results.flat();
        loadRecords(data);
        const fileSummary = files.map((file, i) => `${file.name} ${results[i].length}건`).join(' + ');
        $('status').textContent = `${fileSummary} · 합계 ${data.length}건 불러옴`;
    } catch (err) {
        if (id !== loadId) return;
        $('status').classList.add('error');
        $('status').textContent = `불러오기 실패: ${err.message} (기존 화면 유지)`;
    }
}

$('pick').onclick = () => $('file').click();
$('save').onclick = saveCurrentRecords;
$('clear').onclick = clearLoadedRecords;
$('connectFolder').onclick = connectFolder;
$('openSavedFile').onclick = () => $('savedFile').click();

$('file').onchange = e => { readFiles(e.target.files); e.target.value = ''; };
$('savedFile').onchange = e => { loadParsedFile(e.target.files[0]); e.target.value = ''; };

window.addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('active'); });
window.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('active'); });
window.addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('active'); readFiles(e.dataTransfer.files); });

function show() {
    const [y, m] = months[index], grid = $('calendar');
    grid.replaceChildren();
    weekdays.forEach((w, i) => { const el = document.createElement('div'); el.className = 'weekday ' + (i === 0 ? 'sun' : i === 6 ? 'sat' : ''); el.textContent = w; grid.append(el); });
    const offset = new Date(y, m - 1, 1).getDay();
    for (let i = 0; i < offset; i++)grid.append(document.createElement('div'));
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
        const key = dateKey(y, m, d), dayRecords = byDate.get(key) || [], count = dayRecords.length, b = document.createElement('button');
        const holidayNames = holidays[key] || [];
        const weekday = new Date(y, m - 1, d).getDay();
        b.className = 'day ' + (weekday === 0 ? 'sun ' : weekday === 6 ? 'sat ' : '') + (count ? 'has ' : '') + (holidayNames.length ? 'holiday ' : '') + (selected === key ? 'selected' : '');
        b.setAttribute('aria-pressed', String(selected === key)); b.setAttribute('aria-label', `${key}, ${count}건`);
        const n = document.createElement('span'); n.textContent = d; b.append(n);
        const info = document.createElement('span'); info.className = 'day-info';
        if (holidayNames.length) {
            const holiday = document.createElement('small'); holiday.className = 'holiday-name';
            holiday.textContent = holidayNames.join(', '); holiday.title = holiday.textContent; info.append(holiday);
        }
        if (count) {
            const hours = document.createElement('small'), recordCount = document.createElement('small');
            hours.className = 'hours'; hours.textContent = `${sumSupportHours(dayRecords)}시간`;
            recordCount.textContent = `${count}건`; b.append(hours); info.append(recordCount);
        }
        b.setAttribute('aria-label', [key, ...holidayNames, `${count}건`, count ? `${sumSupportHours(dayRecords)}시간` : ''].filter(Boolean).join(', '));
        b.append(info);
        b.disabled = !count; b.onclick = () => { selected = key; show(); }; grid.append(b);
    }
    $('month').value = index; $('prev').disabled = index === 0; $('next').disabled = index === months.length - 1;
    const records = byDate.get(selected) || [];
    const totalHours = sumSupportHours(records);
    const [sy, sm, sd] = selected.split('-').map(Number);
    $('date').textContent = `${sy}년 ${sm}월 ${sd}일 (${weekdays[new Date(sy, sm - 1, sd).getDay()]})`;
    $('summary').textContent = `업무 기록 ${records.length}건 · 총 업무 시간 ${totalHours}시간`;
    $('records').replaceChildren();
    if (!records.length) { const p = document.createElement('div'); p.className = 'panel empty'; p.textContent = '해당 날짜에 업무 기록이 없습니다.'; $('records').append(p); }
    records.forEach(r => {
        const a = document.createElement('article'), h = document.createElement('h3'), c = document.createElement('div'), dl = document.createElement('dl');
        h.textContent = r.supportName; c.className = 'contents'; c.append(safeContents(r.contents)); dl.className = 'meta';
        for (const [label, value] of [['파일', r.sourceFileName || '저장된 기록'], ['supportHour', `${r.supportHour}시간`], ['redmineNum', r.redmineNum]]) {
            const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = value; row.append(dt, dd); dl.append(row);
        }
        a.append(h, c, dl); $('records').append(a);
    });
}
function change(i) { index = i; const [y, m] = months[i]; const prefix = `${y}-${pad(m)}-`; selected = keys.find(k => k.startsWith(prefix)) || prefix + '01'; show(); }
$('prev').onclick = () => change(index - 1); $('next').onclick = () => change(index + 1); $('month').onchange = e => change(Number(e.target.value));
restoreFolderConnection();
