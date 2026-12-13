# Windows x64. Only unpack a pinned, verified upstream archive, never a model repository.
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$dir=New-Item -ItemType Directory -Path $Destination
$zip=Join-Path $dir.FullName 'llama.zip'
function Receive-VerifiedFile([string]$Url,[string]$File,[string]$Digest){
  curl.exe --fail --silent --show-error --location --retry 2 --proto '=https' -o $File $Url
  if($LASTEXITCODE -ne 0){throw "Runtime download failed"}
  # npm can start Windows PowerShell with the caller's PowerShell Core module path.
  # Do not depend on Get-FileHash or Expand-Archive being discoverable there.
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($File)
  try {
    $actual = [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
    if($actual -ne $Digest){throw "Runtime verification failed"}
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}
Receive-VerifiedFile 'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-vulkan-x64.zip' $zip '71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd'
[void][System.Reflection.Assembly]::Load('System.IO.Compression.FileSystem, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip, (Join-Path $dir.FullName 'upstream'))
$runtime=New-Item -ItemType Directory -Path (Join-Path $dir.FullName 'runtime')
Get-ChildItem (Join-Path $dir.FullName 'upstream') -File | Where-Object {
  $_.Name -match '^(ggml(-base|-vulkan|-cpu-.+)?|libomp|llama(-common|-completion-impl)?|mtmd)\.dll$|^llama-completion\.exe$|^LICENSE'
} | Copy-Item -Destination $runtime.FullName
Receive-VerifiedFile 'https://raw.githubusercontent.com/ggml-org/llama.cpp/88405c1afe4557e6e90e078650d94d61a3a568aa/LICENSE' (Join-Path $runtime.FullName 'LICENSE-llama.cpp') '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'
Receive-VerifiedFile 'https://www.apache.org/licenses/LICENSE-2.0.txt' (Join-Path $runtime.FullName 'LICENSE-Qwen') 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
