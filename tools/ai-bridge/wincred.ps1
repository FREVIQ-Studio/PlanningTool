$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class BridgeCredentials {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Credential {
        public int Flags, Type;
        public string Target, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int Size;
        public IntPtr Blob;
        public int Persist, AttributeCount;
        public IntPtr Attributes;
        public string Alias, UserName;
    }
    const int Generic = 1, LocalMachine = 2, NotFound = 1168;
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredRead(string name, int type, int flags, out IntPtr result);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredWrite(ref Credential credential, int flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredDelete(string name, int type, int flags);
    [DllImport("advapi32.dll")]
    static extern void CredFree(IntPtr credential);

    public static string Read(string name) {
        IntPtr pointer;
        if (!CredRead(name, Generic, 0, out pointer)) {
            int error = Marshal.GetLastWin32Error();
            if (error == NotFound) return null;
            throw new Win32Exception(error);
        }
        try {
            var credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            return Marshal.PtrToStringUni(credential.Blob, credential.Size / 2);
        } finally { CredFree(pointer); }
    }
    public static void Write(string name, string value) {
        if (value.Length > 1000) throw new ArgumentOutOfRangeException();
        var blob = Marshal.StringToCoTaskMemUni(value);
        try {
            var credential = new Credential {
                Type = Generic, Target = name, Persist = LocalMachine,
                Size = value.Length * 2, Blob = blob
            };
            if (!CredWrite(ref credential, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { Marshal.ZeroFreeCoTaskMemUnicode(blob); }
    }
    public static void Delete(string name) {
        if (!CredDelete(name, Generic, 0)) {
            int error = Marshal.GetLastWin32Error();
            if (error != NotFound) throw new Win32Exception(error);
        }
    }
}
'@

$lockStream = $null
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        try {
            $request = ConvertFrom-Json -InputObject $line
            $value = $null
            switch ($request.op) {
                'read' { $value = [BridgeCredentials]::Read($request.name) }
                'write' { [BridgeCredentials]::Write($request.name, $request.value) }
                'delete' { [BridgeCredentials]::Delete($request.name) }
                'lock' {
                    if ($null -ne $lockStream) { throw 'Lock already held' }
                    $timer = [Diagnostics.Stopwatch]::StartNew()
                    while ($null -eq $lockStream) {
                        try {
                            $lockStream = [IO.File]::Open($request.path, 'OpenOrCreate', 'ReadWrite', 'None')
                        } catch [IO.IOException] {
                            if (($_.Exception.HResult -band 0xFFFF) -ne 32) { throw }
                            if ($timer.ElapsedMilliseconds -ge 30000) { break }
                            Start-Sleep -Milliseconds 50
                        }
                    }
                    $value = $null -ne $lockStream
                }
                'unlock' {
                    $lockStream.Dispose()
                    $lockStream = $null
                }
                default { throw 'Unknown operation' }
            }
            [Console]::WriteLine((ConvertTo-Json -Compress @{ ok = $true; value = $value }))
        } catch {
            [Console]::WriteLine('{"ok":false}')
        }
    }
} finally {
    if ($null -ne $lockStream) { $lockStream.Dispose() }
}
