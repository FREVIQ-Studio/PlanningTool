# 순수 함수 시험: 값 검증, 서비스 SID, Caddyfile, WinSW, endpoint.json, 폴더 권한 계획, 인자 인용, 인증서.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe 'fm-spec 순수 함수' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        foreach ($f in $script:FmLibFiles) { . $f }
        $script:ctx = New-FmContext -InstallRoot 'C:\FolioMessenger' -Mode 'dryrun'
        $script:cfg = [ordered]@{
            public_ip = '203.0.113.10'; external_port = 8443; server_port = 8443; internal_port = 8787; lan_ip = '192.168.0.10'
            data_dir = 'D:\Folio Data'; cloud_dir = 'C:\Users\홍길동\My Drive\Folio 백업'; tls_mode = 'pinned'; limits = [ordered]@{ storage_max_gb = 50 }
        }
    }

    It '서비스 SID를 이름에서 계산한다 (TrustedInstaller로 확인)' {
        Assert-Equal 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' (Get-FmServiceSid 'TrustedInstaller')
        Assert-Equal (Get-FmServiceSid 'trustedinstaller') (Get-FmServiceSid 'TrustedInstaller') '대소문자 무시'
    }

    It '443은 고르지 못한다(이 PC의 SVN), 8443은 된다' {
        Assert-Match (Test-FmPortText '443') 'SVN'
        Assert-Equal $null (Test-FmPortText '8443')
        Assert-True (Test-FmPortText '0') '0 거부'
        Assert-True (Test-FmPortText '70000') '범위 밖 거부'
        Assert-True (Test-FmPortText 'abc') '숫자 아님 거부'
    }

    It '공인 IP 검증: 사설·루프백 거부' {
        Assert-Equal $null (Test-FmPublicIPText '203.0.113.10')
        Assert-True (Test-FmPublicIPText '192.168.0.10') '사설'
        Assert-True (Test-FmPublicIPText '10.1.2.3') '사설'
        Assert-True (Test-FmPublicIPText '127.0.0.1') '루프백'
        Assert-True (Test-FmPublicIPText '1.2.3') '형식'
        Assert-True (Test-FmPublicIPText '300.1.1.1') '범위'
    }

    It '데이터 폴더: 전체 경로, 프로그램 폴더 밖, 공백·한글 허용' {
        Assert-Equal $null (Test-FmDataDirText 'D:\폴리오 데이터' 'C:\FolioMessenger')
        Assert-True (Test-FmDataDirText 'C:\FolioMessenger\data' 'C:\FolioMessenger') '프로그램 폴더 안'
        Assert-True (Test-FmDataDirText 'relative\path' 'C:\FolioMessenger') '상대 경로'
        Assert-True (Test-FmDataDirText 'D:\' 'C:\FolioMessenger') '드라이브 맨 위'
    }

    It 'Caddyfile: 관리 API 끔, 신뢰 저장소 안 건드림, 기본 인증서, 프록시 비밀, 리디렉트 끔' {
        $t = New-FmCaddyfile -Config $script:cfg -Paths $script:ctx.Paths -ProxySecret 'SECRET-123'
        Assert-Match $t '(?m)^\s*admin off\s*$'
        Assert-Match $t '(?m)^\s*skip_install_trust\s*$'
        Assert-Match $t '(?m)^\s*default_sni 203\.0\.113\.10\s*$'
        Assert-Match $t '(?m)^\s*auto_https disable_redirects\s*$'
        Assert-Match $t 'header_up X-Folio-Proxy-Secret "SECRET-123"'
        Assert-Match $t 'header_up X-Real-IP \{remote_host\}'
        Assert-Match $t 'header_up -X-Forwarded-For'
        Assert-Match $t 'reverse_proxy 127\.0\.0\.1:8787'
        Assert-Match $t '(?m)^https://203\.0\.113\.10:8443 \{'
        Assert-NotMatch $t '192\.168\.0\.10' '내부 주소용 인증서를 따로 내지 않는다'
        Assert-Match $t 'issuer internal'
        Assert-Match $t 'max_size 26MiB'   # 25MiB 파일 + 헤더가 들어가야 한다(MB는 10^6)
        Assert-Match $t 'storage file_system "C:/FolioMessenger/caddy/data"'
        # 0단계 결과
        Assert-Match $t '(?m)^\s*persist_config off\s*$'
        Assert-Match $t '(?m)^\s*https_port 8443\s*$'
        Assert-Match $t 'lifetime 72h'
        Assert-Match $t 'protocols tls1\.2 tls1\.3'
        Assert-NotMatch $t 'intermediate_lifetime'
    }

    It '서비스 정의: 메신저·백업은 WinSW와 --exit-with-parent, Caddy는 native' {
        $specs = Get-FmServiceSpecs $script:ctx.Paths
        $m = $specs | Where-Object { $_.Name -eq 'FolioMessenger' }
        $b = $specs | Where-Object { $_.Name -eq 'FolioMessengerBackup' }
        $c = $specs | Where-Object { $_.Name -eq 'FolioMessengerCaddy' }
        Assert-Equal 'winsw' $m.Kind
        Assert-Equal 'serve' $m.Arguments[0]
        Assert-True ($m.Arguments -contains '--exit-with-parent')
        Assert-True ($b.Arguments -contains '--exit-with-parent')
        Assert-Equal 'native' $c.Kind
        Assert-Equal '"C:\FolioMessenger\bin\caddy.exe" run --config C:\FolioMessenger\caddy\Caddyfile --adapter caddyfile' (Get-FmServiceBinPath $c)
        Assert-True (Test-FmOwnedServicePath 'FolioMessengerCaddy' (Get-FmServiceBinPath $c))
        Assert-False (Test-FmOwnedServicePath 'FolioMessengerCaddy' 'C:\svn\svnserve.exe --service')
    }

    It 'WinSW 설정: 인자 인용과 XML 이스케이프' {
        $spec = [pscustomobject]@{ Name = 'FolioMessenger'; Display = 'A & B'; Description = '<설명>'; Exe = 'C:\FolioMessenger\bin\folio-messenger.exe'
            Arguments = @('serve', '--config', 'C:\Folio Messenger\config\config.json'); LogDir = 'C:\FolioMessenger\logs\messenger'; Env = [ordered]@{ HOME = 'C:\x' } }
        $x = New-FmWinswXml $spec
        $doc = [xml]$x
        Assert-Equal 'FolioMessenger' $doc.service.id
        Assert-Equal 'A & B' $doc.service.name
        Assert-Equal 'serve --config "C:\Folio Messenger\config\config.json"' $doc.service.arguments
        Assert-Equal 'true' $doc.service.delayedAutoStart
        Assert-Equal 3 @($doc.service.onfailure).Count
    }

    It 'endpoint.json: 설계 4.3 모양, 둘째 주소는 내부 주소' {
        $e = New-FmEndpoint $script:cfg @("-----BEGIN CERTIFICATE-----`nAAA`n-----END CERTIFICATE-----`n")
        Assert-Equal 'https://203.0.113.10:8443' $e.urls[0]
        Assert-Equal 'https://192.168.0.10:8443' $e.urls[1]
        Assert-Equal 'pinned' $e.tls.mode
        Assert-Equal 1 @($e.tls.ca_pem).Count
        Assert-True $e.updated_at
        $e2 = New-FmEndpoint $script:cfg @("-----BEGIN CERTIFICATE-----`nAAA`n-----END CERTIFICATE-----`n")
        $e2.updated_at = '1999-01-01T00:00:00Z'
        Assert-True (Test-FmEndpointSame $e $e2) '시각만 다르면 같다'
    }

    It '폴더 권한 계획: 데이터 폴더는 상속을 끊고 넓은 그룹이 없다' {
        $plan = Get-FmAclPlan -Paths $script:ctx.Paths -DataDir $script:cfg.data_dir -CloudBackupDir 'C:\Users\홍길동\My Drive\Folio 백업\FolioMessenger'
        $s = Get-FmSids
        $data = $plan | Where-Object { $_.Path -eq 'D:\Folio Data' }
        Assert-True $data.Protected '데이터 폴더 상속 끊기'
        foreach ($item in $plan) {
            foreach ($ace in $item.Aces) { Assert-False ($script:SidBroadSet -contains $ace.Sid) "넓은 그룹 ACE: $($item.Path)" }
        }
        $secret = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\config\proxy-secret' }
        Assert-True $secret.Protected
        Assert-Equal 3 @($secret.Aces).Count
        Assert-True (@($secret.Aces | Where-Object { $_.Sid -eq $s.Messenger }).Count -eq 1) '메신저만 읽는다'
        Assert-False (@($secret.Aces | Where-Object { $_.Sid -eq $s.Backup -or $_.Sid -eq $s.Caddy }).Count) 'Caddy·백업은 못 읽는다'
        $caddy = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\caddy' }
        Assert-True $caddy.Protected
        Assert-False (@($caddy.Aces | Where-Object { $_.Sid -eq $s.Messenger -or $_.Sid -eq $s.Backup }).Count) 'Caddy 폴더는 Caddy만'
        $pki = $plan | Where-Object { $_.Path -eq 'C:\FolioMessenger\caddy\data\pki\authorities\local' }
        Assert-True $pki.Optional 'Caddy가 나중에 만드는 폴더'
        Assert-False $pki.Protected '위(Caddy 폴더)의 Caddy·관리자 권한을 물려받는다'
        Assert-Equal 1 @($pki.Aces).Count
        Assert-True (@($pki.Aces | Where-Object { $_.Sid -eq $s.Backup -and $_.Rights -eq 'Read' -and $_.Type -eq 'Allow' }).Count -eq 1) '사설 CA는 백업 서비스가 읽기만'
        $cloud = $plan | Where-Object { $_.Path -like '*Folio 백업\FolioMessenger' }
        Assert-False $cloud.Protected '클라우드 폴더는 사용자 권한(동기화 프로그램)을 남긴다'
        Assert-True (@($cloud.Aces | Where-Object { $_.Sid -eq $s.Backup -and $_.Rights -eq 'Modify' }).Count -eq 1)
        Assert-True (@($cloud.Aces | Where-Object { $_.Sid -eq $s.Messenger -and $_.Type -eq 'Deny' }).Count -eq 1) '메신저는 백업에 쓰지 못한다'
        $staging = $plan | Where-Object { $_.Path -eq 'D:\Folio Data\backups' }
        Assert-True (@($staging.Aces | Where-Object { $_.Sid -eq $s.Messenger -and $_.Rights -eq 'Read' -and $_.Scope -eq 'ThisAndFiles' }).Count -eq 1) '메신저는 last_backup.json만 읽는다'
    }

    It '명령줄 인용: 공백·따옴표·끝의 역슬래시' {
        Assert-Equal 'a "b c" "" "d\"e" "C:\x y\\"' (ConvertTo-FmArgString @('a', 'b c', '', 'd"e', 'C:\x y\'))
        Assert-Equal 'C:\FolioMessenger\x' (ConvertTo-FmArgString @('C:\FolioMessenger\x'))
    }

    It '비밀 가리기' {
        Add-FmSecret 'hunter2-secret'
        Assert-Equal 'x *** y fm_sess_***' (Protect-FmText 'x hunter2-secret y fm_sess_abcDEF123')
    }

    It '백업 점검: 사설 CA 모드에서 CA가 빠진 백업은 경고' {
        $pinned = @{ tls_mode = 'pinned' }
        Assert-True (Get-FmBackupCaWarning $pinned @{ ok = $true; caddy_files = 0; caddy_warning = 'EPERM' }) 'CA 0개'
        Assert-True ((Get-FmBackupCaWarning $pinned @{ ok = $true; caddy_files = 0; caddy_warning = 'EPERM' }) -like '*EPERM*') '까닭을 보인다'
        Assert-Equal $null (Get-FmBackupCaWarning $pinned @{ ok = $true; caddy_files = 4 })
        Assert-Equal $null (Get-FmBackupCaWarning $pinned @{ ok = $true }) '예전 서버의 기록(값 없음)'
        Assert-Equal $null (Get-FmBackupCaWarning @{ tls_mode = 'public' } @{ ok = $true; caddy_files = 0 }) '공인 인증서 모드'
    }

    It '버전 비교' {
        Assert-True ((Compare-FmVersion '0.10.0' '0.9.9') -gt 0)
        Assert-True ((Compare-FmVersion 'v1.0.0' '1.0.0') -eq 0)
    }

    It '인증서: SAN의 IP를 언어와 무관하게 읽고, 고정한 루트로만 체인을 통과시킨다' {
        $X = 'System.Security.Cryptography.X509Certificates'
        $rootKey = [System.Security.Cryptography.ECDsa]::Create()
        $rootReq = New-Object "$X.CertificateRequest"('CN=Test Root', $rootKey, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
        $rootReq.CertificateExtensions.Add((New-Object "$X.X509BasicConstraintsExtension"($true, $false, 0, $true)))
        $root = $rootReq.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(10))
        $leafKey = [System.Security.Cryptography.ECDsa]::Create()
        $leafReq = New-Object "$X.CertificateRequest"('CN=leaf', $leafKey, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
        $san = New-Object "$X.SubjectAlternativeNameBuilder"
        $san.AddIpAddress([System.Net.IPAddress]::Parse('203.0.113.10'))
        $leafReq.CertificateExtensions.Add($san.Build())
        $serial = [byte[]](1, 2, 3, 4)
        $leaf = $leafReq.Create($root, [DateTimeOffset]::Now.AddHours(-1), [DateTimeOffset]::Now.AddDays(7), $serial)
        Assert-Equal '203.0.113.10' (@(Get-FmCertIpAddresses $leaf) -join ',')
        Assert-True (Test-FmCertChain $leaf @($root)).Ok '고정 루트로 통과'
        $otherKey = [System.Security.Cryptography.ECDsa]::Create()
        $otherReq = New-Object "$X.CertificateRequest"('CN=Other Root', $otherKey, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
        $otherReq.CertificateExtensions.Add((New-Object "$X.X509BasicConstraintsExtension"($true, $false, 0, $true)))
        $other = $otherReq.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(10))
        Assert-False (Test-FmCertChain $leaf @($other)).Ok '다른 루트는 거부'
        $pem = "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($root.RawData, 'InsertLineBreaks') + "`n-----END CERTIFICATE-----`n"
        Assert-Equal $root.Thumbprint (ConvertFrom-FmPem $pem).Thumbprint
    }
}
