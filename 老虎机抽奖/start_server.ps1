param(
  [ValidateRange(0, 65535)]
  [int]$Port = 8099,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

# Use the same authoritative service on every platform.
$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Server = Join-Path $BaseDir 'server.py'
$Params = @('-B', $Server, '--port', "$Port")
if ($NoBrowser) { $Params += '--no-browser' }
$Portable = Join-Path $BaseDir 'python\python.exe'
if (Test-Path -LiteralPath $Portable) {
  & $Portable @Params
} elseif (Get-Command py.exe -ErrorAction SilentlyContinue) {
  & py.exe -3 @Params
} elseif (Get-Command python.exe -ErrorAction SilentlyContinue) {
  & python.exe @Params
} else {
  throw 'Lottery v5 requires Python 3.9+ or a portable python\python.exe in the app folder.'
}
exit $LASTEXITCODE
