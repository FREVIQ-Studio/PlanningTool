# Folio 서버 설치 시험(docs/design/folio-server-design.md 3, 5, 6): 배포물에 postgrest.exe가 있으면
# PostgreSQL·PostgREST·FolioServer 서비스, 권한, Caddy 경로, DB 준비(initdb → 역할 → 마이그레이션), 백업 설정, 복구·업데이트·되돌리기가 더해진다.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe 'Folio 서버 순수 함수' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        foreach ($f in $script:FmLibFiles) { . $f }
        $script:ctx = New-FmContext -InstallRoot 'C:\FolioMessenger' -Mode 'dryrun'
        $script:cfg = [ordered]@{
            public_ip = '203.0.113.10'; external_port = 8443; server_port = 8443; internal_port = 8787; lan_ip = $null
            data_dir = 'D:\Folio Data'; cloud_dir = 'C:\Users\홍길동\My Drive\Folio 백업'; tls_mode = 'pinned'; limits = [ordered]@{ storage_max_gb = 50 }
        }
    }
    AfterEach { Set-FmFolioEnabled $false; Set-FmVoiceEnabled $false }

    It '꺼져 있으면 서비스·규칙·Caddyfile·서버 설정이 예전과 같다' {
        Set-FmFolioEnabled $false
        Assert-Equal 3 $script:FmServiceNames.Count
        Assert-Equal 3 @(Get-FmServiceSpecs $script:ctx.Paths $script:cfg.data_dir).Count
        Assert-Equal 3 @(Get-FmFirewallSpecs $script:cfg).Count
        $t = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'S'
        Assert-NotMatch $t '@folio'
        Assert-NotMatch $t 'handle'
        $c = [ordered]@{ internal_port = 8787; data_dir = 'D:\x'; folio = @{ x = 1 } }
        Set-FmServerKeys $c
        Assert-False $c.Contains('folio') 'Folio가 꺼지면 서버 설정에서 folio를 뺀다'
    }

    It '켜면 서비스 여섯: 시작은 DB → PostgREST → FolioServer가 맨 앞, 멈춤은 Caddy 앞에 서버들·DB는 맨 끝' {
        Set-FmFolioEnabled $true
        Set-FmFolioEnabled $true
        Assert-Equal 'FolioMessenger,FolioMessengerCaddy,FolioMessengerBackup,FolioPostgres,FolioPostgREST,FolioServer' ($script:FmServiceNames -join ',')
        Assert-Equal 'FolioPostgres,FolioPostgREST,FolioServer,FolioMessenger,FolioMessengerCaddy,FolioMessengerBackup' ($script:FmStartOrder -join ',')
        Assert-Equal 'FolioMessengerBackup,FolioMessenger,FolioServer,FolioPostgREST,FolioMessengerCaddy,FolioPostgres' ($script:FmStopOrder -join ',')
        Set-FmVoiceEnabled $true
        Assert-Equal 'FolioPostgres,FolioPostgREST,FolioServer,FolioMessenger,FolioLiveKit,FolioMessengerCaddy,FolioMessengerBackup' ($script:FmStartOrder -join ',')
        Assert-Equal 'FolioMessengerBackup,FolioMessenger,FolioLiveKit,FolioServer,FolioPostgREST,FolioMessengerCaddy,FolioPostgres' ($script:FmStopOrder -join ',')
        Assert-Equal 8 $script:FmRuleNames.Count
    }

    It '서비스 설정: PostgreSQL은 pg_ctl runservice(sc.exe 직접), PostgREST는 PATH에 pgsql\bin, 둘 다 DB에 의존' {
        Set-FmFolioEnabled $true
        $specs = @(Get-FmServiceSpecs $script:ctx.Paths $script:cfg.data_dir)
        $pg = $specs | Where-Object { $_.Name -eq 'FolioPostgres' }
        Assert-Equal 'native' $pg.Kind
        Assert-Equal 'C:\FolioMessenger\pgsql\bin\pg_ctl.exe' $pg.Exe
        Assert-Equal 'runservice -N FolioPostgres -D "D:\Folio Data\folio\pg" -w' (ConvertTo-FmArgString $pg.Arguments)
        $rest = $specs | Where-Object { $_.Name -eq 'FolioPostgREST' }
        Assert-Equal 'winsw' $rest.Kind
        Assert-Equal 'C:\FolioMessenger\bin\postgrest.exe' $rest.Exe
        Assert-Equal 'C:\FolioMessenger\config\folio\postgrest.conf' (ConvertTo-FmArgString $rest.Arguments)
        Assert-Match $rest.Env.PATH '^C:\\FolioMessenger\\pgsql\\bin;'
        $fo = $specs | Where-Object { $_.Name -eq 'FolioServer' }
        Assert-Equal 'folio-serve --config C:\FolioMessenger\config\folio\folio.json --exit-with-parent' (ConvertTo-FmArgString $fo.Arguments)
        Assert-Equal 'C:\FolioMessenger\bin\folio-messenger.exe' $fo.Exe
        $xml = New-FmWinswXml $rest
        Assert-Match $xml '<depend>FolioPostgres</depend>'
        Assert-Match $xml '<env name="PATH" value="C:\\FolioMessenger\\pgsql\\bin;'
        Assert-NotMatch (New-FmWinswXml ((Get-FmServiceSpecs $script:ctx.Paths $script:cfg.data_dir)[0])) '<depend>'
        Assert-True (Test-FmOwnedServicePath 'FolioPostgres' '"C:\FolioMessenger\pgsql\bin\pg_ctl.exe" runservice -N FolioPostgres')
        Assert-False (Test-FmOwnedServicePath 'FolioPostgres' '"C:\Program Files\PostgreSQL\17\bin\postgres.exe"') '다른 PostgreSQL 서비스는 건드리지 않는다'
    }

    It '방화벽: Folio 서비스 셋의 나가는 연결만 막는다(받는 규칙 없음)' {
        Set-FmFolioEnabled $true
        $fw = @(Get-FmFirewallSpecs $script:cfg | Where-Object { $_.Name -like 'FolioPostgres*' -or $_.Name -like 'FolioPostgREST*' -or $_.Name -like 'FolioServer*' })
        Assert-Equal 3 $fw.Count
        foreach ($x in $fw) { Assert-Equal 'Outbound' $x.Direction; Assert-Equal 'Block' $x.Action; Assert-Equal '' $x.Program }
        Assert-Equal 'FolioServer' ($fw | Where-Object { $_.Name -eq 'FolioServer-Out-Block' }).Service
    }

    It 'Caddyfile: Folio 다섯 경로는 127.0.0.1:8090(프록시 비밀 없음, 접속 주소로 X-Forwarded-For), 나머지는 메신저' {
        Set-FmFolioEnabled $true
        $t = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'SECRET-123'
        Assert-Match $t '(?m)^\t@folio path /rest/v1\* /auth/v1\* /storage/v1\* /realtime/v1\* /functions/v1\*\r?$'
        $fh = [regex]::Match($t, '(?ms)handle @folio \{.*?\n\t\}').Value
        Assert-Match $fh 'max_size 60MiB'
        Assert-Match $fh 'reverse_proxy 127\.0\.0\.1:8090 \{'
        Assert-Match $fh 'header_up X-Forwarded-For \{remote_host\}'
        Assert-NotMatch $fh 'SECRET-123' 'FolioServer에는 프록시 비밀을 보내지 않는다'
        Assert-Match $t '(?ms)handle \{\s*request_body \{\s*max_size 26MiB\s*\}\s*reverse_proxy 127\.0\.0\.1:8787 \{\s*header_up X-Folio-Proxy-Secret "SECRET-123"'
        Assert-Equal ([regex]::Matches($t, '\{').Count) ([regex]::Matches($t, '\}').Count) '괄호 짝'
        Set-FmVoiceEnabled $true
        $t2 = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'S'
        Assert-Match $t2 'handle @folio'
        Assert-Match $t2 'handle /rtc\*'
        Assert-Equal 1 ([regex]::Matches($t2, '(?m)^\thandle \{').Count) '메신저 기본 경로는 하나'
        Assert-Equal ([regex]::Matches($t2, '\{').Count) ([regex]::Matches($t2, '\}').Count)
    }

    It '폴더 권한: 메신저는 Folio 설정·DB·첨부에 권한이 없고, 접속 주소 파일은 그 역할을 쓰는 서비스 하나만 읽는다' {
        Set-FmFolioEnabled $true
        $plan = Get-FmAclPlan -Paths $script:ctx.Paths -DataDir $script:cfg.data_dir -CloudBackupDir 'C:\x\FolioMessenger'
        $s = Get-FmSids
        $get = { param($p) $plan | Where-Object { $_.Path -eq $p } }
        $fc = & $get 'C:\FolioMessenger\config\folio'
        Assert-True $fc.Protected 'config\folio는 상속을 끊는다(메신저가 config에서 물려받지 않게)'
        Assert-Equal 0 @($fc.Aces | Where-Object { $_.Sid -eq $s.Messenger }).Count
        Assert-Equal 'All' @($fc.Aces | Where-Object { $_.Sid -eq $s.Backup })[0].Scope '백업 서비스가 설정 폴더를 담는다'
        $db = & $get 'C:\FolioMessenger\config\folio-db'
        Assert-True $db.Protected
        Assert-Equal 0 @($db.Aces | Where-Object { $_.Sid -eq $s.Messenger -or $_.Scope -ne 'This' -and $_.Sid -notin @($script:SidSystem, $script:SidAdmins) }).Count '폴더는 지나가기만'
        foreach ($pair in @(@('authenticator.url', $s.Rest), @('folio_server.url', $s.Folio), @('folio_backup.url', $s.Backup))) {
            $f = & $get "C:\FolioMessenger\config\folio-db\$($pair[0])"
            Assert-True $f.Protected $pair[0]
            $svc = @($f.Aces | Where-Object { $_.Sid -notin @($script:SidSystem, $script:SidAdmins) })
            Assert-Equal 1 $svc.Count $pair[0]
            Assert-Equal $pair[1] $svc[0].Sid $pair[0]
        }
        $pgd = & $get 'D:\Folio Data\folio\pg'
        Assert-True $pgd.Protected
        Assert-Equal "$($script:SidSystem),$($script:SidAdmins),$($s.Pg)" (@($pgd.Aces | ForEach-Object { $_.Sid }) -join ',') 'DB 클러스터는 PostgreSQL 서비스만(백업도 못 읽는다)'
        $st = & $get 'D:\Folio Data\folio\storage'
        Assert-Equal 'Modify' @($st.Aces | Where-Object { $_.Sid -eq $s.Folio })[0].Rights
        $jwt = & $get 'C:\FolioMessenger\config\folio\jwt-secret'
        Assert-Equal 2 @($jwt.Aces | Where-Object { $_.Sid -eq $s.Folio -or $_.Sid -eq $s.Rest }).Count
        $pgsql = & $get 'C:\FolioMessenger\pgsql'
        Assert-Equal 1 @($pgsql.Aces | Where-Object { $_.Sid -eq $script:SidUsers -and $_.Rights -eq 'ReadExecute' }).Count 'initdb 제한 토큰이 자기 파일을 읽는다'
        foreach ($item in $plan) {
            if ($item.Path -like 'C:\FolioMessenger\config\folio*' -or $item.Path -like 'D:\Folio Data\folio*') {
                Assert-Equal 0 @($item.Aces | Where-Object { $_.Sid -eq $s.Messenger }).Count "메신저 권한: $($item.Path)"
            }
        }
    }

    It '공개 키(anon JWT): 같은 비밀이면 같은 값, PostgREST로 확인한 값과 같다' {
        $k = New-FmAnonKey 'abcdefghijklmnopqrstuvwxyz0123456789ABCD'
        Assert-Equal 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJmb2xpbyIsInJvbGUiOiJhbm9uIn0.ZbCi0Wqmbicqm1ABNbUVEa6AVXaBENr4baNJZjXIKas' $k
        Assert-False ((New-FmAnonKey 'another-secret-0123456789abcdefghijkl') -eq $k)
    }

    It 'PostgREST·PostgreSQL 설정: 비밀은 @파일, 127.0.0.1에서만, scram 접속만' {
        $c = New-FmPostgrestConf $script:ctx.Paths
        Assert-Match $c '(?m)^db-uri = "@C:/FolioMessenger/config/folio-db/authenticator\.url"\r?$'
        Assert-Match $c '(?m)^jwt-secret = "@C:/FolioMessenger/config/folio/jwt-secret"\r?$'
        Assert-Match $c '(?m)^server-host = "127\.0\.0\.1"\r?$'
        Assert-Match $c '(?m)^server-port = 3000\r?$'
        Assert-Match $c '(?m)^jwt-aud = "authenticated"\r?$'
        $pg = New-FmPgConf $script:ctx.Paths
        Assert-Match $pg "(?m)^listen_addresses = '127\.0\.0\.1'\r?$"
        Assert-Match $pg "(?m)^log_directory = 'C:/FolioMessenger/logs/postgres'\r?$"
        $hba = New-FmPgHba
        $rules = @($hba -split "`r?`n" | Where-Object { $_ -and $_ -notmatch '^#' })
        Assert-Equal 2 $rules.Count
        foreach ($l in $rules) { Assert-Match $l '^host\s+all\s+all\s+(127\.0\.0\.1/32|::1/128)\s+scram-sha-256$' }
    }

    It '서버 설정의 folio: 백업이 쓰는 경로만(비밀 값 없음), folio.json은 파일 경로만' {
        Set-FmFolioEnabled $true
        $c = [ordered]@{ internal_port = 8787; data_dir = 'D:\Folio Data' }
        Set-FmServerKeys $c
        Assert-Equal 'C:\FolioMessenger\pgsql\bin' $c.folio.pg_bin
        Assert-Equal 'C:\FolioMessenger\config\folio-db\folio_backup.url' $c.folio.backup_db_url_file
        Assert-Equal 'D:\Folio Data\folio\storage' $c.folio.storage_dir
        Assert-Equal 'C:\FolioMessenger\config\folio' $c.folio.config_dir
        $j = New-FmFolioJson -Config $script:cfg -Paths $script:ctx.Paths -AnonKey 'ANON' -Ticket $null
        Assert-Equal 8090 $j.listen.port
        Assert-Equal 'C:\FolioMessenger\config\folio-db\folio_server.url' $j.db_url_file
        Assert-Equal 'http://127.0.0.1:3000' $j.postgrest_url
        Assert-Equal 'D:\Folio Data\folio\storage' $j.storage_dir
        Assert-Equal $null $j.functions.messenger_ticket
    }
}

Describe 'Folio 서버 포함 설치·운영 (test 방식)' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        $script:E = New-FmTestEnv -Version '0.6.0' -Folio
        # 메신저 티켓 개인 키(가짜 PEM)를 응답 파일로 넘긴다
        $script:KeyFile = Join-Path $script:E.Root '받은 키\messenger-ticket.pem'
        New-Item -ItemType Directory -Path (Split-Path -Parent $script:KeyFile) -Force | Out-Null
        [System.IO.File]::WriteAllText($script:KeyFile, "-----BEGIN PRIVATE KEY-----`nTICKETKEYSTUB0123456789`n-----END PRIVATE KEY-----`n")
        $a = Get-Content -LiteralPath $script:E.Answers -Raw -Encoding UTF8 | ConvertFrom-Json
        $a | Add-Member -NotePropertyName folio_ticket_key_file -NotePropertyValue $script:KeyFile
        [System.IO.File]::WriteAllText($script:E.Answers, ($a | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
        $script:Calls = "$($script:E.Fake).calls"
        function script:Get-Calls { if (Test-Path -LiteralPath $script:Calls) { return @([System.IO.File]::ReadAllLines($script:Calls)) } else { return @() } }
        function script:Clear-Calls { if (Test-Path -LiteralPath $script:Calls) { Remove-Item -LiteralPath $script:Calls -Force } }
        # 새 마이그레이션이 하나 더 든 업데이트 배포물(0.6.1, 0.6.2)
        function script:New-FolioUpdate([string] $Version) {
            $rel = Get-FmStubRelease $Version -Folio -NoPgsql
            [System.IO.File]::WriteAllText((Join-Path $rel.Layout "folio\migrations\29991231000001_test_$($Version.Replace('.', '_')).sql"), 'select 1;')
            Remove-Item -LiteralPath $rel.Zip -Force
            Compress-Archive -Path (Join-Path $rel.Layout '*') -DestinationPath $rel.Zip
            [System.IO.File]::WriteAllText($rel.Sig, 'stub-signature ' + (Get-FmFileHashHex $rel.Zip))
            return $rel
        }
    }
    AfterAll { Remove-FmTestDir $script:E.Root }

    It '처음 설치: initdb → 역할 비밀번호(부트스트랩) → 마이그레이션 → 설정 검증, 서비스 여섯, 검증 9항목 통과' {
        $r = Invoke-FmInstall $script:E -WithPassword
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '== 4b\. Folio 서버'
        Assert-Match $r.Out '통과 9 · 경고 0 · 실패 0'
        Assert-Match $r.Out '13\s+\[통과\] Folio 서버'
        $root = $script:E.InstallRoot
        $calls = @(Get-Calls | ForEach-Object { ($_ -split ' ')[0..1] -join ' ' } | Where-Object { $_ -match '^(initdb|folio-messenger folio-)' })
        Assert-Equal 'initdb -D,folio-messenger folio-db-passwords,folio-messenger folio-db-migrate,folio-messenger folio-check-config' ($calls -join ',')
        Assert-Match ((Get-Calls | Where-Object { $_ -like 'folio-messenger folio-db-passwords*' }) -join '') '--bootstrap .*folio\\db\\bootstrap\.sql'
        Assert-NotMatch ((Get-Calls) -join "`n") '--pwfile=[^ ]*FolioMessenger' 'initdb 비밀번호 파일은 설치 폴더가 아니라 임시 폴더에 잠시 둔다'
        # 파일
        $pg = Join-Path $script:E.Data 'folio\pg'
        Assert-True (Test-Path -LiteralPath (Join-Path $pg 'PG_VERSION'))
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $pg 'postgresql.conf'))) "include = 'postgresql\.folio\.conf'"
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $pg 'postgresql.folio.conf'))) "listen_addresses = '127\.0\.0\.1'"
        Assert-Equal 0 @(Get-ChildItem -LiteralPath ([System.IO.Path]::GetTempPath()) -Filter 'folio-initdb-*' -ErrorAction SilentlyContinue).Count 'initdb 비밀번호 파일을 지웠다'
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\storage'))
        $jwt = ([System.IO.File]::ReadAllText((Join-Path $root 'config\folio\jwt-secret'))).Trim()
        Assert-True ($jwt.Length -ge 32)
        $fj = Get-Content -LiteralPath (Join-Path $root 'config\folio\folio.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        . (Join-Path $script:OpsDir 'fm-spec.ps1')
        Assert-Equal (New-FmAnonKey $jwt) $fj.anon_key 'anon 키는 JWT 비밀로 서명'
        Assert-Equal (Join-Path $root 'config\folio\messenger-ticket.pem') $fj.functions.messenger_ticket.private_key_file
        Assert-Equal 'test-1' $fj.functions.messenger_ticket.kid
        Assert-Equal 'folio-messenger:test' $fj.functions.messenger_ticket.aud
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $root 'config\folio\postgrest.conf'))) 'db-uri = "@'
        foreach ($role in @('postgres', 'authenticator', 'folio_server', 'folio_backup')) { Assert-True (Test-Path -LiteralPath (Join-Path $root "config\folio-db\$role.url")) $role }
        $cfg = Get-Content -LiteralPath (Join-Path $root 'config\config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        Assert-Equal (Join-Path $root 'config\folio-db\folio_backup.url') $cfg.folio.backup_db_url_file
        Assert-Equal (Join-Path $root 'pgsql\bin') $cfg.folio.pg_bin
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $root 'caddy\Caddyfile'))) 'handle @folio'
        # 가짜 PC: 서비스·의존·시작 순서·규칙
        $s = Read-FmFakeState $script:E
        Assert-Equal 6 @($s.services.PSObject.Properties).Count
        Assert-Equal 'native' $s.services.FolioPostgres.kind
        Assert-Match $s.services.FolioPostgres.path 'pg_ctl\.exe" runservice -N FolioPostgres -D "'
        Assert-Equal 'NT SERVICE\FolioServer' $s.services.FolioServer.account
        Assert-Equal 'FolioPostgres' (@($s.services.FolioServer.depends) -join ',')
        foreach ($n in @('FolioPostgres', 'FolioPostgREST', 'FolioServer')) { Assert-Equal 'Running' $s.services.$n.status $n }
        $starts = @($s.log | Where-Object { $_ -like 'start *' })
        Assert-Equal 'start FolioPostgres,start FolioMessengerCaddy,start FolioPostgREST,start FolioServer,start FolioMessenger,start FolioMessengerBackup' ($starts -join ',') 'DB는 4b에서, 나머지는 8단계에서 DB 다음'
        foreach ($rn in @('FolioPostgres-Out-Block', 'FolioPostgREST-Out-Block', 'FolioServer-Out-Block')) { Assert-Equal 'Block' $s.firewall.$rn.Action $rn }
        # 비밀은 화면·로그·설정에 없다
        $adminPw = ([System.IO.File]::ReadAllText((Join-Path $root 'config\folio-db\admin.password'))).Trim()
        foreach ($secret in @($jwt, $adminPw)) {
            Assert-False ($r.Out.Contains($secret)) '화면에 비밀'
            Assert-False ([System.IO.File]::ReadAllText((Join-Path $root 'config\config.json')).Contains($secret)) '설정에 비밀'
            foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $root 'logs') -Recurse -File)) { Assert-False ([System.IO.File]::ReadAllText($f.FullName).Contains($secret)) "로그에 비밀: $($f.Name)" }
        }
    }

    It '다시 실행하면 수리: initdb·비밀·티켓 키는 그대로, 마이그레이션은 건너뛴다' {
        $root = $script:E.InstallRoot
        $before = @((Get-FmFileHashHex (Join-Path $root 'config\folio\jwt-secret')), (Get-FmFileHashHex (Join-Path $root 'config\folio-db\admin.password')), (Get-FmFileHashHex (Join-Path $root 'config\folio\folio.json')))
        Clear-Calls
        $r = Invoke-FmInstall $script:E
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '메신저 티켓 키가 이미 있습니다'
        Assert-Match $r.Out 'Folio DB 마이그레이션: 새로 0개'
        Assert-Equal 0 @(Get-Calls | Where-Object { $_ -like 'initdb *' }).Count
        $after = @((Get-FmFileHashHex (Join-Path $root 'config\folio\jwt-secret')), (Get-FmFileHashHex (Join-Path $root 'config\folio-db\admin.password')), (Get-FmFileHashHex (Join-Path $root 'config\folio\folio.json')))
        Assert-Equal ($before -join ',') ($after -join ',')
    }

    It 'status는 Folio 서비스까지, 백업을 하고 복구하면 DB 클러스터는 두고 덤프로 Folio DB를 되살린 뒤 평문 덤프를 지운다' {
        $r = Invoke-FmMessenger $script:E @('status')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'FolioServer\s+Running'
        $r = Invoke-FmMessenger $script:E @('backup')
        Assert-Equal 0 $r.Code $r.Out
        $date = (Get-Date).ToString('yyyy-MM-dd')
        Remove-Item -LiteralPath (Join-Path $script:E.InstallRoot 'config\folio\messenger-ticket.pem') -Force   # 새 PC처럼: 티켓 키는 백업에서 가져온다
        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('restore', '--date', $date, '--confirm', 'RESTORE') @{ FM_BACKUP_PASSWORD = $script:E.Password }
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'Folio DB를 되살렸습니다'
        $restoreCall = @(Get-Calls | Where-Object { $_ -like 'folio-messenger folio-restore-db*' })
        Assert-Equal 1 $restoreCall.Count
        Assert-Match $restoreCall[0] ([regex]::Escape((Join-Path $script:E.Data 'folio\folio.dump')))
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\folio.dump')) '평문 덤프를 지운다'
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\pg\PG_VERSION')) 'DB 클러스터 폴더는 제자리'
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\storage\attachments\docs\1\a.png')) '첨부를 되살렸다'
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\config')) '풀어 낸 설정(평문 비밀)은 데이터 폴더에 두지 않는다'
        $kept = @(Get-ChildItem -LiteralPath (Join-Path $script:E.InstallRoot 'state') -Directory -Filter 'folio-restored-config-*')
        Assert-Equal 1 $kept.Count
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $script:E.InstallRoot 'config\folio\messenger-ticket.pem'))) 'restored' '없던 티켓 키는 백업에서 가져온다'
        $calls = @(Get-Calls | ForEach-Object { ($_ -split ' ')[1] } | Where-Object { $_ -like 'folio-*' })
        Assert-Equal 'folio-restore-db,folio-db-passwords,folio-db-migrate' ($calls -join ',') '되살린 뒤 마이그레이션을 맞춘다'
        $s = Read-FmFakeState $script:E
        foreach ($n in @('FolioPostgres', 'FolioPostgREST', 'FolioServer', 'FolioMessenger')) { Assert-Equal 'Running' $s.services.$n.status $n }
    }

    It 'folio-import: 이전 묶음을 빈 서버에 넣고 마이그레이션·시작·점검, 평문 작업 폴더는 지운다. 점검 실패·비어 있지 않음·틀린 암호는 실패로 알린다' {
        $bundle = Join-Path $script:E.Root 'bundle'
        New-Item -ItemType Directory -Force -Path $bundle | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $bundle 'manifest.json.age'), 'age-encryption.org/v1 stub')
        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $bundle, '--confirm', 'IMPORT') @{ FM_BACKUP_PASSWORD = $script:E.Password }
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '가져왔습니다: 표 37개, 행 2136개, 첨부 1개\(원본 stub\.pooler\.example\)'
        Assert-Match $r.Out '가져온 뒤 점검'
        Assert-False ($r.Out.Contains($script:E.Password)) '화면에 백업 암호'
        $calls = @(Get-Calls | ForEach-Object { ($_ -split ' ')[1] } | Where-Object { $_ -like 'folio-*' })
        Assert-Equal 'folio-import,folio-db-passwords,folio-db-migrate' ($calls -join ',') '넣은 뒤 이 릴리스의 마이그레이션을 맞춘다'
        $ic = @(Get-Calls | Where-Object { $_ -like 'folio-messenger folio-import*' })[0]
        Assert-Match $ic '--recovery .*FolioMessenger\\recovery-key\.age'
        Assert-Match $ic ('--storage-dir ' + [regex]::Escape((Join-Path $script:E.Data 'folio\storage')))
        Assert-NotMatch $ic ([regex]::Escape($script:E.Password)) '암호는 명령줄에 없다'
        Assert-Equal 0 @(Get-ChildItem -LiteralPath (Join-Path $script:E.InstallRoot 'state') -Directory -Filter 'folio-import-*').Count '풀어 낸 평문 작업 폴더를 지운다'
        $s = Read-FmFakeState $script:E
        foreach ($n in @('FolioPostgres', 'FolioPostgREST', 'FolioServer', 'FolioMessenger')) { Assert-Equal 'Running' $s.services.$n.status $n }
        # 점검 실패
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $bundle, '--confirm', 'IMPORT') @{ FM_BACKUP_PASSWORD = $script:E.Password; FM_STUB_FOLIO_IMPORT = 'mismatch' }
        Assert-Equal 1 $r.Code $r.Out
        Assert-Match $r.Out '행 수 다름: public\.documents'
        Assert-Match $r.Out '점검을 통과하지 못했습니다'
        # 이미 데이터가 있는 서버
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $bundle, '--confirm', 'IMPORT') @{ FM_BACKUP_PASSWORD = $script:E.Password; FM_STUB_FOLIO_IMPORT = 'notempty' }
        Assert-Equal 1 $r.Code $r.Out
        Assert-Match $r.Out '비어 있지 않습니다'
        Assert-Match $r.Out 'DB와 첨부는 바꾸지 않았습니다'
        # 틀린 암호, 묶음이 아닌 폴더, 확인 낱말 없음
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $bundle, '--confirm', 'IMPORT') @{ FM_BACKUP_PASSWORD = 'wrong-password-123' }
        Assert-Equal 1 $r.Code $r.Out
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $script:E.Root, '--confirm', 'IMPORT') @{ FM_BACKUP_PASSWORD = $script:E.Password }
        Assert-Equal 2 $r.Code $r.Out
        Assert-Match $r.Out '이전 묶음 폴더가 아닙니다'
        $r = Invoke-FmMessenger $script:E @('folio-import', '--source', $bundle) @{ FM_BACKUP_PASSWORD = $script:E.Password }
        Assert-Equal 2 $r.Code $r.Out
        $s = Read-FmFakeState $script:E
        foreach ($n in @('FolioPostgREST', 'FolioServer')) { Assert-Equal 'Running' $s.services.$n.status "실패 뒤에도 다시 켠다: $n" }
    }

    It 'update: Folio DB 사본 → 교체 → 새 마이그레이션 → 시작, 되돌리면 사본으로 Folio DB와 마이그레이션 파일을 되돌린다' {
        $rel = New-FolioUpdate '0.6.1'
        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('update', $rel.Zip, '--yes')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'Folio DB 마이그레이션: 새로 1개'
        $calls = @(Get-Calls | ForEach-Object { ($_ -split ' ')[1] } | Where-Object { $_ -like 'folio-*' })
        Assert-Equal 'folio-dump-db,folio-db-passwords,folio-db-migrate' ($calls -join ',')
        $state = Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'state\update.json') -Raw | ConvertFrom-Json
        Assert-True $state.folio_migrated
        Assert-True (Test-Path -LiteralPath $state.folio_snapshot)
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'bin\previous\folio\migrations'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'folio\migrations\29991231000001_test_0_6_1.sql'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'pgsql\bin\initdb.exe')) 'pgsql 없는 업데이트 배포물은 설치된 PostgreSQL을 그대로 둔다'

        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('rollback', '--confirm', 'ROLLBACK')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'Folio DB도 업데이트 직전으로 돌아갑니다'
        $rc = @(Get-Calls | Where-Object { $_ -like 'folio-messenger folio-restore-db*' })
        Assert-Equal 1 $rc.Count
        Assert-Match $rc[0] ([regex]::Escape($state.folio_snapshot))
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'folio\migrations\29991231000001_test_0_6_1.sql')) '새 마이그레이션 파일이 남지 않는다'
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.6\.0"'
    }

    It 'update 실패: Folio 서버가 답하지 않거나 마이그레이션이 실패하면 스스로 되돌리고 Folio DB도 사본으로 되살린다' {
        $rel = New-FolioUpdate '0.6.2'
        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('update', $rel.Zip, '--yes') @{ FM_FAKE_FOLIO_FAIL_VERSION = '0.6.2' }
        Assert-Equal 1 $r.Code $r.Out
        Assert-Match $r.Out '13\s+\[실패\] Folio 서버'
        Assert-Match $r.Out '이전 버전으로 되돌립니다'
        Assert-Equal 1 @(Get-Calls | Where-Object { $_ -like 'folio-messenger folio-restore-db*' }).Count
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.6\.0"'

        Clear-Calls
        $r = Invoke-FmMessenger $script:E @('update', $rel.Zip, '--yes') @{ FM_STUB_FOLIO_MIGRATE_FAIL = '1' }
        Assert-Equal 1 $r.Code $r.Out
        Assert-Match $r.Out 'migration failed'
        Assert-Equal 1 @(Get-Calls | Where-Object { $_ -like 'folio-messenger folio-restore-db*' }).Count '실패한 마이그레이션이 일부 들어갔을 수 있어 사본으로 되살린다'
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.6\.0"'
        $s = Read-FmFakeState $script:E
        foreach ($n in @('FolioPostgres', 'FolioPostgREST', 'FolioServer', 'FolioMessenger')) { Assert-Equal 'Running' $s.services.$n.status $n }
    }

    It 'uninstall: Folio 서비스·규칙·프로그램은 지우고 DB 클러스터와 DB 비밀번호는 남긴다' {
        $r = Invoke-FmMessenger $script:E @('uninstall', '--confirm', 'UNINSTALL')
        Assert-Equal 0 $r.Code $r.Out
        $s = Read-FmFakeState $script:E
        Assert-Equal 0 @($s.services.PSObject.Properties).Count
        Assert-Equal 0 @($s.firewall.PSObject.Properties).Count
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'pgsql'))
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'folio'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\pg\PG_VERSION'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'config\folio-db\admin.password'))
    }
}

Describe 'Folio 서버: 처음 설치에 PostgreSQL이 없을 때, dry-run' {
    BeforeAll { . (Join-Path $PSScriptRoot 'TestHelpers.ps1') }

    It 'pgsql 없는 배포물로 처음 설치하면 Folio 단계에서 멈추고 무엇이 필요한지 알린다' {
        $E = New-FmTestEnv -Version '0.6.3' -Folio -NoPgsql
        try {
            $r = Invoke-FmInstall $E -WithPassword
            Assert-Equal 3 $r.Code $r.Out
            Assert-Match $r.Out '4b\. Folio 서버\(DB·설정\) 단계에서 멈췄습니다: PostgreSQL 바이너리가 없습니다'
        } finally { Remove-FmTestDir $E.Root }
    }

    It '다른 PostgreSQL이 5432를 쓰면 사전 점검에서 멈추고 아무것도 만들지 않는다' {
        $E = New-FmTestEnv -Version '0.6.0' -Folio
        try {
            $fake = [ordered]@{ listeners = [ordered]@{ '5432' = @([ordered]@{ Pid = 4242; Name = 'postgres'; Path = 'C:\Program Files\PostgreSQL\16\bin\postgres.exe'; Address = '0.0.0.0' }) } }
            [System.IO.File]::WriteAllText($E.Fake, ($fake | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
            $r = Invoke-FmInstall $E -WithPassword
            Assert-Equal 2 $r.Code $r.Out
            Assert-Match $r.Out '0\.9\s+\[실패\] Folio PostgreSQL 포트 5432'
            Assert-Match $r.Out 'postgres\(PID 4242\)'
            Assert-False (Test-Path -LiteralPath (Join-Path $E.InstallRoot 'config\config.json'))
        } finally { Remove-FmTestDir $E.Root }
    }

    It 'dry-run은 initdb·마이그레이션을 계획만 보이고 아무것도 만들지 않는다' {
        $E = New-FmTestEnv -Version '0.6.0' -Folio
        try {
            $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0); $l.Start(); $free = $l.LocalEndpoint.Port; $l.Stop()
            $a = Get-Content -LiteralPath $E.Answers -Raw -Encoding UTF8 | ConvertFrom-Json
            $a | Add-Member -NotePropertyName server_port -NotePropertyValue ([string]$free) -Force
            [System.IO.File]::WriteAllText($E.Answers, ($a | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
            $saved = [Environment]::GetEnvironmentVariable('PSModulePath')
            $env:PSModulePath = ''
            try {
                $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $E.Source 'ops\install.ps1') --root $E.InstallRoot --answers $E.Answers --non-interactive --dry-run 2>&1 | Out-String
                $code = $LASTEXITCODE
            } finally { $env:PSModulePath = $saved }
            # 이 PC에 다른 PostgreSQL이 5432를 쓰면 사전 점검이 막는다(그것도 맞는 동작이다)
            if ($out -match 'Folio PostgreSQL 포트 5432\s*\r?\n\s+다른 프로그램') { Assert-Equal 2 $code $out; return }
            Assert-Equal 0 $code $out
            Assert-Match $out '\[계획\] initdb: '
            Assert-Match $out '\[계획\] 실행: folio-messenger\.exe folio-db-migrate'
            Assert-Match $out '\[계획\] 서비스 (등록|설정 맞추기): FolioPostgres'
            Assert-False (Test-Path -LiteralPath $E.InstallRoot)
            Assert-False (Test-Path -LiteralPath $E.Data)
        } finally { Remove-FmTestDir $E.Root }
    }
}

Describe '메신저만 있던 서버에 Folio 더하기 (test 방식, 실제 이전 1단계)' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        # 지금 서버 PC와 같은 모양: 메신저 + 음성, Folio 없음
        $script:E = New-FmTestEnv -Version '0.3.0' -Voice
        $script:KeyFile = Join-Path $script:E.Root 'ticket.pem'
        [System.IO.File]::WriteAllText($script:KeyFile, "-----BEGIN PRIVATE KEY-----`nTICKETKEYSTUB0123456789`n-----END PRIVATE KEY-----`n")
    }
    AfterAll { Remove-FmTestDir $script:E.Root }

    It 'Folio가 든 배포물로 install.bat을 다시 돌리면 Folio만 더하고 메신저 설정·비밀·데이터·백업 키는 그대로다' {
        $r = Invoke-FmInstall $script:E -WithPassword
        Assert-Equal 0 $r.Code $r.Out
        $root = $script:E.InstallRoot
        $marker = Join-Path $script:E.Data 'messenger-data-marker.txt'
        [System.IO.File]::WriteAllText($marker, 'messages')
        $keep = @('config\config.json', 'caddy\Caddyfile') | ForEach-Object { Join-Path $root $_ }
        $secretFiles = @(Get-ChildItem -LiteralPath (Join-Path $root 'config') -File | Where-Object { $_.Name -ne 'config.json' } | ForEach-Object { $_.FullName })
        $before = @{}
        foreach ($f in $secretFiles + @($marker, (Join-Path $script:E.CloudBackup 'recovery-key.age'))) { $before[$f] = Get-FmFileHashHex $f }
        $s0 = Read-FmFakeState $script:E
        Assert-Equal 4 @($s0.services.PSObject.Properties).Count '메신저·Caddy·백업·LiveKit'

        # Folio가 든 새 배포물(첫 설치용: pgsql 포함)
        $rel = Get-FmStubRelease '0.4.0' -Voice -Folio
        $src = Join-Path $script:E.Root '받은 파일\folio messenger 0.4.0'
        Copy-Item -LiteralPath $rel.Layout -Destination $src -Recurse
        $a = Get-Content -LiteralPath $script:E.Answers -Raw -Encoding UTF8 | ConvertFrom-Json
        $a | Add-Member -NotePropertyName folio_ticket_key_file -NotePropertyValue $script:KeyFile
        [System.IO.File]::WriteAllText($script:E.Answers, ($a | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
        $r = Invoke-FmChild -Env $script:E -Script (Join-Path $src 'ops\install.ps1') -Arguments @('--source', $src, '--root', $root, '--answers', $script:E.Answers, '--non-interactive')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '== 4b\. Folio 서버'
        Assert-Match $r.Out '\[통과\] Folio 서버'
        Assert-NotMatch $r.Out '백업 암호' '다시 돌릴 때는 백업 암호를 묻지 않는다'
        $s = Read-FmFakeState $script:E
        Assert-Equal 7 @($s.services.PSObject.Properties).Count '메신저 넷 + Folio 셋'
        foreach ($n in @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup', 'FolioLiveKit', 'FolioPostgres', 'FolioPostgREST', 'FolioServer')) { Assert-Equal 'Running' $s.services.$n.status $n }
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'folio\pg\PG_VERSION')) 'Folio DB 클러스터'
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $root 'caddy\Caddyfile'))) 'handle @folio'
        foreach ($f in $before.Keys) { Assert-Equal $before[$f] (Get-FmFileHashHex $f) "그대로여야 함: $f" }
        $cfg = Get-Content -LiteralPath (Join-Path $root 'config\config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        Assert-Equal '203.0.113.10' $cfg.public_ip
        Assert-Equal 8443 ([int]$cfg.external_port)
        Assert-Equal '0.4.0' ([string]((Get-Content -LiteralPath (Join-Path $root 'bin\versions.json') -Raw -Encoding UTF8 | ConvertFrom-Json).server_version))
    }
}
