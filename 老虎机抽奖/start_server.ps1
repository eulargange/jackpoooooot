param(
  [ValidateRange(0, 65535)]
  [int]$Port = 8099,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$CRLF = [string][char]13 + [string][char]10

function Get-ContentType([string]$Path) {
  $ext = [System.IO.Path]::GetExtension($Path).ToLowerInvariant()
  switch ($ext) {
    '.html' { 'text/html; charset=utf-8' }
    '.htm'  { 'text/html; charset=utf-8' }
    '.css'  { 'text/css; charset=utf-8' }
    '.js'   { 'application/javascript; charset=utf-8' }
    '.json' { 'application/json; charset=utf-8' }
    '.webmanifest' { 'application/manifest+json' }
    '.mp3'  { 'audio/mpeg' }
    '.wav'  { 'audio/wav' }
    '.webp' { 'image/webp' }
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

function Write-Response([System.Net.Sockets.NetworkStream]$Stream, [int]$StatusCode, [string]$StatusText, [string]$ContentType, [byte[]]$BodyBytes, [switch]$HeadOnly, [switch]$NoStore) {
  $headers = @(
    ('HTTP/1.1 ' + $StatusCode + ' ' + $StatusText)
    ('Date: ' + [DateTime]::UtcNow.ToString('r'))
    'Server: local-static-ps'
    'Connection: close'
    ('Content-Type: ' + $ContentType)
    ('Content-Length: ' + $BodyBytes.Length)
    'X-Content-Type-Options: nosniff'
  )
  if ($NoStore) { $headers += 'Cache-Control: no-store' }
  $headers = ($headers + @('', '')) -join $CRLF

  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headers)
  try {
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if (-not $HeadOnly -and $BodyBytes.Length -gt 0) {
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
  $lines = $headerText -split '\r\n'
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
    if (-not [int]::TryParse($headers['content-length'], [ref]$contentLength) -or $contentLength -lt 0) {
      return $null
    }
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
  if ($offset -ne $contentLength) { return $null }
  return @{ Method = $method; Target = $target; Headers = $headers; BodyBytes = $bodyBytes }
}

function Start-ListenerWithFallback([int]$PreferredPort) {
  $lastPort = [Math]::Min($PreferredPort + 50, 65535)
  for ($i = 0; $PreferredPort + $i -le $lastPort; $i++) {
    $candidate = $PreferredPort + $i
    $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $candidate)
    try {
      $l.Start()
      return @{ Listener = $l; Port = $l.LocalEndpoint.Port }
    } catch {
      $l.Stop()
      $cause = $_.Exception.GetBaseException()
      if ($cause -is [System.Net.Sockets.SocketException] -and
          $cause.SocketErrorCode -eq [System.Net.Sockets.SocketError]::AddressAlreadyInUse) { continue }
      throw
    }
  }
  throw ("No available port found in range {0}-{1}." -f $PreferredPort, $lastPort)
}


function Fail-Request([int]$Status, [string]$Message) {
  $errorDetails = New-Object System.Exception($Message)
  $errorDetails.Data['HttpStatus'] = $Status
  throw $errorDetails
}

function Send-Json($Stream, [int]$Status, $Value, [switch]$HeadOnly) {
  $statusTexts = @{ 200 = 'OK'; 400 = 'Bad Request'; 403 = 'Forbidden'
                    404 = 'Not Found'; 405 = 'Method Not Allowed'; 500 = 'Internal Server Error' }
  $json = ConvertTo-Json -InputObject $Value -Depth 100 -Compress
  Write-Response $Stream $Status $statusTexts[$Status] 'application/json; charset=utf-8' ($Utf8.GetBytes($json)) -HeadOnly:$HeadOnly -NoStore
}

function Resolve-AppPath([string[]]$Parts) {
  $current = $BaseDir
  foreach ($part in $Parts) {
    if ($part -eq '..' -or $part.IndexOfAny([System.IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
        $part.Contains('/') -or $part.Contains('\') -or $part.Contains(':') -or
        ($env:OS -eq 'Windows_NT' -and ($part -match '[. ]$|^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)'))) {
      Fail-Request 403 'Forbidden path'
    }
    $current = Join-Path $current $part
    $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
      Fail-Request 403 'Forbidden path'
    }
  }
  return $current
}

function Convert-JsonValue([string]$Json) {
  # Wrapping preserves single-element arrays, empty arrays and explicit null.
  $token = '\G(?:[ \t\r\n]+|"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|[{}\[\],:])'
  $end = 0
  $previous = ''
  $depth = 0
  foreach ($match in [regex]::Matches($Json, $token)) {
    $end += $match.Length
    $current = $match.Value.Trim()
    if (-not $current) { continue }
    if ($current -in @('{', '[')) { $depth++ }
    if ($current -in @('}', ']')) {
      $depth--
      if ($depth -lt 0 -or $previous -eq ',') { throw 'Invalid JSON value' }
    }
    $previous = $current
  }
  if ($end -ne $Json.Length -or $depth -ne 0 -or -not $previous) { throw 'Invalid JSON value' }
  $options = @{ InputObject = ('{"value":[' + $Json + ']}'); ErrorAction = 'Stop' }
  if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $options.DateKind = 'String' }
  if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('AsHashtable')) { $options.AsHashtable = $true }
  $value = (ConvertFrom-Json @options).value
  if ($value.Length -ne 1) { throw 'Invalid JSON value' }
  return ,$value[0]
}

function Read-JsonFile([string]$Path, $DefaultValue) {
  if (-not [System.IO.File]::Exists($Path)) { return ,$DefaultValue }
  return ,(Convert-JsonValue ([System.IO.File]::ReadAllText($Path, $Utf8)))
}

function Write-JsonFile([string]$Path, $Value) {
  $directory = [System.IO.Path]::GetDirectoryName($Path)
  [void][System.IO.Directory]::CreateDirectory($directory)
  $temporary = Join-Path $directory ([System.IO.Path]::GetRandomFileName())
  try {
    $json = ConvertTo-Json -InputObject $Value -Depth 100
    [System.IO.File]::WriteAllText($temporary, $json + "`n", $Utf8)
    if ([System.IO.File]::Exists($Path)) {
      [System.IO.File]::Replace($temporary, $Path, [NullString]::Value)
    } else {
      [System.IO.File]::Move($temporary, $Path)
    }
  } finally {
    [System.IO.File]::Delete($temporary)
  }
}

function Get-PrizeInteger($Value, $DefaultValue) {
  if ($Value -is [int] -or $Value -is [long] -or $Value -is [System.Numerics.BigInteger]) { return $Value }
  if ($Value -is [string] -and $Value.Trim() -match '^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$') {
    $whole = 0L
    if ([long]::TryParse($Value, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$whole)) {
      return $whole
    }
    $number = 0.0
    if ([double]::TryParse($Value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) {
      $Value = $number
    }
  }
  if ($Value -is [double] -and -not [double]::IsInfinity($Value) -and -not [double]::IsNaN($Value)) {
    $whole = [Math]::Truncate($Value)
    if ($whole -ge -9223372036854775808.0 -and $whole -lt 9223372036854775808.0) { return [long]$whole }
    return [System.Numerics.BigInteger]::new($whole)
  }
  return $DefaultValue
}

function Test-JsonObject($Value) {
  return ($Value -is [System.Management.Automation.PSCustomObject] -or $Value -is [System.Collections.IDictionary])
}

function Normalize-Prizes($Payload) {
  if ($Payload -isnot [System.Array]) { Fail-Request 400 'Prizes must be a JSON array' }
  $index = 0
  $prizes = @(foreach ($prize in $Payload) {
    $index++
    if (-not (Test-JsonObject $prize)) { Fail-Request 400 'Each prize must be a JSON object' }
    $blacklist = @()
    if ($prize.PSObject.Properties['blacklist'] -or
        ($prize -is [System.Collections.IDictionary] -and $prize.Contains('blacklist'))) {
      $blacklist = $prize.blacklist
      if ($blacklist -isnot [System.Array]) { Fail-Request 400 'Blacklist must be an array of integers and strings' }
    }
    foreach ($entry in $blacklist) {
      if ($entry -isnot [string] -and $entry -isnot [int] -and $entry -isnot [long] -and $entry -isnot [System.Numerics.BigInteger]) {
        Fail-Request 400 'Blacklist must be an array of integers and strings'
      }
    }
    $count = Get-PrizeInteger $prize.count 0
    $drawCount = Get-PrizeInteger $prize.drawCount 3
    @{
      id = Get-PrizeInteger $prize.id $index
      name = ([string]$prize.name).Trim()
      count = if ($count -lt 0) { 0 } else { $count }
      drawCount = if ($drawCount -lt 0) { 0 } elseif ($drawCount -gt 5) { 5 } else { $drawCount }
      blacklist = $blacklist
    }
  })
  return ,$prizes
}

function Get-BackupFiles([string]$Directory) {
  $files = @()
  if ([System.IO.Directory]::Exists($Directory)) {
    $files = @(Get-ChildItem -LiteralPath $Directory -File | Where-Object {
      $_.Extension -ceq '.json' -and -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
    } | Sort-Object LastWriteTimeUtc, Name -Descending)
  }
  return ,$files
}

function New-Backup($Payload) {
  $directory = Resolve-AppPath @('data', 'backups')
  $stem = [DateTime]::UtcNow.ToString('yyyyMMdd_HHmmss')
  $name = "backup_${stem}.json"
  $suffix = 1
  while (Test-Path -LiteralPath (Join-Path $directory $name)) {
    $name = 'backup_{0}_{1:00}.json' -f $stem, $suffix
    $suffix++
  }
  Write-JsonFile (Join-Path $directory $name) $Payload
  $oldFiles = (Get-BackupFiles $directory) | Select-Object -Skip 30
  foreach ($file in $oldFiles) { [System.IO.File]::Delete($file.FullName) }
  return @{ ok = $true; name = $name }
}

function Invoke-Api([string]$Path, $Request) {
  if ($Request.Method -eq 'POST') {
    if ($Path -cnotin @('/api/prizes', '/api/state', '/api/backups')) {
      if ($Path -cin @('/api/health', '/api/photowall') -or $Path.StartsWith('/api/backups/')) {
        Fail-Request 405 'Method not allowed'
      }
      Fail-Request 404 'API endpoint not found'
    }
    $payload = $null
    if ($Request.BodyBytes.Length -gt 0) {
      try {
        $body = $Utf8.GetString($Request.BodyBytes).TrimStart([char]0xFEFF)
        if ([string]::IsNullOrWhiteSpace($body)) { throw 'Empty JSON' }
        $payload = Convert-JsonValue $body
      } catch {
        Fail-Request 400 'Invalid JSON body'
      }
    }
    switch -CaseSensitive ($Path) {
      '/api/prizes' {
        $prizes = Normalize-Prizes $payload
        Write-JsonFile (Resolve-AppPath @('prizes.json')) $prizes
        return @{ ok = $true; count = $prizes.Length }
      }
      '/api/state' {
        if (-not (Test-JsonObject $payload)) { Fail-Request 400 'State must be a JSON object' }
        $updatedAt = [DateTime]::UtcNow.ToString('o')
        if ($payload -is [System.Collections.IDictionary]) { $payload['updatedAt'] = $updatedAt }
        else { Add-Member -InputObject $payload -NotePropertyName updatedAt -NotePropertyValue $updatedAt -Force }
        Write-JsonFile (Resolve-AppPath @('data', 'state.json')) $payload
        return @{ ok = $true; updatedAt = $updatedAt }
      }
      '/api/backups' {
        if ($Request.BodyBytes.Length -eq 0) {
          $payload = @{
            state = Read-JsonFile (Resolve-AppPath @('data', 'state.json')) @{ exists = $false }
            prizes = Read-JsonFile (Resolve-AppPath @('prizes.json')) @()
          }
        }
        return (New-Backup $payload)
      }
    }
  }

  switch -CaseSensitive ($Path) {
    '/api/health' { return @{ ok = $true; version = '2.0.0'; server = 'powershell'; time = [DateTime]::UtcNow.ToString('o') } }
    '/api/prizes' { return ,(Read-JsonFile (Resolve-AppPath @('prizes.json')) @()) }
    '/api/state' { return ,(Read-JsonFile (Resolve-AppPath @('data', 'state.json')) @{ exists = $false }) }
    '/api/backups' {
      $files = Get-BackupFiles (Resolve-AppPath @('data', 'backups'))
      return ,@($files | ForEach-Object {
        @{ name = $_.Name; size = $_.Length; updatedAt = $_.LastWriteTimeUtc.ToString('o') }
      })
    }
    '/api/photowall' {
      $directory = Resolve-AppPath @('photowall')
      [string[]]$names = @()
      if ([System.IO.Directory]::Exists($directory)) {
        $names = @(Get-ChildItem -LiteralPath $directory -File | Where-Object {
          $_.Extension -in @('.jpg', '.jpeg', '.png', '.gif', '.webp') -and
          -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
        } | Select-Object -ExpandProperty Name)
      }
      [Array]::Sort($names, [StringComparer]::Ordinal)
      return ,@($names | ForEach-Object { '/photowall/' + [Uri]::EscapeDataString($_) })
    }
    default {
      if ($Path.StartsWith('/api/backups/')) {
        $name = $Path.Substring('/api/backups/'.Length)
        if ($name.Contains('/') -or $name.Contains(':') -or -not $name.EndsWith('.json', [StringComparison]::Ordinal)) {
          Fail-Request 400 'Invalid backup name'
        }
        $file = Resolve-AppPath @('data', 'backups', $name)
        if (-not [System.IO.File]::Exists($file)) { Fail-Request 404 'Backup not found' }
        return ,(Read-JsonFile $file $null)
      }
      Fail-Request 404 'API endpoint not found'
    }
  }
}

$start = Start-ListenerWithFallback $Port
$listener = $start.Listener
$url = 'http://127.0.0.1:' + $start.Port + '/'
Write-Host ('Server running at: ' + $url)
Write-Host 'Keep this window open. Close to stop.'

try {
  if (-not $NoBrowser) {
    try { Start-Process $url | Out-Null } catch {}
  }
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $stream.ReadTimeout = 10000
      $request = Read-Request $stream
      if (-not $request) { Fail-Request 400 'Bad request' }
      $headOnly = $request.Method -eq 'HEAD'
      if ($request.Method -notin @('GET', 'HEAD', 'POST')) { Fail-Request 405 'Method not allowed' }
      $origin = $request.Headers['origin']
      if ($request.Method -eq 'POST' -and $origin -and $origin -cne ('http://' + $request.Headers['host'])) {
        Fail-Request 403 'Forbidden origin'
      }
      $path = [Uri]::UnescapeDataString(($request.Target -split '\?', 2)[0])
      if (-not $path.StartsWith('/') -or $path.Contains('\') -or $path.Contains([string][char]0) -or
          ($path -split '/') -contains '..') { Fail-Request 403 'Forbidden path' }
      if ($path.StartsWith('/api/')) {
        $value = Invoke-Api $path $request
        Send-Json $stream 200 $value -HeadOnly:$headOnly
        continue
      }
      if ($request.Method -eq 'POST') { Fail-Request 405 'Method not allowed' }
      $parts = @($path -split '/' | Where-Object { $_ -and $_ -ne '.' })
      if ($parts.Length -gt 0 -and $parts[0] -eq 'data') { Fail-Request 403 'Forbidden path' }
      $file = Resolve-AppPath $parts
      if ([System.IO.Directory]::Exists($file)) { $file = Resolve-AppPath ($parts + 'index.html') }
      if (-not [System.IO.File]::Exists($file)) { Fail-Request 404 'File not found' }
      $body = [System.IO.File]::ReadAllBytes($file)
      Write-Response $stream 200 'OK' (Get-ContentType $file) $body -HeadOnly:$headOnly -NoStore:([System.IO.Path]::GetFileName($file) -eq 'prizes.json')
    } catch {
      $status = $_.Exception.Data['HttpStatus']
      if ($status) {
        Send-Json $stream $status @{ error = $_.Exception.Message } -HeadOnly:($request.Method -eq 'HEAD')
      } else {
        Write-Warning $_.Exception.Message
        Send-Json $stream 500 @{ error = 'Unable to complete request' } -HeadOnly:($request.Method -eq 'HEAD')
      }
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
