const WORK_RECORD_FIELDS = ['supportTime', 'supportName', 'supportHour', 'contents', 'redmineNum'];

function decodeJsonBuffer(buffer) {
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (e) {
        if (e instanceof TypeError) {
            const text = new TextDecoder('euc-kr').decode(buffer);
            return JSON.parse(text);
        }
        throw e;
    }
}

function isValidDatePrefix(value) {
    if (typeof value !== 'string' || !/^\d{4}\.\d{2}\.\d{2}/.test(value)) return false;
    const [y, m, d] = value.slice(0, 10).split('.').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

async function processWorkRecordFile(file) {
    const buffer = await file.arrayBuffer();
    const rawData = decodeJsonBuffer(buffer);

    // 원본 JSON({ resultData: [...] })과 이미 가공된 JSON([...]) 모두 지원
    const sourceList = Array.isArray(rawData) ? rawData : rawData?.resultData;
    if (!Array.isArray(sourceList)) {
        throw new Error('원본 JSON의 resultData 배열 또는 가공된 JSON 배열이 필요합니다.');
    }

    return sourceList.map((item, i) => {
        if (!item || typeof item !== 'object') {
            throw new Error(`${i + 1}번째 항목이 올바른 객체가 아닙니다.`);
        }
        const record = {};
        for (const key of WORK_RECORD_FIELDS) {
            if (!Object.hasOwn(item, key)) {
                throw new Error(`${i + 1}번째 기록의 필드(${key})가 누락되었습니다.`);
            }
            record[key] = item[key];
        }
        if (!isValidDatePrefix(record.supportTime)) {
            throw new Error(`${i + 1}번째 기록의 날짜 형식 오류`);
        }
        if (record.redmineNum === null || record.redmineNum === undefined) {
            record.redmineNum = 0;
        }
        return record;
    });
}
