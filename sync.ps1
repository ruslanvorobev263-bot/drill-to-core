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
        Write-Host "Все изменения успешно отправлены на GitHub." -ForegroundColor Green
    }
}
