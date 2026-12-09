// v0.5.4 확인 이후 바뀐 부분 강조 (DOM 처리).
// 내가 "확인"한 시점의 리비전 본문과 지금 보는 리비전 본문을 블록 단위(문단·제목·표 행·목록 항목·코드 블록 …)로 비교해
// 추가·변경된 블록에 v054-chg 클래스를 붙이고, 삭제된 블록 자리에는 얇은 삭제 표시(v054-del)를 넣는다.
// 두 본문은 모두 renderMarkdown(DOMPurify)을 거친 HTML이다. 예전 본문은 DOMParser로만 읽고(실행·로드 없음),
// 삭제 표시의 글자는 textContent로 넣어 HTML 문자열을 다시 만들지 않는다.
import { diffArrays } from 'diff';

export interface ChangeSummary { hunks: number; added: number; changed: number; removed: number }

const SKIP = 'button.table-csv, .v054-del';
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

// 목록 항목은 하위 목록을 뺀 자기 글자로 비교한다(하위 항목은 따로 블록이 된다).
function ownText(el: Element): string {
  if (el.tagName !== 'LI') return norm(el.textContent);
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll(':scope > ul, :scope > ol').forEach((n) => n.remove());
  return norm(copy.textContent);
}

function signature(el: Element): string {
  const atts = Array.from(el.querySelectorAll('img[data-att-id]'))
    .filter((img) => el.tagName !== 'LI' || img.closest('li') === el)
    .map((img) => img.getAttribute('data-att-id')).join(',');
  const text = el.tagName === 'TR'
    ? Array.from(el.children).map((c) => norm(c.textContent)).join('\u001f')
    : ownText(el);
  return `${el.tagName}|${text}|${atts}`;
}

// 본문을 비교 단위 블록 목록으로 편다(문서 순서).
export function changeUnits(root: Element): Element[] {
  const out: Element[] = [];
  const list = (ul: Element) => {
    for (const li of Array.from(ul.children)) {
      if (li.tagName !== 'LI' || li.matches(SKIP)) continue;
      out.push(li);
      for (const sub of Array.from(li.children)) if (sub.tagName === 'UL' || sub.tagName === 'OL') list(sub);
    }
  };
  const walk = (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      if (el.matches(SKIP)) continue;
      if (el.tagName === 'TABLE') el.querySelectorAll('tr').forEach((tr) => { if (!tr.matches(SKIP)) out.push(tr); });
      else if (el.tagName === 'UL' || el.tagName === 'OL') list(el);
      else if (el.tagName === 'BLOCKQUOTE' && el.children.length) walk(el);
      else out.push(el);
    }
  };
  walk(root);
  return out;
}

function preview(els: Element[]): string {
  const text = els.map((e) => signature(e).split('|')[1].replace(/\u001f/g, ' · ')).filter(Boolean).join(' / ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

// 삭제 표시: 놓일 자리(표 안, 목록 안, 그 밖)에 맞는 요소로 만든다.
function deletionMark(doc: Document, anchor: Element | null, removed: Element[]): Element {
  const label = removed.length > 1 ? `삭제됨 (${removed.length}개 블록)` : '삭제됨';
  const text = preview(removed);
  const fill = (host: Element) => {
    host.classList.add('v054-del');
    host.setAttribute('title', text ? `확인 이후 삭제: ${text}` : '확인 이후 삭제된 내용');
    const tag = doc.createElement('span');
    tag.className = 'v054-del-tag';
    tag.textContent = label;
    const del = doc.createElement('del');
    del.className = 'v054-del-text';
    del.textContent = text;
    host.append(tag, del);
  };
  if (anchor?.tagName === 'TR') {
    const tr = doc.createElement('tr');
    const td = doc.createElement('td');
    td.colSpan = Math.max(1, anchor.children.length);
    fill(td);
    tr.className = 'v054-del-row';
    tr.append(td);
    return tr;
  }
  const host = doc.createElement(anchor?.tagName === 'LI' ? 'li' : 'div');
  fill(host);
  return host;
}

// root(지금 본문이 그려진 요소)에 강조를 입히고 바뀐 곳 수를 돌려준다. 바뀐 곳마다 첫 요소에 v054-hunk가 붙는다.
export function markChanges(root: HTMLElement, baselineHtml: string): ChangeSummary {
  const doc = root.ownerDocument;
  const old = new DOMParser().parseFromString(`<body>${baselineHtml}</body>`, 'text/html').body;
  const before = changeUnits(old);
  const after = changeUnits(root);
  const parts = diffArrays(before.map(signature), after.map(signature));
  const sum: ChangeSummary = { hunks: 0, added: 0, changed: 0, removed: 0 };
  let bi = 0;
  let ai = 0;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    if (!p.added && !p.removed) { bi += p.count ?? p.value.length; ai += p.count ?? p.value.length; continue; }
    // 한 덩어리 = 이어진 삭제 + 추가
    let removed: Element[] = [];
    let added: Element[] = [];
    while (k < parts.length && (parts[k].added || parts[k].removed)) {
      const n = parts[k].count ?? parts[k].value.length;
      if (parts[k].removed) { removed = removed.concat(before.slice(bi, bi + n)); bi += n; }
      else { added = added.concat(after.slice(ai, ai + n)); ai += n; }
      k++;
    }
    k--;
    sum.hunks++;
    const paired = Math.min(removed.length, added.length);
    added.forEach((el, i) => {
      el.classList.add('v054-chg', i < paired ? 'v054-chg-mod' : 'v054-chg-add');
      if (i < paired) {
        const was = preview([removed[i]]);
        if (was) el.setAttribute('title', `확인 이후 변경 · 이전: ${was}`);
      } else el.setAttribute('title', '확인 이후 추가');
      if (i === 0) el.classList.add('v054-hunk');
    });
    sum.changed += paired;
    sum.added += added.length - paired;
    const gone = removed.slice(paired);
    if (gone.length) {
      sum.removed += gone.length;
      const anchor = after[ai] ?? null;
      const last = added[added.length - 1] ?? null;
      const mark = deletionMark(doc, anchor ?? last, gone);
      if (!added.length) mark.classList.add('v054-hunk');
      if (anchor) anchor.before(mark);
      else if (last) last.after(mark);
      else root.append(mark);
    }
  }
  return sum;
}
