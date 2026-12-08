import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FileText } from 'lucide-react';
import { DISCIPLINE } from '../lib/format';
import type { CreateDocOption, Discipline, DocumentRow } from '../lib/types';
import { rpc } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { useRefresh } from '../lib/queries';
import { useRun } from './ui';
import { Button, Dialog } from './ui/index';
import { templateOptions as bundledTemplates } from '../templates';

export const templateOptions: CreateDocOption[] = [...bundledTemplates];
export const kindOptions: CreateDocOption[] = [];
const blank: CreateDocOption = { id: 'empty', label: '빈 기획서', kind: 'markdown', initialContent: () => '' };

export function CreateDocumentModal({ parent, onClose }: { parent: DocumentRow | null; onClose: () => void }) {
  const { meta, canEdit } = useAuth();
  const choices = [blank, ...templateOptions, ...kindOptions].filter(({ kind }) => kind !== 'canvas' || meta?.features?.canvas);
  const [option, setOption] = useState(blank);
  const [title, setTitle] = useState('');
  const [discipline, setDiscipline] = useState<Discipline>(parent?.discipline ?? 'common');
  const [saving, setSaving] = useState(false);
  const refresh = useRefresh();
  const run = useRun();
  const nav = useNavigate();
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
    void refresh();
    nav(`/docs/${id}/edit`);
  };
  return <Dialog title={parent ? `“${parent.title}” 아래 새 기획서` : '새 기획서'}
    onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={!title.trim() || saving} onClick={submit}>만들기</Button></>}>
    {choices.length > 1 && <div className="a-template-options" role="group" aria-label="기획서 종류">
      {choices.map((next) => <Button key={next.id} aria-pressed={option.id === next.id} onClick={() => {
        setOption(next);
        if (!title.trim() || title === option.initialTitle) setTitle(next.initialTitle ?? '');
      }}>{next.label}</Button>)}
    </div>}
    {choices.length === 1 && <p className="row gap"><FileText size={17} /> 마크다운</p>}
    <form className="a-template-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="field">제목<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} /></label>
      <label className="field">직군<select value={discipline} onChange={(event) => setDiscipline(event.target.value as Discipline)}>
        {Object.entries(DISCIPLINE).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button type="submit" hidden />
    </form>
  </Dialog>;
}
