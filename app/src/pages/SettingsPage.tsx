// 설정창(0.7.1, Orca 142). 왼쪽 카테고리 목록, 오른쪽 내용. 카테고리와 칸은 settings/registry.ts에 등록한다.
// 주소: /settings?c=<카테고리 id>. Esc로 닫고(이전 화면), 위·아래 화살표로 카테고리를 옮긴다.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Search, X } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { IconButton } from '../components/ui/index';
import { CORE_CATEGORIES } from '../settings/categories';
import { mergeCategories, searchSettings, SETTINGS_GROUP_LABEL, type SettingsCategory, type SettingsSection } from '../settings/registry';
import '../settings/settings.css';

export { InputSettings, UpdateSettings } from '../settings/AppSettings';

/** 열린 대화상자·메뉴가 있거나 다른 곳이 이미 Esc를 처리했으면 설정창을 닫지 않는다 */
function escHandledElsewhere(e: KeyboardEvent) {
  return e.defaultPrevented || !!document.querySelector('dialog[open], details.ui-menu[open]');
}

export function SettingsPage({ categories: given }: { categories?: SettingsCategory[] } = {}) {
  const { isAdminRole } = useAuth();
  const categories = useMemo(() => mergeCategories(given ?? CORE_CATEGORIES, { isAdminRole }), [given, isAdminRole]);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const current = categories.find((c) => c.id === params.get('c')) ?? categories[0];
  const searching = query.trim().length > 0;
  const results = useMemo(() => searching ? searchSettings(categories, query) : [], [categories, query, searching]);
  const navList = searching ? results.map((r) => r.category) : categories;

  const close = () => { if (location.key === 'default') navigate('/'); else navigate(-1); };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escHandledElsewhere(e)) return;
      const el = document.activeElement as HTMLElement | null;
      // 입력 칸에 있으면 먼저 칸에서 나온다(적던 내용을 Esc 한 번에 잃지 않게)
      if (el && el !== searchRef.current && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [contenteditable="true"]')) {
        e.preventDefault();
        el.blur();
        return;
      }
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const select = (id: string, focus = false) => {
    if (searching) setQuery('');
    setParams((p) => { const n = new URLSearchParams(p); n.set('c', id); return n; }, { replace: true });
    if (focus) tabRefs.current.get(id)?.focus();
  };

  const onTabKey = (e: ReactKeyboardEvent, index: number) => {
    const last = navList.length - 1;
    const to = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (index >= last ? 0 : index + 1)
      : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (index <= 0 ? last : index - 1)
      : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (to === null) return;
    e.preventDefault();
    const target = navList[to];
    if (searching) { tabRefs.current.get(target.id)?.focus(); return; }
    select(target.id, true);
  };

  let lastGroup: string | null = null;
  return <div className="page settings-shell">
    <aside className="settings-side">
      <div className="settings-side-head">
        <h1>설정</h1>
        <IconButton className="ui-icon-button settings-close settings-close-narrow" label="설정 닫기 (Esc)" onClick={close}><X size={18} /></IconButton>
      </div>
      <label className="settings-search">
        <Search size={15} aria-hidden="true" />
        <input ref={searchRef} type="search" value={query} placeholder="설정 검색" aria-label="설정 검색"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) { e.preventDefault(); e.nativeEvent.preventDefault(); setQuery(''); }
            if (e.key === 'ArrowDown' && navList.length) { e.preventDefault(); tabRefs.current.get(navList[0].id)?.focus(); }
          }} />
      </label>
      <div className="settings-nav" role="tablist" aria-orientation="vertical" aria-label="설정 카테고리">
        {navList.map((c, i) => {
          const head = c.group !== lastGroup ? SETTINGS_GROUP_LABEL[c.group] : null;
          lastGroup = c.group;
          const active = !searching && c.id === current?.id;
          const count = searching ? results[i].sections.length : 0;
          return <div key={c.id} className="settings-nav-entry" role="presentation">
            {head && <div className="settings-nav-group" role="presentation">{head}</div>}
            <button type="button" role="tab" id={`settings-tab-${c.id}`} aria-selected={active}
              aria-controls="settings-panel" tabIndex={(searching ? i === 0 : c.id === current?.id) ? 0 : -1}
              ref={(el) => { if (el) tabRefs.current.set(c.id, el); else tabRefs.current.delete(c.id); }}
              className={`settings-tab${active ? ' active' : ''}${c.group === 'admin' ? ' admin' : ''}`}
              onClick={() => select(c.id)} onKeyDown={(e) => onTabKey(e, i)}>
              {c.Icon && <c.Icon size={16} />}<span>{c.label}</span>
              {searching && <small className="settings-tab-count">{count}</small>}
            </button>
          </div>;
        })}
      </div>
    </aside>
    <section className="settings-main" id="settings-panel" role="tabpanel"
      aria-labelledby={!searching && current ? `settings-tab-${current.id}` : undefined}
      aria-label={searching ? '설정 검색 결과' : undefined}>
      <IconButton className="ui-icon-button settings-close settings-close-wide" label="설정 닫기 (Esc)" onClick={close}><X size={18} /></IconButton>
      {searching
        ? <>
          <h2 className="settings-main-title">“{query.trim()}” 검색 결과</h2>
          {results.length === 0 && <p className="muted" role="status">맞는 설정이 없습니다. 다른 낱말로 찾아 보세요.</p>}
          {results.map(({ category, sections }) => <div key={category.id} className="settings-result">
            <h3 className="settings-result-head"><button type="button" className="settings-result-link" onClick={() => select(category.id)}>{category.label}</button></h3>
            <Sections category={category} sections={sections} />
          </div>)}
        </>
        : current && <>
          <h2 className="settings-main-title">{current.label}</h2>
          <Sections category={current} sections={current.sections} />
        </>}
    </section>
  </div>;
}

function Sections({ category, sections }: { category: SettingsCategory; sections: SettingsSection[] }) {
  if (!sections.length) return category.placeholder ? <div className="settings-placeholder">{category.placeholder}</div> : null;
  return <div className="settings-sections">
    {sections.map(({ id, Component }) => <div key={id} className="settings-section" data-section={`${category.id}.${id}`}><Component /></div>)}
  </div>;
}
