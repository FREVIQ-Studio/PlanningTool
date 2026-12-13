import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, PenLine } from 'lucide-react';
import type { CreateDocOption, Discipline, DocumentRow } from '../lib/types';
import { rpc } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { useRefresh } from '../lib/queries';
import { useDocTemplates } from '../lib/queries/v3';
import { useRun } from './ui';
import { Badge, Button, Dialog } from './ui/index';
import { templateOptions as bundledTemplates } from '../templates';
import { BLANK_CHOICE, bundledChoices, outlineOf, serverChoices, templateIcon, type TemplateChoice } from '../v3/templates';
import { disciplineChoices } from '../v3/disciplines';
import '../styles/v3/templates.css';
import { scenarioChoice } from '../scenario/model';

// 앱 기본 템플릿(서버 표가 없을 때 대신 쓴다)과 레인 B가 등록하는 캔버스 종류 (DESIGN-v2 8.6)
export const templateOptions: CreateDocOption[] = [...bundledTemplates];
export const kindOptions: CreateDocOption[] = [];

export function CreateDocumentModal({ parent, onClose }: { parent: DocumentRow | null; onClose: () => void }) {
  const { meta, canEdit } = useAuth();
  const canvasOn = !!meta?.features?.canvas;
  const server = useDocTemplates();
  const choices = useMemo(() => {
    const list = server.data ? serverChoices(server.data, kindOptions) : bundledChoices([...templateOptions, ...kindOptions]);
    return [BLANK_CHOICE, scenarioChoice, ...list].filter(({ kind }) => kind !== 'canvas' || canvasOn);
  }, [server.data, canvasOn]);
  const [optionId, setOptionId] = useState(BLANK_CHOICE.id);
  const option = choices.find((c) => c.id === optionId) ?? BLANK_CHOICE;
  const [title, setTitle] = useState('');
  const [discipline, setDiscipline] = useState<Discipline>(parent?.discipline ?? 'common');
  const [saving, setSaving] = useState(false);
  const refresh = useRefresh();
  const run = useRun();
  const nav = useNavigate();
  const docs = choices.filter((c) => c.kind === 'markdown');
  const canvases = choices.filter((c) => c.kind === 'canvas');
  const loading = server.isLoading;

  const pick = (next: TemplateChoice) => {
    if (!title.trim() || title === option.initialTitle) setTitle(next.initialTitle ?? '');
    // 하위 기획서는 부모 직군을 따른다. 최상위에서만 템플릿의 기본 직군을 쓴다
    if (!parent && next.defaultDiscipline) setDiscipline(next.defaultDiscipline);
    setOptionId(next.id);
  };

  const submit = async () => {
    if (!canEdit || !title.trim() || saving || !choices.includes(option)) return;
    setSaving(true);
    const initial = option.initialContent() || `# ${title.trim()}\n\n`;
    const id = await run(async () => option.kind === 'markdown'
      ? rpc<number>('create_document', { p_parent_id: parent?.id ?? null, p_discipline: discipline, p_title: title, p_content: initial })
      : (await rpc<{ id: number }>('create_document_v2', { p: { parent_id: parent?.id ?? null, discipline, title, content: initial, kind: option.kind } })).id,
    '기획서를 만들었습니다.');
    setSaving(false);
    if (!id) return;
    onClose();
    void refresh('document');
    nav(`/docs/${id}/edit`);
  };

  const missing = !title.trim();
  const card = (c: TemplateChoice) => {
    const Icon = templateIcon(c.icon);
    const on = c.id === option.id;
    return <button key={c.id} type="button" className={`v3-tpl-card${on ? ' on' : ''}`} aria-pressed={on} onClick={() => pick(c)}
      onDoubleClick={() => { pick(c); if (title.trim()) void submit(); }}>
      <span className="v3-tpl-icon" aria-hidden><Icon size={18} /></span>
      <span className="v3-tpl-text"><b>{c.label}</b>{c.description && <small>{c.description}</small>}</span>
      {on && <Check className="v3-tpl-check" size={16} aria-hidden />}
    </button>;
  };
  const outline = option.kind === 'markdown' ? outlineOf(option.body) : [];
  const PreviewIcon = templateIcon(option.icon);

  return <Dialog wide title={parent ? `“${parent.title}” 아래 새 기획서` : '새 기획서'} onClose={onClose}
    footer={<>
      {missing && <span className="v3-tpl-hint" role="status">제목을 입력하면 만들 수 있습니다</span>}
      <Button onClick={onClose}>취소</Button>
      <Button variant="primary" disabled={missing || saving} aria-disabled={missing || saving} onClick={submit}>{saving ? '만드는 중…' : '만들기'}</Button>
    </>}>
    <div className="v3-tpl">
      <div className="v3-tpl-pick" role="group" aria-label="템플릿">
        <section aria-label="기획서 유형">
          <h4 className="v3-tpl-section">기획서 유형</h4>
          <div className="v3-tpl-grid">{[BLANK_CHOICE,scenarioChoice].map(card)}</div>
        </section>
        <section aria-label="문서 템플릿">
          <h4 className="v3-tpl-section">문서 <Badge>마크다운</Badge></h4>
          <div className="v3-tpl-grid">{docs.slice(2).map(card)}</div>
          {loading && <p className="muted small">템플릿을 불러오는 중…</p>}
        </section>
        {canvases.length > 0 && <section aria-label="캔버스 템플릿">
          <h4 className="v3-tpl-section">캔버스 <Badge tone="info">그림판</Badge></h4>
          <div className="v3-tpl-grid">{canvases.map(card)}</div>
        </section>}
      </div>
      <aside className="v3-tpl-side">
        <div className="v3-tpl-preview" aria-live="polite">
          <div className="v3-tpl-preview-head">
            <span className="v3-tpl-icon" aria-hidden><PreviewIcon size={18} /></span>
            <div><b>{option.label}</b><small>{option.id === scenarioChoice.id ? '원고 집필' : option.kind === 'canvas' ? '캔버스' : '문서'}</small></div>
          </div>
          {option.id === scenarioChoice.id ? <p className="muted small">첫 회차의 빈 원고에서 시작합니다. 집필하면서 장면을 나누고 인물과 복선을 정리할 수 있습니다.</p> : option.kind === 'canvas'
            ? <p className="muted small">{option.description || '캔버스로 시작합니다.'} 화면 안에서 자유롭게 그리고, 기획서처럼 저장·확정합니다.</p>
            : outline.length
              ? <><p className="v3-tpl-toc-title">목차</p><ol className="v3-tpl-toc">{outline.map((o, i) => <li key={i} className={`lv${o.level}`}>{o.text}</li>)}</ol></>
              : <p className="muted small">빈 문서로 시작합니다. 제목이 첫 줄에 들어갑니다.</p>}
        </div>
        <form className="v3-tpl-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <label className="field">제목<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200}
            placeholder="예: 전투 시스템" aria-invalid={missing ? undefined : false} /></label>
          <label className="field">직군<select value={discipline} onChange={(event) => setDiscipline(event.target.value as Discipline)}>
            {disciplineChoices(discipline).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <button type="submit" hidden style={{ display: 'none' }} />
          <p className="muted small v3-tpl-note"><PenLine size={13} aria-hidden /> 만든 뒤 바로 편집 화면이 열립니다.</p>
        </form>
      </aside>
    </div>
  </Dialog>;
}
