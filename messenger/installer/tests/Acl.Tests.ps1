# 실제 ACL 함수 시험: 임시 폴더에 SID로 권한을 걸고 다시 읽어 대조한다.
# 관리자 권한이 필요 없다. 시험하는 사용자의 SID를 계획에 더해 자기 접근을 남긴다.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe '폴더 권한(실제 ACL)' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        foreach ($f in $script:FmLibFiles) { . $f }
        $script:ctx = New-FmContext -InstallRoot 'C:\FolioMessenger' -Mode 'real'
        $script:dir = New-FmTempDir 'acl'
        $script:me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $script:svc = Get-FmServiceSid 'FolioMessenger'
        $script:item = [pscustomobject]@{
            Path = $script:dir; Protected = $true; Kind = 'Dir'
            Aces = @((New-FmAce $script:SidSystem 'Full'), (New-FmAce $script:SidAdmins 'Full'), (New-FmAce $script:me 'Full'), (New-FmAce $script:svc 'Modify'))
        }
    }
    AfterAll {
        Remove-FmTestDir $script:dir
    }

    It '상속을 끊고 계획한 SID만 남긴다' {
        Set-FmAclReal $script:item
        $problems = @(Get-FmAclProblemsReal $script:item)
        Assert-Equal 0 $problems.Count ($problems -join '; ')
        Assert-Equal 0 @(Get-FmBroadAccessReal $script:dir).Count
        $sec = [System.IO.Directory]::GetAccessControl($script:dir)
        Assert-True $sec.AreAccessRulesProtected
    }

    It '다시 걸어도 같은 결과(ACE가 늘지 않는다)' {
        Set-FmAclReal $script:item
        $rules = @([System.IO.Directory]::GetAccessControl($script:dir).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
        Assert-Equal 4 $rules.Count
    }

    It '하위 파일이 서비스 SID 권한을 물려받는다' {
        $f = Join-Path $script:dir 'x.txt'
        [System.IO.File]::WriteAllText($f, 'x')
        $rules = @([System.IO.File]::GetAccessControl($f).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
        Assert-True (@($rules | Where-Object { $_.IdentityReference.Value -eq $script:svc -and $_.IsInherited }).Count -ge 1)
    }

    It '누가 Users 읽기를 더하면 점검이 잡는다' {
        $sec = [System.IO.Directory]::GetAccessControl($script:dir)
        $sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($script:SidUsers)), 'Read', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
        [System.IO.Directory]::SetAccessControl($script:dir, $sec)
        Assert-True (@(Get-FmBroadAccessReal $script:dir) -contains $script:SidUsers)
        Assert-True (@(Get-FmAclProblemsReal $script:item).Count -ge 1) '계획에 없는 권한'
        Set-FmAclReal $script:item
        Assert-Equal 0 @(Get-FmBroadAccessReal $script:dir).Count '다시 맞추면 사라진다'
    }
}
