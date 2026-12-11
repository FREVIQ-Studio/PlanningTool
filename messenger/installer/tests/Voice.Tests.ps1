# 음성(LiveKit) 설치 시험: 배포물에 livekit-server.exe가 있으면 서비스·방화벽·설정·Caddy 경로가 더해진다.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe '음성(LiveKit) 순수 함수' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        foreach ($f in $script:FmLibFiles) { . $f }
        $script:ctx = New-FmContext -InstallRoot 'C:\FolioMessenger' -Mode 'dryrun'
        $script:cfg = [ordered]@{
            public_ip = '203.0.113.10'; external_port = 8443; server_port = 8443; internal_port = 8787; lan_ip = '192.168.0.10'
            data_dir = 'D:\Folio Data'; cloud_dir = 'C:\Users\홍길동\My Drive\Folio 백업'; tls_mode = 'pinned'; limits = [ordered]@{ storage_max_gb = 50 }
        }
    }
    AfterEach { Set-FmVoiceEnabled $false }

    It '꺼져 있으면 서비스·규칙·Caddyfile이 예전과 같다' {
        Set-FmVoiceEnabled $false
        Assert-Equal 3 $script:FmServiceNames.Count
        Assert-Equal 3 $script:FmRuleNames.Count
        Assert-Equal 3 @(Get-FmServiceSpecs $script:ctx.Paths).Count
        Assert-Equal 3 @(Get-FmFirewallSpecs $script:cfg).Count
        $t = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'S'
        Assert-NotMatch $t 'handle'
        Assert-NotMatch $t '7880'
        $c = [ordered]@{ internal_port = 8787; voice = @{ x = 1 } }
        Set-FmServerKeys $c
        Assert-False $c.Contains('voice') '음성이 꺼지면 서버 설정에서 voice를 뺀다'
    }

    It '켜면 서비스 넷, 시작·멈춤 순서에 LiveKit이 메신저 다음' {
        Set-FmVoiceEnabled $true
        Set-FmVoiceEnabled $true   # 두 번 불러도 같다
        Assert-Equal 'FolioMessenger,FolioMessengerCaddy,FolioMessengerBackup,FolioLiveKit' ($script:FmServiceNames -join ',')
        Assert-Equal 'FolioMessenger,FolioLiveKit,FolioMessengerCaddy,FolioMessengerBackup' ($script:FmStartOrder -join ',')
        Assert-Equal 'FolioMessengerBackup,FolioMessenger,FolioLiveKit,FolioMessengerCaddy' ($script:FmStopOrder -join ',')
        $lk = Get-FmServiceSpecs $script:ctx.Paths | Where-Object { $_.Name -eq 'FolioLiveKit' }
        Assert-Equal 'winsw' $lk.Kind
        Assert-Equal 'C:\FolioMessenger\bin\livekit-server.exe' $lk.Exe
        Assert-Equal '--config C:\FolioMessenger\config\livekit.yaml' (ConvertTo-FmArgString $lk.Arguments)
        Assert-Equal 'C:\FolioMessenger\logs\livekit' $lk.LogDir
    }

    It '방화벽: livekit-server.exe만 TCP 7881·UDP 7882를 받는다(7880은 열지 않는다)' {
        Set-FmVoiceEnabled $true
        $fw = @(Get-FmFirewallSpecs $script:cfg)
        Assert-Equal 5 $fw.Count
        $tcp = $fw | Where-Object { $_.Name -eq 'FolioLiveKit-In-TCP' }
        $udp = $fw | Where-Object { $_.Name -eq 'FolioLiveKit-In-UDP' }
        Assert-Equal 'TCP' $tcp.Protocol; Assert-Equal '7881' $tcp.LocalPort; Assert-Equal 'Allow' $tcp.Action
        Assert-Equal 'UDP' $udp.Protocol; Assert-Equal '7882' $udp.LocalPort
        Assert-Equal 'C:\FolioMessenger\bin\livekit-server.exe' $udp.Program
        Assert-False (@($fw | Where-Object { $_.LocalPort -eq '7880' }).Count) '신호 포트는 Caddy를 거친다'
    }

    It 'Caddyfile: /rtc는 LiveKit, 웹훅은 바깥에서 404, 나머지는 메신저(프록시 비밀·본문 제한)' {
        Set-FmVoiceEnabled $true
        $t = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'SECRET-123'
        Assert-Match $t '(?ms)handle /v1/voice/webhook\* \{\s*respond 404\s*\}'
        Assert-Match $t '(?ms)handle /rtc\* \{\s*reverse_proxy 127\.0\.0\.1:7880 \{'
        Assert-Match $t '(?ms)handle \{\s*request_body \{\s*max_size 26MiB\s*\}\s*reverse_proxy 127\.0\.0\.1:8787 \{\s*header_up X-Folio-Proxy-Secret "SECRET-123"'
        $rtc = [regex]::Match($t, '(?ms)handle /rtc\* \{.*?\n\t\}').Value
        Assert-NotMatch $rtc 'SECRET-123' 'LiveKit에는 프록시 비밀을 보내지 않는다'
        Assert-Equal ([regex]::Matches($t, '\{').Count) ([regex]::Matches($t, '\}').Count) '괄호 짝'
    }

    It 'livekit.yaml: 127.0.0.1 신호, 미디어 포트, 공인 IP, 키(key_file 없음), 웹훅은 메신저 내부 포트' {
        Set-FmVoiceEnabled $true
        $y = New-FmLivekitYaml -Config $script:cfg -Paths $script:ctx.Paths -Secret 'abc'
        Assert-Match $y '(?m)^port: 7880\r?$'
        Assert-Match $y '(?m)^  - 127\.0\.0\.1\r?$'
        Assert-Match $y '(?m)^  tcp_port: 7881\r?$'
        Assert-Match $y '(?m)^  udp_port: 7882\r?$'
        Assert-Match $y '(?m)^  node_ip: 203\.0\.113\.10\r?$'
        Assert-Match $y "(?m)^keys:\r?\n  folio: 'abc'\r?$"
        Assert-NotMatch $y 'key_file' 'Windows에서는 key_file 권한 검사가 늘 실패한다'
        Assert-Match $y '(?m)^    - http://127\.0\.0\.1:8787/v1/voice/webhook\r?$'
        Assert-Equal "'C:\it''s'" (ConvertTo-FmYamlString "C:\it's")
    }

    It '서버 설정의 voice: 내부 주소와 비밀 파일 경로만(비밀 값 없음)' {
        Set-FmVoiceEnabled $true
        $c = [ordered]@{ internal_port = 8787 }
        Set-FmServerKeys $c
        Assert-Equal 'http://127.0.0.1:7880' $c.voice.livekit_url
        Assert-Equal 'folio' $c.voice.api_key
        Assert-Equal 'C:\FolioMessenger\config\livekit-secret' $c.voice.api_secret_file
        Assert-Equal 600 $c.voice.token_ttl_s
    }

    It '폴더 권한: 비밀 두 파일(livekit-secret·livekit.yaml)은 각자 한 서비스만, LiveKit은 데이터·Caddy 폴더에 권한이 없다' {
        Set-FmVoiceEnabled $true
        $plan = Get-FmAclPlan -Paths $script:ctx.Paths -DataDir $script:cfg.data_dir -CloudBackupDir 'C:\x\FolioMessenger'
        $s = Get-FmSids
        $sec = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\config\livekit-secret' }
        Assert-True $sec.Protected
        Assert-Equal 1 @($sec.Aces | Where-Object { $_.Sid -eq $s.Messenger }).Count
        Assert-Equal 0 @($sec.Aces | Where-Object { $_.Sid -eq $s.LiveKit -or $_.Sid -eq $s.Backup -or $_.Sid -eq $s.Caddy }).Count
        $keys = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\config\livekit.yaml' }
        Assert-True $keys.Protected
        Assert-Equal 1 @($keys.Aces | Where-Object { $_.Sid -eq $s.LiveKit }).Count
        Assert-Equal 0 @($keys.Aces | Where-Object { $_.Sid -eq $s.Messenger -or $_.Sid -eq $s.Backup }).Count
        $logs = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\logs\livekit' }
        Assert-Equal 'Modify' @($logs.Aces)[0].Rights
        foreach ($item in $plan) {
            if ($item.Path -like 'D:\Folio Data*' -or $item.Path -like 'C:\FolioMessenger\caddy*' -or $item.Path -eq 'C:\FolioMessenger\config\proxy-secret') {
                Assert-Equal 0 @($item.Aces | Where-Object { $_.Sid -eq $s.LiveKit }).Count "LiveKit 권한: $($item.Path)"
            }
        }
        $cfgDir = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\config' }
        Assert-Equal 'This' @($cfgDir.Aces | Where-Object { $_.Sid -eq $s.LiveKit })[0].Scope 'config 폴더는 지나가기만'
    }
}

Describe '음성 포함 설치·운영 (test 방식)' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        $script:E = New-FmTestEnv -Version '0.4.0' -Voice
    }
    AfterAll { Remove-FmTestDir $script:E.Root }

    It '처음 설치: 서비스 넷·규칙 다섯, 비밀은 한 번 만들고 두 파일이 같은 값, 검증 통과' {
        $r = Invoke-FmInstall $script:E -WithPassword
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out '통과 8 · 경고 0 · 실패 0'
        Assert-Match $r.Out 'UDP 7882'
        $root = $script:E.InstallRoot
        $s = Read-FmFakeState $script:E
        $lk = $s.services.FolioLiveKit
        Assert-Equal 'NT SERVICE\FolioLiveKit' $lk.account
        Assert-Equal 'Running' $lk.status
        Assert-Match $lk.path 'FolioLiveKit\.exe$'
        Assert-True (Test-Path -LiteralPath (Join-Path $root 'services\FolioLiveKit\FolioLiveKit.xml'))
        Assert-Equal '7882' $s.firewall.'FolioLiveKit-In-UDP'.LocalPort
        Assert-Match $s.firewall.'FolioLiveKit-In-TCP'.Program 'livekit-server\.exe$'
        $starts = @($s.log | Where-Object { $_ -like 'start *' })
        Assert-Equal 'start FolioMessenger,start FolioLiveKit,start FolioMessengerBackup' (($starts | Select-Object -Skip 1) -join ',') '8단계(Caddy는 5단계)'
        $secret = ([System.IO.File]::ReadAllText((Join-Path $root 'config\livekit-secret'))).Trim()
        Assert-True ($secret.Length -ge 32)
        Assert-True ([System.IO.File]::ReadAllText((Join-Path $root 'config\livekit.yaml')).Contains("folio: '$secret'")) 'livekit.yaml keys에 같은 비밀'
        $cfg = Get-Content -LiteralPath (Join-Path $root 'config\config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        Assert-Equal (Join-Path $root 'config\livekit-secret') $cfg.voice.api_secret_file
        Assert-False ((Get-Content -LiteralPath (Join-Path $root 'config\config.json') -Raw).Contains($secret)) '설정 파일에 비밀 값이 없다'
        Assert-False ($r.Out.Contains($secret)) '화면에 비밀 값이 없다'
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $root 'caddy\Caddyfile'))) 'handle /rtc\*'
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $root 'config\livekit.yaml'))) 'node_ip: 203\.0\.113\.10'
        foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $root 'logs') -Recurse -File)) {
            Assert-False ([System.IO.File]::ReadAllText($f.FullName).Contains($secret)) "로그에 비밀: $($f.Name)"
        }
    }

    It '다시 실행해도 음성 비밀은 그대로' {
        $p = Join-Path $script:E.InstallRoot 'config\livekit-secret'
        $before = Get-FmFileHashHex $p
        $r = Invoke-FmInstall $script:E
        Assert-Equal 0 $r.Code $r.Out
        Assert-Equal $before (Get-FmFileHashHex $p)
    }

    It 'status는 음성 서비스까지 보이고, 공인 IP를 바꾸면 livekit.yaml도 따라간다' {
        $r = Invoke-FmMessenger $script:E @('status')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match $r.Out 'FolioLiveKit\s+Running'
        $r = Invoke-FmMessenger $script:E @('config', 'set', 'public_ip=198.51.100.7', '--yes')
        Assert-Equal 0 $r.Code $r.Out
        Assert-Match ([System.IO.File]::ReadAllText((Join-Path $script:E.InstallRoot 'config\livekit.yaml'))) 'node_ip: 198\.51\.100\.7'
    }

    It 'uninstall: 음성 서비스와 규칙까지 지운다' {
        $r = Invoke-FmMessenger $script:E @('uninstall', '--confirm', 'UNINSTALL')
        Assert-Equal 0 $r.Code $r.Out
        $s = Read-FmFakeState $script:E
        Assert-Equal 0 @($s.services.PSObject.Properties).Count
        Assert-Equal 0 @($s.firewall.PSObject.Properties).Count
    }
}
