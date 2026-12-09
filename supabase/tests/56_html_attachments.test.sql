-- v0.5.0: HTML 첨부(기획서·이슈). 크기·예산 규칙은 기존과 같다.
select no_plan();
select tests.put('admin', tests.create_user('h_adm', 'admin')::text);
select tests.put('ed', tests.create_user('h_ed', 'editor')::text);
select tests.put('vw', tests.create_user('h_vw', 'viewer')::text);
select tests.put('ai', tests.create_user('h_ai', 'viewer', 'pending')::text);
select tests.try_as(tests.u('admin'), format('select public.approve_user_v2(%L)', jsonb_build_object('user_id', tests.u('ai'), 'role', 'ai_drafter', 'delegate_of', tests.u('ed'))));
select tests.put('doc', tests.val_as(tests.u('ed'), $$select public.create_document_v2('{"title":"HTML 문서","content":"x","discipline":"dev"}'::jsonb)->>'id'$$));
select tests.put('issue', tests.val_as(tests.u('vw'), $$select public.create_issue('{"title":"HTML 이슈"}'::jsonb)$$));
select tests.put('p1', format('docs/%s/%s.html', tests.id('doc'), gen_random_uuid()));
select tests.put('p2', format('issues/%s/%s.htm', tests.id('issue'), gen_random_uuid()));

select ok((select 'text/html' = any(allowed_mime_types) from storage.buckets where id = 'attachments'), '버킷이 text/html을 허용한다');
select ok((select file_size_limit from storage.buckets where id = 'attachments') = 10485760, '크기 상한은 그대로 10MB');

select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', %L, %L, '{"size":2048,"mimetype":"text/html"}')$$, tests.id('p1'), tests.u('ed'))), 'ok', '편집자 기획서 HTML 업로드');
select is(tests.try_as(tests.u('ed'), format($$select public.register_attachment(%s, %L, '목업.html')$$, tests.id('doc'), tests.id('p1'))), 'ok', '기획서 HTML 등록');
select is((select mime from public.attachments where storage_path = tests.id('p1')), 'text/html', '등록된 MIME');

select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', %L, %L, '{"size":512,"mimetype":"text/html"}')$$, tests.id('p2'), tests.u('vw'))), 'ok', '뷰어 이슈 HTML 업로드');
select is(tests.try_as(tests.u('vw'), format($$select public.register_issue_attachment(%s, %L, '재현.htm')$$, tests.id('issue'), tests.id('p2'))), 'ok', '이슈 HTML 등록');

select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.js', %L, '{"size":10}')$$, tests.id('doc'), gen_random_uuid(), tests.u('ed'))), '42501', '.js는 거부');
select is(tests.try_as(tests.u('ed'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'docs/%s/%s.svg', %L, '{"size":10}')$$, tests.id('doc'), gen_random_uuid(), tests.u('ed'))), '42501', '.svg는 거부');
select is(tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'issues/%s/%s.pdf', %L, '{"size":10}')$$, tests.id('issue'), gen_random_uuid(), tests.u('vw'))), '42501', '이슈에 PDF는 여전히 거부');

-- 이슈 경로에 HTML 확장자로 올렸지만 MIME이 다르면 등록 거부
select tests.put('p3', format('issues/%s/%s.html', tests.id('issue'), gen_random_uuid()));
select tests.try_as(tests.u('vw'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', %L, %L, '{"size":10,"mimetype":"application/javascript"}')$$, tests.id('p3'), tests.u('vw')));
select is(tests.try_as(tests.u('vw'), format($$select public.register_issue_attachment(%s, %L, 'x.html')$$, tests.id('issue'), tests.id('p3'))), 'PT422', 'MIME이 이미지·HTML이 아니면 등록 거부');

-- AI: attachment 능력과 업로드 예산 안에서 HTML도 올린다
select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'issues/%s/%s.html', %L, '{"size":100,"mimetype":"text/html"}')$$, tests.id('issue'), gen_random_uuid(), tests.u('ai'))), 'ok', 'AI 이슈 HTML 업로드');
delete from public.ai_grants where ai_user = tests.u('ai') and capability = 'attachment';
select is(tests.try_as(tests.u('ai'), format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('attachments', 'issues/%s/%s.html', %L, '{"size":100,"mimetype":"text/html"}')$$, tests.id('issue'), gen_random_uuid(), tests.u('ai'))), '42501', 'attachment 능력이 없으면 AI HTML 업로드 거부');
select * from finish();
