param(
  [Parameter(Mandatory=$true)][string]$Request,
  [string]$Output = "results",
  [string]$Node = "node",
  [switch]$Preview
)
$ErrorActionPreference = "Stop"
$entry = Join-Path $PSScriptRoot "plugins/pink-build/dist/cli/index.js"
$command = if ($Preview) { "preview" } else { "run" }
& $Node $entry $command $Request $Output
exit $LASTEXITCODE
