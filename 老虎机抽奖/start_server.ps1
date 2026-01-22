param(
  [int]$Port = 8099
)

$ErrorActionPreference = 'Stop'

$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CRLF = [string][char]13 + [string][char]10

function Get-ContentType([string]$Path) {
  $ext = [System.IO.Path]::GetExtension($Path).ToLowerInvariant()
  switch ($ext) {
    '.html' { 'text/html; charset=utf-8' }
    '.htm'  { 'text/html; charset=utf-8' }
    '.css'  { 'text/css; charset=utf-8' }
    '.js'   { 'application/javascript; charset=utf-8' }
    '.json' { 'application/json; charset=utf-8' }
    '.svg'  { 'image/svg+xml' }
    '.png'  { 'image/png' }
    '.jpg'  { 'image/jpeg' }
    '.jpeg' { 'image/jpeg' }
    '.gif'  { 'image/gif' }
    '.ico'  { 'image/x-icon' }
    '.txt'  { 'text/plain; charset=utf-8' }
    default { 'application/octet-stream' }
  }
}

function Write-Response([System.Net.Sockets.NetworkStream]$Stream, [int]$StatusCode, [string]$StatusText, [string]$ContentType, [byte[]]$BodyBytes) {
  $headers = @(
    ('HTTP/1.1 ' + $StatusCode + ' ' + $StatusText)
    ('Date: ' + [DateTime]::UtcNow.ToString('r'))
    'Server: local-static-ps'
    'Connection: close'
    ('Content-Type: ' + $ContentType)
    ('Content-Length: ' + $BodyBytes.Length)
    ''
    ''
  ) -join $CRLF

  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headers)
  try {
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($BodyBytes.Length -gt 0) {
      $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
  } catch [System.IO.IOException] {
    return
  } catch [System.ObjectDisposedException] {
    return
  } catch {
    return
  }
}

function Normalize-RequestPath([string]$RawTarget) {
  if ([string]::IsNullOrWhiteSpace($RawTarget)) { return '/' }
  $target = $RawTarget.Trim()
  $q = $target.IndexOf('?')
  if ($q -ge 0) { $target = $target.Substring(0, $q) }
  if ($target -eq '') { $target = '/' }
  try {
    return [System.Uri]::UnescapeDataString($target)
  } catch {
    return $target
  }
}

function Resolve-LocalPath([string]$RequestPath) {
  $p = $RequestPath
  if ($p.StartsWith('/')) { $p = $p.Substring(1) }
  $p = $p.Replace([char]'/', [System.IO.Path]::DirectorySeparatorChar)
  if ($p -eq '') { $p = 'index.html' }
  if ($p.Contains('..')) { return $null }
  $full = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($BaseDir, $p))
  $baseFull = [System.IO.Path]::GetFullPath($BaseDir)
  if (-not $full.StartsWith($baseFull, [System.StringComparison]::OrdinalIgnoreCase)) { return $null }
  if (Test-Path -LiteralPath $full -PathType Container) {
    $full = [System.IO.Path]::Combine($full, 'index.html')
  }
  return $full
}

function Read-RequestLine([System.IO.Stream]$Stream) {
  $buffer = New-Object byte[] 4096
  $sb = New-Object System.Text.StringBuilder
  while ($true) {
    $read = $Stream.Read($buffer, 0, $buffer.Length)
    if ($read -le 0) { break }
    $chunk = [System.Text.Encoding]::ASCII.GetString($buffer, 0, $read)
    [void]$sb.Append($chunk)
    if ($sb.ToString().Contains($CRLF)) { break }
    if ($sb.Length -gt 8192) { break }
  }
  $text = $sb.ToString()
  $idx = $text.IndexOf($CRLF)
  if ($idx -lt 0) { return $null }
  return $text.Substring(0, $idx)
}

function Read-Request([System.IO.Stream]$Stream) {
  $buffer = New-Object byte[] 4096
  $mem = New-Object System.IO.MemoryStream
  $headerEnd = -1
  while ($true) {
    $read = $Stream.Read($buffer, 0, $buffer.Length)
    if ($read -le 0) { break }
    $mem.Write($buffer, 0, $read)
    $text = [System.Text.Encoding]::ASCII.GetString($mem.ToArray())
    $idx = $text.IndexOf($CRLF + $CRLF)
    if ($idx -ge 0) {
      $headerEnd = $idx + 4
      break
    }
    if ($mem.Length -gt 65536) { break }
  }
  if ($headerEnd -lt 0) { return $null }
  $raw = $mem.ToArray()
  $headerText = [System.Text.Encoding]::ASCII.GetString($raw, 0, $headerEnd)
  $lines = $headerText.Split($CRLF)
  if ($lines.Length -lt 1) { return $null }
  $requestLine = $lines[0]
  $parts = $requestLine.Split(' ')
  if ($parts.Length -lt 2) { return $null }
  $method = $parts[0].ToUpperInvariant()
  $target = $parts[1]
  $headers = @{}
  for ($i = 1; $i -lt $lines.Length; $i++) {
    $line = $lines[$i]
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $sep = $line.IndexOf(':')
    if ($sep -lt 1) { continue }
    $name = $line.Substring(0, $sep).Trim().ToLowerInvariant()
    $value = $line.Substring($sep + 1).Trim()
    $headers[$name] = $value
  }
  $contentLength = 0
  if ($headers.ContainsKey('content-length')) {
    [int]::TryParse($headers['content-length'], [ref]$contentLength) | Out-Null
  }
  $bodyBytes = New-Object byte[] $contentLength
  $remaining = $raw.Length - $headerEnd
  $offset = 0
  if ($contentLength -gt 0 -and $remaining -gt 0) {
    $copy = [Math]::Min($remaining, $contentLength)
    [Array]::Copy($raw, $headerEnd, $bodyBytes, 0, $copy)
    $offset = $copy
  }
  while ($offset -lt $contentLength) {
    $read = $Stream.Read($bodyBytes, $offset, $contentLength - $offset)
    if ($read -le 0) { break }
    $offset += $read
  }
  return @{ Method = $method; Target = $target; Headers = $headers; BodyBytes = $bodyBytes }
}

function Start-ListenerWithFallback([int]$PreferredPort) {
  $maxAttempts = 50
  for ($i = 0; $i -lt $maxAttempts; $i++) {
    $candidate = $PreferredPort + $i
    $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $candidate)
    try {
      $l.Start()
      return @{ Listener = $l; Port = $candidate }
    } catch [System.Net.Sockets.SocketException] {
      $l.Stop()
      if ($_.Exception.SocketErrorCode -eq [System.Net.Sockets.SocketError]::AddressAlreadyInUse) {
        continue
      }
      throw
    } catch {
      $l.Stop()
      throw
    }
  }
  throw ("No available port found in range {0}-{1}." -f $PreferredPort, ($PreferredPort + $maxAttempts - 1))
}

$start = Start-ListenerWithFallback $Port
$listener = $start.Listener
$Port = $start.Port

$url = 'http://localhost:' + $Port + '/'
Write-Host ('Server running at: ' + $url)
Write-Host 'Keep this window open. Close to stop.'

try {
  Start-Process $url | Out-Null
} catch {}

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $req = Read-Request $stream
      if (-not $req) {
        Write-Response $stream 400 'Bad Request' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Bad Request'))
        continue
      }

      $method = $req.Method
      $rawTarget = $req.Target
      if ($method -ne 'GET' -and $method -ne 'HEAD' -and $method -ne 'POST') {
        Write-Response $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
        continue
      }

      $requestPath = Normalize-RequestPath $rawTarget
      if ($requestPath -eq '/api/prizes') {
        if ($method -ne 'POST') {
          Write-Response $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
          continue
        }
        $bodyText = [System.Text.Encoding]::UTF8.GetString($req.BodyBytes)
        try {
          $parsed = $bodyText | ConvertFrom-Json
          if (-not ($parsed -is [System.Array])) {
            throw 'Invalid prizes payload'
          }
        } catch {
          Write-Response $stream 400 'Bad Request' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Bad Request'))
          continue
        }
        $targetPath = [System.IO.Path]::Combine($BaseDir, 'prizes.json')
        [System.IO.File]::WriteAllText($targetPath, $bodyText, [System.Text.Encoding]::UTF8)
        Write-Response $stream 200 'OK' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"ok":true}'))
        continue
      }
      if ($requestPath -eq '/api/photowall') {
        $dir = [System.IO.Path]::Combine($BaseDir, 'photowall')
        $exts = @('.jpg', '.jpeg', '.png', '.gif', '.webp')
        $files = @()
        if (Test-Path -LiteralPath $dir -PathType Container) {
          $files = Get-ChildItem -LiteralPath $dir -File | Where-Object { $exts -contains $_.Extension.ToLowerInvariant() } | Sort-Object Name | ForEach-Object { '/photowall/' + $_.Name }
        }
        $json = $files | ConvertTo-Json -Compress
        Write-Response $stream 200 'OK' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($json))
        continue
      }
      $localPath = Resolve-LocalPath $requestPath
      if (-not $localPath) {
        Write-Response $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden'))
        continue
      }

      if (-not (Test-Path -LiteralPath $localPath -PathType Leaf)) {
        Write-Response $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Not Found'))
        continue
      }

      $contentType = Get-ContentType $localPath
      $body = if ($method -eq 'HEAD') { New-Object byte[] 0 } else { [System.IO.File]::ReadAllBytes($localPath) }
      Write-Response $stream 200 'OK' $contentType $body
    } catch [System.IO.IOException] {
      continue
    } catch [System.ObjectDisposedException] {
      continue
    } catch {
      continue
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
