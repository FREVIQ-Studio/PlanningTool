import { rpc, select } from '../../lib/api'
import { supabase } from '../../lib/supabase'
import { prepareUpload } from '../../lib/image'
import { permissions } from '../../lib/perm'
import { appVersion } from '../../lib/native'
import { compareVersion } from '../../lib/format'
import type { AppMeta, DocumentRow, MyProfile, Revision, RevisionListRow, SyncState } from '../../lib/types'
import { emitAppEvent } from '../../lib/events'

export async function writer() {
  const [profile, meta, version, sync] = await Promise.all([
    rpc<MyProfile[]>('get_my_profile'),
    select<AppMeta>((s) => s.from('app_meta').select('*').single()),
    appVersion(),
    rpc<SyncState>('get_sync_state', { p_since: 0 }),
  ])
  const me = profile[0]
  if (
    !me ||
    me.must_change_password ||
    !permissions(
      me,
      compareVersion(version, meta.min_app_version) < 0 ||
        (sync?.usage_level === 'danger' && me.role !== 'admin'),
    ).canEdit
  )
    throw Error('편집 권한이나 앱 버전을 확인하세요.')
  return me.id
}
export async function list() {
  const uid = await writer()
  const docs = await select<DocumentRow[]>((s) =>
    s.from('v_documents').select('id,title').is('deleted_at', null).eq('kind', 'markdown').order('title'),
  )
  return { uid, docs }
}
export function revisions(id: number) {
  return select<RevisionListRow[]>((s) =>
    s
      .from('v_revisions')
      .select('id,rev_no,version_no,created_by_name')
      .eq('document_id', id)
      .order('rev_no', { ascending: false }),
  )
}
export function load(id: number, revision: number) {
  return select<Revision>((s) =>
    s
      .from('doc_revisions')
      .select('id,title,rev_no,content,document_id')
      .eq('id', revision)
      .eq('document_id', id)
      .single(),
  )
}
export async function save(uid: string, base: Revision, content: string) {
  if ((await writer()) !== uid) throw Error()
  const r = await rpc<{ rev_no: number }>('save_document', {
    p_id: base.document_id,
    p_base_rev_no: base.rev_no,
    p_title: base.title,
    p_content: content,
    p_change_note: 'AI 스튜디오 · 집필',
  })
  emitAppEvent({ type: 'doc:saved', docId: base.document_id, revNo: r.rev_no })
  return r.rev_no
}
export async function upload(uid: string, id: number, file: File) {
  const { blob, ext, mime } = await prepareUpload(file)
  if ((await writer()) !== uid) throw Error()
  const path = 'docs/' + id + '/' + crypto.randomUUID() + '.' + ext
  const { error } = await supabase.storage
    .from('attachments')
    .upload(path, blob, { contentType: mime, upsert: false })
  if (error) throw Error()
  const att = await rpc<string>('register_attachment', {
    p_document_id: id,
    p_storage_path: path,
    p_original_name: file.name,
  })
  return '![AI 이미지](att:' + att + ')'
}
