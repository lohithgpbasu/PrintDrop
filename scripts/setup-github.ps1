# Run once, as the repository owner, AFTER the first push. Needs the GitHub CLI: gh auth login
param([string]$Repo = "lohithgpbasu/PrintDrop")
$ErrorActionPreference = "Stop"

function Assert-Gh([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "Failed: $Step. Auto-merge was not switched on." }
}

$protection = @{
    required_status_checks        = @{ strict = $true; contexts = @("gate", "CodeQL") }
    enforce_admins                = $false   # lets a solo owner merge their own protected changes
    required_pull_request_reviews = @{
        require_code_owner_reviews      = $true
        required_approving_review_count = 0
        dismiss_stale_reviews           = $true
    }
    restrictions                  = $null
    allow_force_pushes            = $false
    allow_deletions               = $false
} | ConvertTo-Json -Depth 5

$protection | gh api -X PUT "repos/$Repo/branches/main/protection" --input -
Assert-Gh "protecting main"
gh repo edit $Repo --enable-auto-merge --delete-branch-on-merge
Assert-Gh "enabling auto-merge"
'{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}' |
    gh api -X PATCH "repos/$Repo" --input -
Assert-Gh "enabling secret scanning"
gh api -X PUT "repos/$Repo/vulnerability-alerts"
Assert-Gh "enabling vulnerability alerts"
# Last on purpose: the auto-merge workflow stays off until everything above succeeded.
gh variable set AUTOMERGE_ENABLED --repo $Repo --body true
Assert-Gh "setting AUTOMERGE_ENABLED"
Write-Host "Done. Protection is active on $Repo."
