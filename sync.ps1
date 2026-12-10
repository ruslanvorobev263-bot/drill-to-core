param(
    [Parameter(Position = 0)]
    [ValidateSet("pull", "push", "status")]
    [string]$Action = "status",

    [Parameter(Position = 1)]
    [string]$Message = ""
)

$ErrorActionPreference = "Stop"

switch ($Action) {
    "status" {
        git fetch origin
        git status -sb
        Write-Host "`nПоследние коммиты:" -ForegroundColor Cyan
        git log --oneline -n 5
    }
    "pull" {
        $dirty = git status --porcelain
        if ($dirty) {
            Write-Host "Найдены локальные несохранённые изменения. Временно прячем (git stash)..." -ForegroundColor Yellow
            git stash push -u -m "auto-stash before pull"
            $stashed = $true
        } else {
            $stashed = $false
        }

        git pull --rebase origin main

        if ($stashed) {
            Write-Host "Возвращаем локальные изменения (git stash pop)..." -ForegroundColor Yellow
            git stash pop
        }
        Write-Host "Репозиторий обновлён до последней версии." -ForegroundColor Green
    }
    "push" {
        git add -A
        $changes = git status --porcelain
        if (-not $changes) {
            Write-Host "Нет локальных изменений для коммита. Проверяем отправку..." -ForegroundColor Yellow
            git push origin main
            exit 0
        }

        if ([string]::IsNullOrWhiteSpace($Message)) {
            $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm"
            $Message = "Sync progress ($timestamp)"
        }

        git commit -m $Message
        git push origin main
        Write-Host "Все изменения успешно отправлены на GitHub (main)." -ForegroundColor Green

        # Автоматически обновляем VK-сборку в ветке gh-pages
        Write-Host "Обновляем VK-сборку в ветке gh-pages..." -ForegroundColor Cyan
        $tmp = Join-Path $env:TEMP "drill-gh-pages-sync"
        if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        git clone --no-local -q (Get-Location).Path $tmp
        Push-Location $tmp
        try {
            git checkout --orphan gh-pages -q
            $html = Get-Content "index.html" -Raw -Encoding UTF8
            $vkTag = "  <meta name=`"game-platform`" content=`"vk`" />`r`n  <script src=`"assets/sdk/vk-bridge.min.js`"></script>"
            $html = $html -replace '\s*<script src="/sdk\.js"></script>', "`r`n$vkTag"
            [System.IO.File]::WriteAllText((Join-Path $tmp "index.html"), $html, (New-Object System.Text.UTF8Encoding($false)))
            New-Item -ItemType File -Path (Join-Path $tmp ".nojekyll") -Force | Out-Null
            Remove-Item "docs", "sync.cmd", "sync.ps1", "GEMINI.md" -Recurse -Force -ErrorAction SilentlyContinue
            git remote set-url origin "https://github.com/ruslanvorobev263-bot/drill-to-core.git"
            git add -A
            git commit -q -m "Deploy VK build from main"
            git push -f -q origin gh-pages
            if ($LASTEXITCODE -ne 0) { throw "Failed to push gh-pages" }
        } finally {
            $ErrorActionPreference = $prevPref
            Pop-Location
            Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
        Write-Host "VK-сборка на gh-pages обновлена (GitHub Pages подхватит за ~30 сек)." -ForegroundColor Green
    }
}
