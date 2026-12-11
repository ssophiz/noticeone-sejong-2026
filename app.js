/* 알림장 한 장: client-side notice parser and calendar export. No network calls. */
(function (root) {
  'use strict';

  const DATE_PATTERN = /(?:(20\d{2})\s*(?:년|[.\/-])\s*)?(\d{1,2})\s*(?:월|[.\/-])\s*(\d{1,2})\s*일?/g;
  const DEADLINE_WORDS = /마감|까지|접수|신청|제출|모집|등록/;
  const EVENT_WORDS = /시상|발표|교육|행사|설명회|회의|심사|오픈|개최|진행/;

  function validDate(y, m, d) {
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || y < 2000 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const check = new Date(y, m - 1, d);
    return check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d;
  }

  function isoDate(y, m, d) { return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }

  function inferYear(m, d, today) {
    const year = today.getFullYear();
    const candidate = new Date(year, m - 1, d);
    const daysPast = Math.round((today - candidate) / 86400000);
    return daysPast > 180 ? year + 1 : year;
  }

  function timeFrom(line, kind) {
    const matches = [];
    for (const hit of line.matchAll(/(오전|오후)\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/g)) {
      let hour = Number(hit[2]);
      if (hour > 12 || hour < 1) continue;
      if (hit[1] === '오후' && hour < 12) hour += 12;
      if (hit[1] === '오전' && hour === 12) hour = 0;
      const min = Number(hit[3] || 0);
      if (min < 60) matches.push({ index: hit.index, value: `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}` });
    }
    for (const hit of line.matchAll(/(?<!\d)(\d{1,2}):(\d{2})(?!\d)/g)) {
      const h = Number(hit[1]), m = Number(hit[2]);
      if (h <= 23 && m <= 59) matches.push({ index: hit.index, value: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` });
    }
    for (const hit of line.matchAll(/(?<!\d)(\d{1,2})\s*시(?!간)/g)) {
      const before = line.slice(Math.max(0, hit.index - 4), hit.index);
      if (/오전|오후/.test(before)) continue;
      const h = Number(hit[1]);
      if (h <= 23) matches.push({ index: hit.index, value: `${String(h).padStart(2, '0')}:00` });
    }
    matches.sort((a, b) => a.index - b.index);
    if (!matches.length) return '';
    return (kind === 'deadline' ? matches[matches.length - 1] : matches[0]).value;
  }

  function titleFrom(line, kind) {
    if (/시상식/.test(line)) return '시상식';
    if (/결과\s*발표|수상자\s*발표/.test(line)) return '결과 발표';
    if (/심사/.test(line) && kind !== 'deadline') return '심사 일정';
    if (/교육|설명회|회의/.test(line) && kind !== 'deadline') return (line.match(/교육|설명회|회의/) || ['일정'])[0];
    if (kind === 'deadline') {
      if (/제출/.test(line)) return '자료 제출 마감';
      if (/신청|접수|등록|모집/.test(line)) return '신청·접수 마감';
      return '마감 일정';
    }
    return '확인할 일정';
  }

  function parseNotice(text, today = new Date()) {
    const segments = String(text || '').split(/\n+|[;；]+/).map(s => s.trim()).filter(Boolean);
    const result = [];
    for (const source of segments) {
      const dates = [...source.matchAll(DATE_PATTERN)].map(hit => ({ year: hit[1] ? Number(hit[1]) : null, month: Number(hit[2]), day: Number(hit[3]), index: hit.index }));
      if (!dates.length) continue;
      const kind = DEADLINE_WORDS.test(source) ? 'deadline' : EVENT_WORDS.test(source) ? 'event' : 'date';
      // For a period such as "10월 6일 ~ 12월 11일", the end is the actionable date.
      const isRange = dates.length >= 2 && /[~〜～]|부터|까지|∼/.test(source);
      const selected = isRange ? dates[dates.length - 1] : dates[0];
      let year = selected.year;
      let inferred = false;
      if (!year) {
        const earlierExplicit = dates.slice(0, dates.indexOf(selected)).reverse().find(d => d.year);
        year = earlierExplicit ? earlierExplicit.year : inferYear(selected.month, selected.day, today);
        if (earlierExplicit && selected.month < earlierExplicit.month && earlierExplicit.month === 12) year += 1;
        inferred = !earlierExplicit;
      }
      if (!validDate(year, selected.month, selected.day)) continue;
      result.push({
        id: `e${result.length + 1}`,
        title: titleFrom(source, kind),
        date: isoDate(year, selected.month, selected.day),
        time: timeFrom(source, kind),
        kind,
        inferred,
        source: source.slice(0, 500)
      });
    }
    return result.sort((a, b) => `${a.date}T${a.time || '00:00'}`.localeCompare(`${b.date}T${b.time || '00:00'}`));
  }

  function escapeIcs(value) {
    return String(value || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  }

  function icsStamp(date) { return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

  function generateIcs(events) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//NoticeOne//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    const nowStamp = icsStamp(new Date());
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const [y, m, d] = e.date.split('-').map(Number);
      if (!validDate(y, m, d)) continue;
      lines.push('BEGIN:VEVENT', `UID:${Date.now()}-${i}@noticeone.local`, `DTSTAMP:${nowStamp}`);
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.time || '')) {
        const [hh, mm] = e.time.split(':').map(Number);
        const start = new Date(Date.UTC(y, m - 1, d, hh - 9, mm));
        const end = new Date(start.getTime() + 30 * 60000);
        lines.push(`DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(end)}`);
      } else {
        const next = new Date(Date.UTC(y, m - 1, d + 1));
        lines.push(`DTSTART;VALUE=DATE:${e.date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, '')}`);
      }
      lines.push(`SUMMARY:${escapeIcs(e.title)}`, `DESCRIPTION:${escapeIcs('원문: ' + e.source + '\n알림장 한 장에서 추출한 일정입니다. 원문을 확인해 주세요.')}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR', '');
    return lines.join('\r\n');
  }

  function daysUntil(iso, today = new Date()) {
    const [y, m, d] = iso.split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  }

  const api = { parseNotice, generateIcs, daysUntil, validDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;
  root.NoticeOne = api;

  const textarea = document.getElementById('notice');
  const counter = document.getElementById('char-count');
  const feedback = document.getElementById('feedback');
  const results = document.getElementById('results');
  const cards = document.getElementById('cards');
  const empty = document.getElementById('empty');
  const count = document.getElementById('result-count');
  let events = [];

  const example = [
    '세종사이버대학교 AI학과 2026 일상의 편리를 위한 AI서비스개발 공모전',
    '접수 기간: 2026년 10월 6일 ~ 2026년 12월 11일(금) 23:59',
    '심사: 2026년 12월 12일 ~ 12월 18일',
    '수상자 발표회 및 시상식: 12월 22일(화) 17:00'
  ].join('\n');

  function setFeedback(message) { feedback.textContent = message; }
  function updateCounter() { counter.textContent = `${textarea.value.length.toLocaleString()} / 10,000자`; }
  function download(items, filename) {
    if (!items.length) { setFeedback('저장할 일정이 없습니다.'); return; }
    const blob = new Blob(['\ufeff', generateIcs(items)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback(`${items.length}개 일정을 달력 파일로 저장했습니다. 달력 앱에서 파일을 가져와 주세요.`);
  }

  function tag(text, className) { const span = document.createElement('span'); span.className = `tag ${className || ''}`; span.textContent = text; return span; }

  function render() {
    cards.replaceChildren(); count.textContent = events.length;
    empty.classList.toggle('hidden', events.length > 0);
    for (const e of events) {
      const [y, m, d] = e.date.split('-').map(Number);
      const article = document.createElement('article'); article.className = 'card';
      article.innerHTML = '<div class="date-tile"><span class="month"></span><span class="day"></span></div><div class="card-body"><div class="card-title-row"><span class="card-title"></span></div><p class="card-meta"></p><div class="source"></div><div class="edit-grid"><div class="field"><label>제목 수정</label><input class="edit-title" maxlength="80"></div><div class="field"><label>날짜 수정</label><input class="edit-date" type="date"></div><div class="field"><label>시간 수정</label><input class="edit-time" type="time"></div></div></div><div class="card-actions"><button type="button" class="button outline save">이 일정 저장 ↓</button><button type="button" class="button remove">제외</button></div>';
      article.querySelector('.month').textContent = `${y}년 ${m}월`;
      article.querySelector('.day').textContent = d;
      article.querySelector('.card-title').textContent = e.title;
      const row = article.querySelector('.card-title-row');
      const delta = daysUntil(e.date);
      row.appendChild(tag(e.kind === 'deadline' ? '마감' : e.kind === 'event' ? '행사' : '날짜'));
      if (delta < 0) row.appendChild(tag('지난 일정', 'past'));
      else if (delta <= 3) row.appendChild(tag(delta === 0 ? '오늘' : `D-${delta}`, 'urgent'));
      if (e.inferred) row.appendChild(tag('연도 추정', 'inferred'));
      article.querySelector('.card-meta').textContent = `${e.date} ${e.time || '종일'} · ${e.time ? '한국시간 기준' : '시간 미확인'}`;
      article.querySelector('.source').textContent = e.source;
      const titleInput = article.querySelector('.edit-title');
      const dateInput = article.querySelector('.edit-date');
      const timeInput = article.querySelector('.edit-time');
      titleInput.value = e.title; dateInput.value = e.date; timeInput.value = e.time;
      titleInput.addEventListener('change', () => { e.title = titleInput.value.trim().slice(0, 80) || '확인할 일정'; render(); });
      dateInput.addEventListener('change', () => { if (dateInput.value) { e.date = dateInput.value; e.inferred = false; render(); } });
      timeInput.addEventListener('change', () => { e.time = timeInput.value; render(); });
      article.querySelector('.save').addEventListener('click', () => download([e], `알림장-${e.date}.ics`));
      article.querySelector('.remove').addEventListener('click', () => { events = events.filter(item => item !== e); render(); });
      cards.appendChild(article);
    }
  }

  textarea.addEventListener('input', updateCounter);
  document.getElementById('example').addEventListener('click', () => { textarea.value = example; updateCounter(); setFeedback('공식 공고의 일정 문구를 예시로 불러왔습니다.'); textarea.focus(); });
  document.getElementById('analyze').addEventListener('click', () => {
    if (!textarea.value.trim()) { setFeedback('공지문을 먼저 입력해 주세요.'); textarea.focus(); return; }
    events = parseNotice(textarea.value);
    results.classList.remove('hidden'); render();
    setFeedback(events.length ? `${events.length}개 일정을 찾았습니다. 원문과 비교해 확인해 주세요.` : '날짜를 찾지 못했습니다. 입력 형식을 확인해 주세요.');
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('download-all').addEventListener('click', () => download(events, '알림장-전체일정.ics'));
  updateCounter();
})(typeof window !== 'undefined' ? window : globalThis);
