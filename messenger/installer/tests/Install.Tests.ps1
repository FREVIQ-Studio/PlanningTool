# 설치·운영 흐름 시험 (test 방식: 파일은 임시 폴더에 실제로 쓰고, 서비스·방화벽·ACL·네트워크는 가짜 상태 파일에 기록).
# 배포물은 한글·공백이 든 폴더에 둔다. 가짜 실행 파일(tools\stub)이 서버 하위 명령의 계약을 흉내 낸다.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe 'install.ps1과 messenger.ps1 (test 방식)' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        $script:E = New-FmTestEnv
        $script:R2 = Get-FmStubRelease '0.2.0' 2
        $script:R3 = Get-FmStubRelease '0.3.0' 2
    }
    AfterAll { Remove-FmTestDir $script:E.Root }

    It '처음 설치: 질문 7개를 응답 파일로, 단계 0~9, 검증 8항목 통과' {
        $r = Invoke-FmInstall $script:E -WithPassword
        Assert-Equal 0 $r.Code $r.Out
        foreach ($n in 0..9) { Assert-Match $r.Out "== $n\. " "단계 $n" }
        Assert-Match $r.Out '통과 8 · 경고 0 · 실패 0'
        $cfg = Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'config\config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        Assert-Equal 8443 $cfg.server_port
        Assert-Equal 'pinned' $cfg.tls_mode
        Assert-Equal 'folio-messenger:test' $cfg.ticket.aud
        # 서버가 읽는 키(messenger-server 설정 형식)
        Assert-Equal '127.0.0.1' $cfg.listen.host
        Assert-Equal 8787 $cfg.listen.port
        Assert-Equal 'folio-messenger:test' $cfg.aud
        Assert-Equal 'test-1' @($cfg.ticket_public_keys)[0].kid
        Assert-Equal 'test' $cfg.workspace_name
        Assert-Equal ([long]50 * 1GB) $cfg.limits.files_total_bytes
        Assert-True $cfg.backup.public_key
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.CloudBackup 'recovery-key.age'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.CloudBackup 'README.txt'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'install-report.txt'))
        $ep = Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'endpoint.json') -Raw | ConvertFrom-Json
        Assert-Equal 'https://203.0.113.10:8443' @($ep.urls)[0]
        Assert-Equal 'pinned' $ep.tls.mode
        Assert-Match (@($ep.tls.ca_pem)[0]) 'BEGIN CERTIFICATE'
    }

    It '가짜 PC 상태: 서비스 세 개(가상 계정, 자동 지연, 재시작), 방화벽 셋, 시작 순서' {
        $s = Read-FmFakeState $script:E
        foreach ($n in @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup')) {
            $svc = $s.services.$n
            Assert-Equal "NT SERVICE\$n" $svc.account
            Assert-True $svc.delayed
            Assert-Equal 'restart/5000/restart/30000/restart/60000' $svc.failure
            Assert-Equal 'Running' $svc.status
            Assert-Equal 1 $svc.failureflag
        }
        Assert-Equal 'native' $s.services.FolioMessengerCaddy.kind 'Caddy는 WinSW 없이 sc.exe에 직접'
        Assert-Match $s.services.FolioMessengerCaddy.path '^"[^"]*caddy\.exe" run --config '
        Assert-Match $s.services.FolioMessenger.path 'FolioMessenger\.exe$'
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'services\FolioMessengerCaddy'))
        Assert-Equal 'Inbound' $s.firewall.'FolioMessenger-In'.Direction
        Assert-Equal '8443' $s.firewall.'FolioMessenger-In'.LocalPort
        Assert-Match $s.firewall.'FolioMessenger-In'.Program 'caddy\.exe$'
        Assert-Equal 'Block' $s.firewall.'FolioMessenger-Out-Block'.Action
        Assert-Equal 'FolioMessenger' $s.firewall.'FolioMessenger-Out-Block'.Service
        Assert-Equal 'Block' $s.firewall.'FolioMessengerBackup-Out-Block'.Action
        Assert-Equal 'FolioMessengerBackup' $s.firewall.'FolioMessengerBackup-Out-Block'.Service
        $starts = @($s.log | Where-Object { $_ -like 'start *' })
        Assert-Equal 'start FolioMessenger' $starts[1] '8단계: 메신저 → (Caddy는 5단계에서) → 백업'
        Assert-Equal 'start FolioMessengerBackup' $starts[2]
    }

    It '백업 암호가 어떤 파일에도 남지 않는다' {
        foreach ($f in @(Get-ChildItem -LiteralPath $script:E.Root -Recurse -File | Where-Object { $_.Length -lt 5MB })) {
            $t = [System.IO.File]::ReadAllText($f.FullName)
            Assert-False ($t.Contains($script:E.Password)) "암호가 남음: $($f.FullName)"
        }
    }

    It '다시 실행하면 수리: 묻지 않고, 암호 없이, 비밀·키·설정이 그대로' {
        $secret = Join-Path $script:E.InstallRoot 'config\proxy-secret'
        $before = @{
            secret = Get-FmFileHashHex $secret
            caddy = Get-FmFileHashHex (Join-Path $script:E.InstallRoot 'caddy\Caddyfile')
            rk = Get-FmFileHashHex (Join-Path $script:E.CloudBackup 'recovery-key.age')
            cfg = (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'config\config.json') -Raw)
        }
        $logBefore = @((Read-FmFakeState $script:E).log).Count
        $r = Invoke-FmInstall $script:E
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '설정이 있어 묻지 않습니다'
        Assert-NotMatch $r.Out '백업 암호'
        Assert-Equal $before.secret (Get-FmFileHashHex $secret)
        Assert-Equal $before.caddy (Get-FmFileHashHex (Join-Path $script:E.InstallRoot 'caddy\Caddyfile'))
        Assert-Equal $before.rk (Get-FmFileHashHex (Join-Path $script:E.CloudBackup 'recovery-key.age'))
        Assert-Equal $before.cfg (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'config\config.json') -Raw)
        $newLog = @(@((Read-FmFakeState $script:E).log) | Select-Object -Skip $logBefore)
        Assert-Equal 0 @($newLog | Where-Object { $_ -like 'stop *' -or $_ -like 'start *' }).Count "수리는 바뀐 것이 없으면 다시 시작하지 않는다: $($newLog -join ',')"
    }

    It 'status·stop·start: 중지는 백업 → 메신저 → Caddy 순서(메신저의 1012가 Caddy를 거쳐 나간다)' {
        $r = Invoke-FmMessenger $script:E @('status')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '버전: 0\.1\.0'
        Assert-Match $r.Out '등록할 주소: https://203\.0\.113\.10:8443'
        $r = Invoke-FmMessenger $script:E @('stop')
        Assert-Equal 0 $r.Code
        $log = @((Read-FmFakeState $script:E).log)
        Assert-Equal 'stop FolioMessengerBackup,stop FolioMessenger,stop FolioMessengerCaddy' (($log | Select-Object -Last 3) -join ',')
        Assert-Equal 1 (Invoke-FmMessenger $script:E @('status')).Code '멈춘 동안 status는 1'
        Assert-Equal 0 (Invoke-FmMessenger $script:E @('start')).Code
        $log = @((Read-FmFakeState $script:E).log)
        Assert-Equal 'start FolioMessenger,start FolioMessengerCaddy,start FolioMessengerBackup' (($log | Select-Object -Last 3) -join ',')
    }

    It 'verify·backup·logs' {
        $r = Invoke-FmMessenger $script:E @('verify')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '\[통과\] 폴더 권한'
        $r = Invoke-FmMessenger $script:E @('backup')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '백업 완료'
        $logDir = Join-Path $script:E.InstallRoot 'logs\messenger'
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $logDir 'messenger-2099-01-01.log'), "{`"msg`":`"log-marker-7f3a`"}`n", (New-Object System.Text.UTF8Encoding($false)))
        $r = Invoke-FmMessenger $script:E @('logs', '--no-follow')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'log-marker-7f3a'   # 줄이 화면에 나온다(반환값에 섞여 사라지지 않는다)
    }

    It 'config: 443 거부, 다른 프로그램이 쓰는 포트 거부, 바꾸면 Caddyfile·방화벽·endpoint가 따라온다' {
        $r = Invoke-FmMessenger $script:E @('config', 'set', 'server_port=443', '--yes')
        Assert-Equal 2 $r.Code
        Assert-Match $r.Out 'SVN'
        $s = Get-Content -LiteralPath $script:E.Fake -Raw | ConvertFrom-Json
        $s.listeners | Add-Member -NotePropertyName '9000' -NotePropertyValue @([pscustomobject]@{ Pid = 4242; Name = 'svnserve'; Path = 'C:\svn\svnserve.exe'; Address = '0.0.0.0' }) -Force
        [System.IO.File]::WriteAllText($script:E.Fake, ($s | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
        $r = Invoke-FmMessenger $script:E @('config', 'set', 'server_port=9000', '--yes')
        Assert-Equal 2 $r.Code
        Assert-Match $r.Out 'svnserve'
        $r = Invoke-FmMessenger $script:E @('config', 'set', 'external_port=9443', 'server_port=9443', '--yes')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '다시 등록'
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'caddy\Caddyfile') -Raw) 'https://203\.0\.113\.10:9443'
        Assert-Equal '9443' (Read-FmFakeState $script:E).firewall.'FolioMessenger-In'.LocalPort
        Assert-Equal 'https://203.0.113.10:9443' @((Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'endpoint.json') -Raw | ConvertFrom-Json).urls)[0]
        $r = Invoke-FmMessenger $script:E @('config', 'show')
        Assert-NotMatch $r.Out ([regex]::Escape((Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'config\proxy-secret') -Raw).Trim())) 'config show에 비밀이 없다'
    }

    It 'update: 서명 검증 → 사본 → 교체 → 검증, 이전 버전 보관' {
        [System.IO.File]::WriteAllText((Join-Path $script:E.Data 'db\messenger.db'), 'DB-v1')
        $r = Invoke-FmMessenger $script:E @('update', $script:R2.Zip, '--yes')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '업데이트했습니다: 0\.2\.0'
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.2\.0"'
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'bin\previous\folio-messenger.exe'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'state\update.json'))
        Assert-Equal 0 @(Get-ChildItem -LiteralPath (Join-Path $script:E.InstallRoot 'state') -Directory).Count '임시 폴더를 지운다'
    }

    It 'rollback: 낱말 없이는 하지 않고, 스키마가 바뀌었으면 WAL을 지우고 DB 사본으로 되돌린다' {
        [System.IO.File]::WriteAllText((Join-Path $script:E.Data 'db\messenger.db'), 'DB-v2')
        [System.IO.File]::WriteAllText((Join-Path $script:E.Data 'db\messenger.db-wal'), 'WAL')
        $r = Invoke-FmMessenger $script:E @('rollback') @{ FM_STUB_SCHEMA_CHANGED = '1' }
        Assert-Equal 2 $r.Code '확인 낱말 없음'
        $r = Invoke-FmMessenger $script:E @('rollback', '--confirm', 'ROLLBACK') @{ FM_STUB_SCHEMA_CHANGED = '1' }
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '메시지 3 건이 사라집니다'
        Assert-Equal 'DB-v1' ([System.IO.File]::ReadAllText((Join-Path $script:E.Data 'db\messenger.db')))
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.Data 'db\messenger.db-wal'))
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.1\.0"'
    }

    It 'update 실패: 점검이 실패하면 스스로 되돌린다' {
        [System.IO.File]::WriteAllText((Join-Path $script:E.Data 'db\messenger.db'), 'DB-before-v3')
        $r = Invoke-FmMessenger $script:E @('update', $script:R3.Zip, '--yes') @{ FM_FAKE_HEALTHZ_FAIL_VERSION = '0.3.0' }
        Assert-Equal 1 $r.Code $r.Out
        Assert-Match $r.Out '이전 버전으로 되돌립니다'
        Assert-Match (Get-Content -LiteralPath (Join-Path $script:E.InstallRoot 'bin\versions.json') -Raw) '"server_version":\s*"0\.1\.0"'
        Assert-Equal 'DB-before-v3' ([System.IO.File]::ReadAllText((Join-Path $script:E.Data 'db\messenger.db')))
    }

    It 'update: 서명이 다르면 거부한다' {
        $bad = Join-Path $script:E.Root 'bad.minisig'
        [System.IO.File]::WriteAllText($bad, 'stub-signature 0000')
        $r = Invoke-FmMessenger $script:E @('update', $script:R2.Zip, '--sig', $bad, '--yes')
        Assert-Equal 1 $r.Code
        Assert-Match $r.Out '서명이 맞지 않습니다'
    }

    It 'restore: 틀린 암호는 데이터를 건드리지 않고, 맞는 암호면 옛 데이터를 옆에 두고 되살린다' {
        $date = (Get-Date).ToString('yyyy-MM-dd')
        [System.IO.File]::WriteAllText((Join-Path $script:E.Data 'db\messenger.db'), 'CURRENT')
        $r = Invoke-FmMessenger $script:E @('restore', '--date', $date, '--confirm', 'RESTORE') @{ FM_BACKUP_PASSWORD = 'wrong password 123' }
        Assert-Equal 1 $r.Code
        Assert-Equal 'CURRENT' ([System.IO.File]::ReadAllText((Join-Path $script:E.Data 'db\messenger.db')))
        Assert-Equal 'Running' (Read-FmFakeState $script:E).services.FolioMessenger.status '실패 뒤 다시 시작'
        $r = Invoke-FmMessenger $script:E @('restore', '--date', $date, '--confirm', 'RESTORE') @{ FM_BACKUP_PASSWORD = $script:E.Password }
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $script:E.Data 'db\messenger.db'))) "restored from $date"
        $old = @(Get-ChildItem -LiteralPath $script:E.Root -Directory | Where-Object { $_.Name -like 'data folder.old-*' })
        Assert-Equal 1 $old.Count
        Assert-Equal 'CURRENT' ([System.IO.File]::ReadAllText((Join-Path $old[0].FullName 'db\messenger.db')))
    }

    It 'uninstall: 낱말 확인, 데이터·설정·인증서·클라우드 백업은 남기고 다시 설치하면 이어진다' {
        Assert-Equal 2 (Invoke-FmMessenger $script:E @('uninstall')).Code
        $r = Invoke-FmMessenger $script:E @('uninstall', '--confirm', 'UNINSTALL')
        Assert-Equal 0 $r.Code $r.Out
        $s = Read-FmFakeState $script:E
        Assert-Equal 0 @($s.services.PSObject.Properties).Count
        Assert-Equal 0 @($s.firewall.PSObject.Properties).Count
        Assert-Equal 3 @($s.log | Where-Object { $_ -like 'profile-remove *' }).Count '가상 계정 프로필 정리'
        Assert-False (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'bin'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.InstallRoot 'config\proxy-secret'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.Data 'db\messenger.db'))
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.CloudBackup 'recovery-key.age'))
        $r = Invoke-FmInstall $script:E
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '설정이 있어 묻지 않습니다'
    }

    It 'uninstall --purge: 워크스페이스 이름이 맞아야 데이터까지 지우고, 클라우드 백업은 남긴다' {
        $r = Invoke-FmMessenger $script:E @('uninstall', '--purge', '--confirm', 'UNINSTALL', '--workspace', 'nope')
        Assert-Equal 2 $r.Code
        Assert-True (Test-Path -LiteralPath $script:E.Data)
        $r = Invoke-FmMessenger $script:E @('uninstall', '--purge', '--confirm', 'UNINSTALL', '--workspace', 'test')
        Assert-Equal 0 $r.Code $r.Out
        Assert-False (Test-Path -LiteralPath $script:E.Data)
        Assert-True (Test-Path -LiteralPath (Join-Path $script:E.CloudBackup 'recovery-key.age'))
    }
}

Describe 'install.ps1 사전 점검과 입력 (test 방식)' {
    BeforeAll { . (Join-Path $PSScriptRoot 'TestHelpers.ps1') }

    It '서버 포트를 다른 프로그램(SVN)이 쓰면 묻는 값에서 거부하고 아무것도 만들지 않는다' {
        $E = New-FmTestEnv
        try {
            $fake = [ordered]@{ services = @{}; firewall = @{}; acl = @{}; log = @(); listeners = [ordered]@{ '8443' = @([ordered]@{ Pid = 77; Name = 'svnserve'; Path = 'C:\svn\svnserve.exe'; Address = '0.0.0.0' }) } }
            [System.IO.File]::WriteAllText($E.Fake, ($fake | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
            $r = Invoke-FmInstall $E -WithPassword
            Assert-Equal 3 $r.Code $r.Out
            Assert-Match $r.Out 'svnserve'
            Assert-False (Test-Path -LiteralPath (Join-Path $E.InstallRoot 'config\config.json'))
            Assert-Equal 0 @((Read-FmFakeState $E).log).Count '서비스·방화벽을 건드리지 않음'
        } finally { Remove-FmTestDir $E.Root }
    }

    It '내부 포트가 차 있으면 다른 번호를 고른다' {
        $E = New-FmTestEnv
        try {
            $fake = [ordered]@{ services = @{}; firewall = @{}; acl = @{}; log = @(); listeners = [ordered]@{ '8787' = @([ordered]@{ Pid = 78; Name = 'other'; Path = 'C:\x\other.exe'; Address = '127.0.0.1' }) } }
            [System.IO.File]::WriteAllText($E.Fake, ($fake | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
            $r = Invoke-FmInstall $E -WithPassword
            Assert-Equal 0 $r.Code $r.Out
            $cfg = Get-Content -LiteralPath (Join-Path $E.InstallRoot 'config\config.json') -Raw | ConvertFrom-Json
            Assert-Equal 8788 $cfg.internal_port
            Assert-Match (Get-Content -LiteralPath (Join-Path $E.InstallRoot 'caddy\Caddyfile') -Raw) 'reverse_proxy 127\.0\.0\.1:8788'
        } finally { Remove-FmTestDir $E.Root }
    }

    It '배포물 해시가 맞지 않으면 복사하지 않는다' {
        $E = New-FmTestEnv
        try {
            Add-Content -LiteralPath (Join-Path $E.Source 'ops\fm-spec.ps1') -Value '# tampered'
            $r = Invoke-FmInstall $E -WithPassword
            Assert-Equal 3 $r.Code
            Assert-Match $r.Out '해시가 맞지 않습니다'
            Assert-False (Test-Path -LiteralPath (Join-Path $E.InstallRoot 'bin'))
        } finally { Remove-FmTestDir $E.Root }
    }

    It 'install.bat: 한글·공백 폴더에서 인자를 그대로 넘긴다' {
        $E = New-FmTestEnv
        try {
            $saved = @{}
            foreach ($k in @('FM_MODE', 'FM_FAKE_STATE', 'FM_BACKUP_PASSWORD', 'FM_T_BAT', 'FM_T_ROOT', 'FM_T_ANS')) { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
            $env:FM_MODE = 'test'; $env:FM_FAKE_STATE = $E.Fake; $env:FM_BACKUP_PASSWORD = $E.Password
            # 경로는 환경 변수로 넘겨 cmd가 펼치게 한다(한글·공백 경로를 인용 규칙에 맡기지 않는다).
            $env:FM_T_BAT = Join-Path $E.Source 'install.bat'; $env:FM_T_ROOT = $E.InstallRoot; $env:FM_T_ANS = $E.Answers
            try {
                $out = & cmd.exe /d /c 'call "%FM_T_BAT%" --root "%FM_T_ROOT%" --answers "%FM_T_ANS%" --non-interactive' 2>&1 | Out-String
                $code = $LASTEXITCODE
            } finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
            Assert-Equal 0 $code $out
            Assert-True (Test-Path -LiteralPath (Join-Path $E.InstallRoot 'endpoint.json'))
        } finally { Remove-FmTestDir $E.Root }
    }

    It 'dry-run은 아무것도 만들지 않는다' {
        $E = New-FmTestEnv
        try {
            # dry-run은 포트를 실제로 조회한다. 이 PC에 메신저가 설치돼 8443을 쓰고 있어도 돌도록 빈 포트를 고른다.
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
            Assert-Equal 0 $code $out
            # 이 PC에 메신저가 이미 설치돼 있으면 dry-run은 등록 대신 '서비스 설정 맞추기'를 계획한다
            Assert-Match $out '\[계획\] 서비스 (등록|설정 맞추기): FolioMessenger'
            Assert-Match $out '\[계획\] 방화벽 규칙 맞추기: FolioMessenger-In'
            Assert-False (Test-Path -LiteralPath $E.InstallRoot)
            Assert-False (Test-Path -LiteralPath $E.Data)

            # 클라우드 폴더에 recovery-key.age가 이미 있어도(새 PC, 다시 설치) dry-run은 암호를 묻지 않고 계획만 보인다
            New-Item -ItemType Directory -Force -Path $E.CloudBackup | Out-Null
            $sha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes('salt:' + $E.Password))).Replace('-', '').ToLowerInvariant()
            [System.IO.File]::WriteAllText((Join-Path $E.CloudBackup 'recovery-key.age'), "STUB-AGE-RECOVERY`n$sha`n", (New-Object System.Text.UTF8Encoding($false)))
            $env:PSModulePath = ''
            try {
                $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $E.Source 'ops\install.ps1') --root $E.InstallRoot --answers $E.Answers --non-interactive --dry-run 2>&1 | Out-String
                $code = $LASTEXITCODE
            } finally { $env:PSModulePath = $saved }
            Assert-Equal 0 $code $out
            Assert-Match $out '\[계획\] 기존 recovery-key.age를 백업 암호로 열어'
            Assert-False (Test-Path -LiteralPath $E.InstallRoot)
        } finally { Remove-FmTestDir $E.Root }
    }
}
