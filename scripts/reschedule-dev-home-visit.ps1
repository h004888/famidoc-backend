<#
.SYNOPSIS
  Công cụ PowerShell kiểm thử DEV: tìm kiếm buổi khám tại nhà (HOME_VISIT)
  theo Email gia đình / Số hợp đồng / Encounter ID, đổi ngày + khoảng giờ
  bắt đầu–kết thúc thay thế, và mở lại trạng thái để gia đình xác nhận bác sĩ đến.
  Hỗ trợ cả menu tương tác và chạy nhanh 1 lệnh qua tham số CLI.
.EXAMPLE
  .\scripts\reschedule-dev-home-visit.ps1 -Email "family@example.com" -Today -StartTime 14:00 -EndTime 16:00 -Yes
#>

[CmdletBinding()]
param(
  [string]$EnvPath = "",
  [string]$Email = "",
  [string]$ContractNumber = "",
  [string]$EncounterId = "",
  [switch]$List,
  [int]$Index = 0,
  [string]$Date = "",
  [switch]$Today,
  [string]$Slot = "",
  [string]$StartTime = "",
  [string]$EndTime = "",
  [switch]$Yes
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if (-not $EnvPath) {
  $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
  $EnvPath = Join-Path (Split-Path -Parent $scriptDir) ".env"
}

function Parse-DatabaseUrl {
  param([string]$Url)
  if ($Url -match '^postgres(?:ql)?://([^:]+):([^@]+)@([^:/]+)(?::(\d+))?/([^?\s]+)') {
    $port = if ($Matches[4]) { [int]$Matches[4] } else { 5432 }
    return @{
      Host     = $Matches[3]
      Port     = $port
      User     = [System.Uri]::UnescapeDataString($Matches[1])
      Password = [System.Uri]::UnescapeDataString($Matches[2])
      Database = $Matches[5]
    }
  }
  throw "DATABASE_URL không đúng định dạng postgresql://user:pass@host:port/db"
}

function Load-DbConfigFromEnv {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "Không tìm thấy file .env tại: $Path"
  }
  $line = Get-Content -LiteralPath $Path | Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } | Select-Object -First 1
  if (-not $line) {
    throw "Không tìm thấy DATABASE_URL trong $Path"
  }
  $raw = ($line -split '=', 2)[1].Trim().Trim('"').Trim("'")
  return Parse-DatabaseUrl -Url $raw
}

function Read-Prompt {
  param([string]$Label)
  $val = Read-Host $Label
  if ($null -eq $val) { return "" }
  return [string]$val
}

function Parse-TimeHms {
  param([string]$Raw)
  $trimmed = $Raw.Trim()
  if (-not ($trimmed -match '^(\d{1,2}):(\d{2})(?::(\d{2}))?$')) {
    return $null
  }
  $hh = [int]$Matches[1]
  $mm = [int]$Matches[2]
  $ss = if ($Matches[3]) { [int]$Matches[3] } else { 0 }
  if ($hh -lt 0 -or $hh -gt 23 -or $mm -lt 0 -or $mm -gt 59 -or $ss -lt 0 -or $ss -gt 59) {
    return $null
  }
  return ("{0:D2}:{1:D2}:{2:D2}" -f $hh, $mm, $ss)
}

function Invoke-PgPython {
  param(
    [hashtable]$Db,
    [string]$PyCode,
    [string[]]$ExtraArgs = @()
  )
  $env:PG_HOST = $Db.Host
  $env:PG_PORT = [string]$Db.Port
  $env:PG_USER = $Db.User
  $env:PG_PASS = $Db.Password
  $env:PG_DB   = $Db.Database
  $env:PYTHONUTF8 = "1"
  $env:PYTHONIOENCODING = "utf-8"

  $tmpFile = [System.IO.Path]::GetTempFileName() + ".py"
  $prevEap = $ErrorActionPreference
  try {
    [System.IO.File]::WriteAllText($tmpFile, $PyCode, [System.Text.UTF8Encoding]::new($false))
    $ErrorActionPreference = "Continue"
    $out = & python $tmpFile @ExtraArgs 2>&1
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($exitCode -ne 0) {
      throw ($out | Out-String)
    }
    return ($out | Out-String)
  }
  finally {
    $ErrorActionPreference = $prevEap
    Remove-Item -LiteralPath $tmpFile -ErrorAction SilentlyContinue
    Remove-Item Env:PG_HOST, Env:PG_PORT, Env:PG_USER, Env:PG_PASS, Env:PG_DB, Env:PYTHONUTF8, Env:PYTHONIOENCODING -ErrorAction SilentlyContinue
  }
}

function Find-HomeVisits {
  param(
    [hashtable]$Db,
    [ValidateSet("email", "contract", "encounter", "recent")]
    [string]$Mode,
    [string]$Keyword = ""
  )

  $py = @'
import json, os, re, sys, psycopg2
from psycopg2.extras import RealDictCursor

mode = sys.argv[1]
kw = sys.argv[2] if len(sys.argv) > 2 else ""

def extract_dev_window(cancel_reason):
    if not cancel_reason:
        return None, None
    m = re.match(r"^\[SCHEDULE_META:(\{[^\n]*?\})\]", cancel_reason)
    if not m:
        return None, None
    try:
        meta = json.loads(m.group(1))
        return meta.get("devSessionStart"), meta.get("devSessionEnd")
    except Exception:
        return None, None

conn = psycopg2.connect(
    host=os.environ["PG_HOST"],
    port=int(os.environ["PG_PORT"]),
    user=os.environ["PG_USER"],
    password=os.environ["PG_PASS"],
    dbname=os.environ["PG_DB"],
)
try:
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        base_sql = """
            SELECT
                e.id::text AS encounter_id,
                mc.id::text AS contract_id,
                mc.contract_number,
                mc.contract_status::text AS contract_status,
                u.email AS family_email,
                u.full_name AS family_name,
                sp.package_name,
                e.doctor_id::text AS doctor_id,
                du.full_name AS doctor_name,
                e.scheduled_date::text AS scheduled_date,
                e.scheduled_time::text AS scheduled_time,
                COALESCE(e.slot_window, 'MORNING') AS slot_window,
                e.encounter_status::text AS encounter_status,
                e.family_confirmed_arrival_at::text AS arrival_confirmed_at,
                e.doctor_completed_at::text AS doctor_completed_at,
                e.cancel_reason
            FROM encounters e
            JOIN medical_contracts mc ON mc.id = e.contract_id
            JOIN family_units fu ON fu.id = mc.family_id
            JOIN users u ON u.id = fu.representative_user_id
            LEFT JOIN service_packages sp ON sp.id = mc.package_id
            LEFT JOIN doctors d ON d.id = e.doctor_id
            LEFT JOIN users du ON du.id = d.user_id
            WHERE e.encounter_type = 'HOME_VISIT'
        """
        if mode == "email":
            cur.execute(base_sql + " AND LOWER(u.email) LIKE LOWER(%s) ORDER BY e.scheduled_date ASC, e.created_at DESC LIMIT 30", (f"%{kw}%",))
        elif mode == "contract":
            cur.execute(base_sql + " AND LOWER(mc.contract_number) LIKE LOWER(%s) ORDER BY e.scheduled_date ASC, e.created_at DESC LIMIT 30", (f"%{kw}%",))
        elif mode == "encounter":
            cur.execute(base_sql + " AND e.id::text = %s LIMIT 1", (kw,))
        else:
            cur.execute(base_sql + " AND e.encounter_status NOT IN ('CANCELLED', 'COMPLETED') ORDER BY e.scheduled_date ASC, e.created_at DESC LIMIT 15")
        rows = cur.fetchall()
        for r in rows:
            ds, de = extract_dev_window(r.get("cancel_reason"))
            r["dev_session_start"] = ds
            r["dev_session_end"] = de
        print(json.dumps(rows, ensure_ascii=True))
finally:
    conn.close()
'@

  $raw = Invoke-PgPython -Db $Db -PyCode $py -ExtraArgs @($Mode, $Keyword)
  if ([string]::IsNullOrWhiteSpace($raw)) { return @() }
  $parsed = $raw | ConvertFrom-Json
  if ($parsed -is [System.Array]) { return $parsed }
  if ($null -eq $parsed) { return @() }
  return @($parsed)
}

function Apply-Reschedule {
  param(
    [hashtable]$Db,
    [string]$EncounterId,
    [string]$TargetDate,
    [string]$TargetTime,
    [string]$TargetSlot,
    [string]$DevStartTime = "",
    [string]$DevEndTime = ""
  )

  $py = @'
import json, os, re, sys, psycopg2
from psycopg2.extras import RealDictCursor

encounter_id = sys.argv[1]
target_date = sys.argv[2]
target_time = sys.argv[3]
target_slot = sys.argv[4]
dev_start = sys.argv[5].strip() if len(sys.argv) > 5 else ""
dev_end = sys.argv[6].strip() if len(sys.argv) > 6 else ""

slot_label = "Khung Sáng 08:00-11:30" if target_slot == "MORNING" else "Khung Chiều 13:30-17:30"

def rebuild_cancel_reason(raw, next_slot, d_start, d_end):
    meta = {"stage": "AUTO_CONFIRMED", "slotWindow": next_slot}
    note = ""
    if raw:
        m = re.match(r"^\[SCHEDULE_META:(\{[^\n]*?\})\]\s*([\s\S]*)$", raw)
        if m:
            try:
                loaded = json.loads(m.group(1))
                if isinstance(loaded, dict):
                    meta = loaded
            except Exception:
                pass
            note = re.sub(r"\(Khung (Sáng 08:00-11:30|Chiều 13:30-17:30)\)", f"({slot_label})", m.group(2)).strip()
        else:
            note = raw.strip()

    if meta.get("stage") in ("CADENCE_DRAFT", "AWAITING_FAMILY_CONFIRM", "AWAITING_DOCTOR_REVIEW", "MANUAL_SLOT_REQUIRED"):
        meta["stage"] = "AUTO_CONFIRMED"
    meta["slotWindow"] = next_slot
    if d_start and d_end:
        meta["devSessionStart"] = d_start
        meta["devSessionEnd"] = d_end
    else:
        meta.pop("devSessionStart", None)
        meta.pop("devSessionEnd", None)

    meta_str = json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
    return f"[SCHEDULE_META:{meta_str}] {note}".strip()

conn = psycopg2.connect(
    host=os.environ["PG_HOST"],
    port=int(os.environ["PG_PORT"]),
    user=os.environ["PG_USER"],
    password=os.environ["PG_PASS"],
    dbname=os.environ["PG_DB"],
)
try:
    with conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT e.id::text, e.contract_id::text, e.doctor_id::text, e.cancel_reason,
                       mc.contract_status::text AS contract_status
                FROM encounters e
                JOIN medical_contracts mc ON mc.id = e.contract_id
                WHERE e.id = %s::uuid AND e.encounter_type = 'HOME_VISIT'
            """, (encounter_id,))
            enc = cur.fetchone()
            if not enc:
                raise RuntimeError(f"Không tìm thấy buổi HOME_VISIT với id={encounter_id}")
            if not enc["doctor_id"]:
                raise RuntimeError(f"Buổi HOME_VISIT id={encounter_id} chưa có bác sĩ phụ trách.")

            # Dọn HELD hết hạn trước khi kiểm tra xung đột (khớp SlotLedgerService)
            cur.execute("""
                DELETE FROM doctor_slot_bookings
                WHERE status = 'HELD'
                  AND hold_expires_at <= NOW()
                  AND (
                    (contract_id = %s::uuid AND slot_date = %s::date)
                    OR (doctor_id = %s::uuid AND slot_date = %s::date AND slot_window = %s)
                  )
            """, (enc["contract_id"], target_date, enc["doctor_id"], target_date, target_slot))

            cur.execute("""
                SELECT encounter_id::text, status FROM doctor_slot_bookings
                WHERE contract_id = %s::uuid
                  AND slot_date = %s::date
                  AND encounter_id IS DISTINCT FROM %s::uuid
                LIMIT 1
            """, (enc["contract_id"], target_date, encounter_id))
            c_conflict = cur.fetchone()
            if c_conflict:
                ref = c_conflict["encounter_id"] or f"status={c_conflict['status']}"
                raise RuntimeError(f"Xung đột (contract_id, slot_date): hợp đồng đã có lịch ({ref}) vào ngày {target_date}.")

            cur.execute("""
                SELECT contract_id::text, status FROM doctor_slot_bookings
                WHERE doctor_id = %s::uuid
                  AND slot_date = %s::date
                  AND slot_window = %s
                  AND encounter_id IS DISTINCT FROM %s::uuid
                LIMIT 1
            """, (enc["doctor_id"], target_date, target_slot, encounter_id))
            d_conflict = cur.fetchone()
            if d_conflict:
                raise RuntimeError(f"Xung đột (doctor_id, slot_date, slot_window): bác sĩ đã có ca {target_slot} ngày {target_date}.")

            next_cancel_reason = rebuild_cancel_reason(enc["cancel_reason"], target_slot, dev_start, dev_end)

            # Luôn mở lại trạng thái CONFIRMED để gia đình có thể xác nhận bác sĩ đến
            cur.execute("""
                UPDATE encounters
                SET scheduled_date = %s::date,
                    scheduled_time = %s::time,
                    slot_window = %s,
                    cancel_reason = %s,
                    encounter_status = 'CONFIRMED',
                    confirmed_at = COALESCE(confirmed_at, NOW()),
                    family_confirmed_arrival_at = NULL,
                    doctor_completed_at = NULL,
                    late_completion_reason = NULL,
                    record_overdue_at = NULL,
                    reminder_21h_sent_at = NULL,
                    reminder_24h_sent_at = NULL,
                    reminder_2h_sent_at = NULL,
                    reminder_30m_overdue_sent_at = NULL,
                    overdue_escalated_at = NULL,
                    on_the_way_at = NULL,
                    arrived_at = NULL,
                    needs_reschedule = false,
                    reschedule_notice = NULL,
                    expires_at = NULL,
                    updated_at = NOW()
                WHERE id = %s::uuid
            """, (target_date, target_time, target_slot, next_cancel_reason, encounter_id))

            cur.execute("SELECT id::text FROM doctor_slot_bookings WHERE encounter_id = %s::uuid", (encounter_id,))
            booking = cur.fetchone()
            if booking:
                cur.execute("""
                    UPDATE doctor_slot_bookings
                    SET slot_date = %s::date,
                        slot_window = %s,
                        status = 'BOOKED',
                        hold_expires_at = NULL
                    WHERE id = %s::uuid
                """, (target_date, target_slot, booking["id"]))
            else:
                cur.execute("""
                    INSERT INTO doctor_slot_bookings (doctor_id, contract_id, encounter_id, slot_date, slot_window, visit_type, status)
                    VALUES (%s::uuid, %s::uuid, %s::uuid, %s::date, %s, 'HOME_VISIT', 'BOOKED')
                """, (enc["doctor_id"], enc["contract_id"], encounter_id, target_date, target_slot))
    print("OK")
finally:
    conn.close()
'@

  return (Invoke-PgPython -Db $Db -PyCode $py -ExtraArgs @($EncounterId, $TargetDate, $TargetTime, $TargetSlot, $DevStartTime, $DevEndTime))
}

function Format-WindowLabel {
  param($Visit)
  if ($Visit.dev_session_start -and $Visit.dev_session_end) {
    $ds = if ($Visit.dev_session_start.Length -ge 5) { $Visit.dev_session_start.Substring(0, 5) } else { $Visit.dev_session_start }
    $de = if ($Visit.dev_session_end.Length -ge 5) { $Visit.dev_session_end.Substring(0, 5) } else { $Visit.dev_session_end }
    return "DEV $ds-$de ($($Visit.slot_window))"
  }
  if ($Visit.slot_window -eq "AFTERNOON") {
    return "AFTERNOON (13:30-17:30)"
  }
  return "MORNING (08:00-11:30)"
}

function Show-VisitsTable {
  param([array]$Visits)
  if (-not $Visits -or $Visits.Count -eq 0) {
    Write-Host "`n[!] Không tìm thấy buổi khám tại nhà nào phù hợp." -ForegroundColor Yellow
    return
  }
  Write-Host ""
  for ($i = 0; $i -lt $Visits.Count; $i++) {
    $v = $Visits[$i]
    $idx = $i + 1
    $arrival = if ($v.arrival_confirmed_at) { "Đã check-in" } else { "Chưa check-in" }
    $windowLabel = Format-WindowLabel -Visit $v
    Write-Host ("[{0}] {1} {2} | {3} | {4} ({5})" -f $idx, $v.scheduled_date, $v.scheduled_time, $windowLabel, $v.encounter_status, $arrival) -ForegroundColor Cyan
    Write-Host ("    Email: {0} ({1}) | HĐ: {2} [{3}] | Gói: {4}" -f $v.family_email, $v.family_name, $v.contract_number, $v.contract_status, $v.package_name)
    Write-Host ("    Bác sĩ: {0} | Encounter ID: {1}" -f $v.doctor_name, $v.encounter_id) -ForegroundColor DarkGray
  }
}

function Resolve-TargetDate {
  param(
    [string]$RawDate,
    [string]$FallbackDate
  )
  $todayVn = (Get-Date).ToUniversalTime().AddHours(7).ToString("yyyy-MM-dd")
  $trimmed = if ($null -eq $RawDate) { "" } else { $RawDate.Trim() }
  if ([string]::IsNullOrWhiteSpace($trimmed)) {
    $nextDate = $FallbackDate
  } elseif ($trimmed.ToUpper() -in @("T", "TODAY")) {
    $nextDate = $todayVn
  } else {
    $nextDate = $trimmed
  }
  $parsedDate = [datetime]::MinValue
  if (-not [datetime]::TryParseExact($nextDate, "yyyy-MM-dd", [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None, [ref]$parsedDate)) {
    throw "Ngày không hợp lệ (cần YYYY-MM-DD hợp lệ): '$nextDate'"
  }
  return $nextDate
}

function Resolve-TargetWindow {
  param(
    $Target,
    [string]$SlotArg = "",
    [string]$StartRaw = "",
    [string]$EndRaw = ""
  )
  $hasCustomRange = (-not [string]::IsNullOrWhiteSpace($StartRaw)) -or (-not [string]::IsNullOrWhiteSpace($EndRaw))
  if ($hasCustomRange) {
    $startHms = Parse-TimeHms -Raw $StartRaw
    if (-not $startHms) {
      throw "Giờ bắt đầu không hợp lệ (cần HH:mm từ 00:00 đến 23:59): '$StartRaw'"
    }
    $endHms = Parse-TimeHms -Raw $EndRaw
    if (-not $endHms) {
      throw "Giờ kết thúc không hợp lệ (cần HH:mm từ 00:00 đến 23:59): '$EndRaw'"
    }
    if ($startHms -ge $endHms) {
      throw "Giờ bắt đầu ($startHms) phải nhỏ hơn giờ kết thúc ($endHms)."
    }
    $startHour = [int]($startHms.Split(':')[0])
    $nextSlot = if ($startHour -lt 12) { "MORNING" } else { "AFTERNOON" }
    return @{
      Slot     = $nextSlot
      Time     = $startHms
      DevStart = $startHms
      DevEnd   = $endHms
    }
  }

  $normSlot = if ($null -eq $SlotArg) { "" } else { $SlotArg.Trim().ToUpper() }
  if ([string]::IsNullOrWhiteSpace($normSlot)) {
    return @{
      Slot     = $Target.slot_window
      Time     = $Target.scheduled_time
      DevStart = if ($Target.dev_session_start -and $Target.dev_session_end) { [string]$Target.dev_session_start } else { "" }
      DevEnd   = if ($Target.dev_session_start -and $Target.dev_session_end) { [string]$Target.dev_session_end } else { "" }
    }
  }
  if ($normSlot -in @("1", "MORNING")) {
    return @{ Slot = "MORNING"; Time = "08:00:00"; DevStart = ""; DevEnd = "" }
  }
  if ($normSlot -in @("2", "AFTERNOON")) {
    return @{ Slot = "AFTERNOON"; Time = "13:30:00"; DevStart = ""; DevEnd = "" }
  }
  throw "Khung giờ không hợp lệ (chỉ nhận MORNING/AFTERNOON hoặc 1/2): '$SlotArg'"
}

function Confirm-And-ApplyReschedule {
  param(
    [hashtable]$Db,
    $Target,
    [string]$NextDate,
    [hashtable]$WindowSpec,
    [switch]$AutoConfirm
  )
  $currentWindow = Format-WindowLabel -Visit $Target
  $newWindowText = if ($WindowSpec.DevStart -and $WindowSpec.DevEnd) {
    "$($WindowSpec.DevStart) - $($WindowSpec.DevEnd) (slot: $($WindowSpec.Slot))"
  } else {
    if ($WindowSpec.Slot -eq "AFTERNOON") { "13:30:00 - 17:30:00 (AFTERNOON)" } else { "08:00:00 - 11:30:00 (MORNING)" }
  }

  Write-Host "`n--- XÁC NHẬN THAY ĐỔI ---" -ForegroundColor Yellow
  Write-Host "Email gia đình   : $($Target.family_email)"
  Write-Host "Hợp đồng         : $($Target.contract_number) [$($Target.contract_status)]"
  Write-Host "Encounter ID     : $($Target.encounter_id)"
  Write-Host "Lịch cũ          : $($Target.scheduled_date) $($Target.scheduled_time) | $currentWindow"
  Write-Host "Lịch mới         : $NextDate | $newWindowText" -ForegroundColor Green
  Write-Host "Mở xác nhận đến  : CONFIRMED (xóa check-in & hoàn tất cũ để gia đình xác nhận bác sĩ đến)" -ForegroundColor Green

  if (-not $AutoConfirm) {
    $confirm = Read-Prompt "Xác nhận ghi vào DB? [y/N]"
    if ($confirm.Trim().ToLower() -notin @("y", "yes")) {
      Write-Host "Đã hủy thao tác." -ForegroundColor Yellow
      return $false
    }
  }

  $null = Apply-Reschedule -Db $Db -EncounterId $Target.encounter_id -TargetDate $NextDate -TargetTime $WindowSpec.Time -TargetSlot $WindowSpec.Slot -DevStartTime $WindowSpec.DevStart -DevEndTime $WindowSpec.DevEnd
  Write-Host "[OK] Đã cập nhật lịch + khoảng giờ mới và mở lại xác nhận bác sĩ đến cho gia đình!" -ForegroundColor Green
  return $true
}

function Prompt-RescheduleFlow {
  param(
    [hashtable]$Db,
    [array]$Visits
  )
  if (-not $Visits -or $Visits.Count -eq 0) { return }
  $pickRaw = Read-Prompt "`nNhập số thứ tự buổi khám muốn sửa (Enter để quay lại)"
  if ([string]::IsNullOrWhiteSpace($pickRaw)) { return }
  if (-not ($pickRaw -match '^\d+$')) {
    Write-Host "[!] Số thứ tự không hợp lệ." -ForegroundColor Red
    return
  }
  $pick = [int]$pickRaw
  if ($pick -lt 1 -or $pick -gt $Visits.Count) {
    Write-Host "[!] Số thứ tự nằm ngoài danh sách." -ForegroundColor Red
    return
  }
  $target = $Visits[$pick - 1]

  if ($target.contract_status -ne "ACTIVE") {
    Write-Host "[CẢNH BÁO] Hợp đồng đang ở trạng thái '$($target.contract_status)' (không phải ACTIVE). Gia đình sẽ chưa bấm xác nhận bác sĩ đến được nếu hợp đồng chưa ACTIVE." -ForegroundColor Yellow
  }

  $todayVn = (Get-Date).ToUniversalTime().AddHours(7).ToString("yyyy-MM-dd")
  $dateInput = Read-Prompt "Nhập ngày mới (YYYY-MM-DD), gõ 'T' cho hôm nay ($todayVn), Enter để giữ ($($target.scheduled_date))"
  try {
    $nextDate = Resolve-TargetDate -RawDate $dateInput -FallbackDate $target.scheduled_date
  }
  catch {
    Write-Host "[!] $($_.Exception.Message)" -ForegroundColor Red
    return
  }

  $currentWindow = Format-WindowLabel -Visit $target
  Write-Host "`nChọn khung giờ:"
  Write-Host "  [1] Khung Sáng mặc định (08:00 - 11:30)"
  Write-Host "  [2] Khung Chiều mặc định (13:30 - 17:30)"
  Write-Host "  [3] Nhập khoảng giờ bắt đầu & kết thúc thay thế (VD: 00:00 -> 02:00)"
  Write-Host "  [Enter] Giữ nguyên ($currentWindow)"
  $slotInput = (Read-Prompt "Lựa chọn khung giờ").Trim()

  $startRaw = ""
  $endRaw = ""
  $slotArg = $slotInput
  if ($slotInput -eq "3") {
    $slotArg = ""
    $startRaw = Read-Prompt "Nhập giờ BẮT ĐẦU mới (HH:mm hoặc HH:mm:ss, VD: 00:00)"
    $endRaw = Read-Prompt "Nhập giờ KẾT THÚC mới (HH:mm hoặc HH:mm:ss, VD: 02:00)"
  } elseif ($slotInput -notin @("", "1", "2")) {
    Write-Host "[!] Lựa chọn khung giờ không hợp lệ." -ForegroundColor Red
    return
  }

  try {
    $windowSpec = Resolve-TargetWindow -Target $target -SlotArg $slotArg -StartRaw $startRaw -EndRaw $endRaw
    $null = Confirm-And-ApplyReschedule -Db $Db -Target $target -NextDate $nextDate -WindowSpec $windowSpec
  }
  catch {
    Write-Host "[LỖI] $($_.Exception.Message)" -ForegroundColor Red
  }
}

# === ENTRY POINT ===
try {
  $db = Load-DbConfigFromEnv -Path $EnvPath
}
catch {
  Write-Host "[LỖI] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}

$isCliMode = ($Email -or $ContractNumber -or $EncounterId -or $List -or $Today -or $Date -or $Slot -or $StartTime -or $EndTime -or $Index -gt 0 -or $Yes)
if ($isCliMode) {
  $mode = $null
  $keyword = ""
  if ($EncounterId) {
    $mode = "encounter"; $keyword = $EncounterId.Trim()
  } elseif ($ContractNumber) {
    $mode = "contract"; $keyword = $ContractNumber.Trim()
  } elseif ($Email) {
    $mode = "email"; $keyword = $Email.Trim()
  } elseif ($List) {
    $mode = "recent"; $keyword = ""
  } else {
    Write-Host "[LỖI] Cần truyền -Email, -ContractNumber, -EncounterId hoặc -List khi chạy 1 lệnh." -ForegroundColor Red
    exit 1
  }

  $results = @(Find-HomeVisits -Db $db -Mode $mode -Keyword $keyword)
  Show-VisitsTable -Visits $results
  if (-not $results -or $results.Count -eq 0) { exit 1 }
  if ($List -and -not ($Today -or $Date -or $Slot -or $StartTime -or $EndTime -or $Index -gt 0 -or $Yes)) { exit 0 }

  $target = $null
  if ($Index -gt 0) {
    if ($Index -gt $results.Count) {
      Write-Host "[LỖI] -Index $Index vượt quá số lượng kết quả ($($results.Count))." -ForegroundColor Red
      exit 1
    }
    $target = $results[$Index - 1]
  } elseif ($results.Count -eq 1) {
    $target = $results[0]
  } else {
    Write-Host "`n[LỖI] Tìm thấy $($results.Count) buổi khám. Hãy chỉ định thêm -Index <stt> hoặc -EncounterId <uuid>." -ForegroundColor Red
    exit 1
  }

  if ($target.contract_status -ne "ACTIVE") {
    Write-Host "[CẢNH BÁO] Hợp đồng đang ở trạng thái '$($target.contract_status)' (không phải ACTIVE)." -ForegroundColor Yellow
  }

  try {
    $rawDate = if ($Today) { "T" } else { $Date }
    $nextDate = Resolve-TargetDate -RawDate $rawDate -FallbackDate $target.scheduled_date
    $windowSpec = Resolve-TargetWindow -Target $target -SlotArg $Slot -StartRaw $StartTime -EndRaw $EndTime
    $applied = Confirm-And-ApplyReschedule -Db $db -Target $target -NextDate $nextDate -WindowSpec $windowSpec -AutoConfirm:$Yes
    if (-not $applied) { exit 2 }
    exit 0
  }
  catch {
    Write-Host "[LỖI] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  }
}

$lastResults = @()
while ($true) {
  Write-Host "`n============================================================" -ForegroundColor DarkCyan
  Write-Host " FAMIDOC DEV - ĐỔI KHUNG GIỜ & MỞ XÁC NHẬN ĐẾN (HOME_VISIT)" -ForegroundColor White
  Write-Host " DB: $($db.Host):$($db.Port)/$($db.Database)" -ForegroundColor DarkGray
  Write-Host "============================================================" -ForegroundColor DarkCyan
  Write-Host " [1] Tìm theo Email gia đình"
  Write-Host " [2] Tìm theo Số hợp đồng"
  Write-Host " [3] Tìm theo Encounter ID"
  Write-Host " [4] Liệt kê 15 buổi khám tại nhà đang mở gần nhất"
  if ($lastResults.Count -gt 0) {
    Write-Host " [5] Chọn lại từ kết quả vừa tìm ($($lastResults.Count) buổi)" -ForegroundColor Green
  }
  Write-Host " [0] Thoát"

  $choice = (Read-Prompt "`nChọn chức năng").Trim()
  switch ($choice) {
    "1" {
      $email = (Read-Prompt "Nhập email gia đình (có thể nhập một phần)").Trim()
      if ($email) {
        $lastResults = @(Find-HomeVisits -Db $db -Mode "email" -Keyword $email)
        Show-VisitsTable -Visits $lastResults
        Prompt-RescheduleFlow -Db $db -Visits $lastResults
      }
    }
    "2" {
      $contract = (Read-Prompt "Nhập số hợp đồng (có thể nhập một phần)").Trim()
      if ($contract) {
        $lastResults = @(Find-HomeVisits -Db $db -Mode "contract" -Keyword $contract)
        Show-VisitsTable -Visits $lastResults
        Prompt-RescheduleFlow -Db $db -Visits $lastResults
      }
    }
    "3" {
      $encId = (Read-Prompt "Nhập Encounter ID (UUID)").Trim()
      if ($encId) {
        $lastResults = @(Find-HomeVisits -Db $db -Mode "encounter" -Keyword $encId)
        Show-VisitsTable -Visits $lastResults
        Prompt-RescheduleFlow -Db $db -Visits $lastResults
      }
    }
    "4" {
      $lastResults = @(Find-HomeVisits -Db $db -Mode "recent")
      Show-VisitsTable -Visits $lastResults
      Prompt-RescheduleFlow -Db $db -Visits $lastResults
    }
    "5" {
      if ($lastResults.Count -gt 0) {
        Show-VisitsTable -Visits $lastResults
        Prompt-RescheduleFlow -Db $db -Visits $lastResults
      }
    }
    "0" {
      Write-Host "Tạm biệt!"
      break
    }
    default {
      Write-Host "[!] Lựa chọn không hợp lệ." -ForegroundColor Yellow
    }
  }
  if ($choice -eq "0") { break }
}
