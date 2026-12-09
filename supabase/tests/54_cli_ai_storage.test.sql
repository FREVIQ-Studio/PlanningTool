-- v0.5.0 CLI S2: AI 첨부 업로드는 능력 + 업로드 예산(등록 전 객체 포함) (docs/DESIGN-ai-cli.md 6.3)
select no_plan();
select tests.put('admin', tests.create_user('s_adm', 'admin')::text);
select tests.put('ed', tests.create_user('s_ed', 'editor')::text);
select tests.put('ai', tests.create_user('s_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document_v2('{"title":"첨부 문서","content":"x","discipline":"dev"}'::jsonb)->>'id'$$));
select tests.put('issue', tests.val_as(tests.u('ed'), $$select public.create_issue('{"title":"첨부 이슈"}'::jsonb)$$));

select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.png', %L, '{"size":1000,"mimetype":"image/png"}')$$,
  tests.id('doc'), gen_random_uuid(), tests.u('ai'))), 'ok', 'AI 문서 첨부 업로드');
select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'issues/%s/%s.png', %L, '{"size":1000,"mimetype":"image/png"}')$$,
  tests.id('issue'), gen_random_uuid(), tests.u('ai'))), 'ok', 'AI 이슈 첨부 업로드');

delete from public.ai_grants where ai_user = tests.u('ai') and capability = 'attachment';
select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.png', %L, '{"size":1000}')$$,
  tests.id('doc'), gen_random_uuid(), tests.u('ai'))), '42501', 'attachment 능력이 없으면 업로드 거부');
insert into public.ai_grants (ai_user, capability) values (tests.u('ai'), 'attachment');

-- 미등록 객체 20개 → 거부
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'attachments', format('docs/%s/%s.png', tests.id('doc'), gen_random_uuid()), tests.u('ai')::text, '{"size":10}'
  from generate_series(1, 18);
select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.png', %L, '{"size":10}')$$,
  tests.id('doc'), gen_random_uuid(), tests.u('ai'))), '42501', '미등록 객체가 20개면 업로드 거부');
select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.png', %L, '{"size":10}')$$,
  tests.id('doc'), gen_random_uuid(), tests.u('ed'))), 'ok', '사람 편집자는 예산과 무관');

-- 하루 50MB: 실제 Supabase는 storage 테이블 직접 삭제를 막으므로(storage.protect_delete) 새 AI 계정으로 본다
select tests.put('ai2', tests.create_user('s_ai2', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai2'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('attachments', format('docs/%s/%s.png', tests.id('doc'), gen_random_uuid()), tests.u('ai2')::text, '{"size":52428800}');
select is(tests.try_as(tests.u('ai2'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.png', %L, '{"size":10}')$$,
  tests.id('doc'), gen_random_uuid(), tests.u('ai2'))), '42501', '하루 50MB를 넘으면 업로드 거부');
select * from finish();
