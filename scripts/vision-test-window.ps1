# A test window with known colours for scripts/verify-vision.mjs: four solid quadrants (red, green, blue, white) and a black bar with text.
# It stays on top, prints its window handle on one line, and closes itself after the given number of seconds.
param([int]$Seconds = 60, [int]$X = 200, [int]$Y = 200)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'NAS Vision Test'
$form.FormBorderStyle = 'FixedSingle'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point $X, $Y
$form.ClientSize = New-Object System.Drawing.Size 800, 500
$form.TopMost = $true
$colours = @([System.Drawing.Color]::FromArgb(255, 0, 0), [System.Drawing.Color]::FromArgb(0, 255, 0), [System.Drawing.Color]::FromArgb(0, 0, 255), [System.Drawing.Color]::FromArgb(255, 255, 255))
for ($i = 0; $i -lt 4; $i++) {
  $panel = New-Object System.Windows.Forms.Panel
  $panel.BackColor = $colours[$i]
  $panel.Location = New-Object System.Drawing.Point (($i % 2) * 400), ([math]::Floor($i / 2) * 220)
  $panel.Size = New-Object System.Drawing.Size 400, 220
  $form.Controls.Add($panel)
}
$bar = New-Object System.Windows.Forms.Label
$bar.BackColor = [System.Drawing.Color]::Black
$bar.ForeColor = [System.Drawing.Color]::White
$bar.Font = New-Object System.Drawing.Font 'Segoe UI', 20
$bar.Text = 'NAS VISION 0123456789'
$bar.Location = New-Object System.Drawing.Point 0, 440
$bar.Size = New-Object System.Drawing.Size 800, 60
$form.Controls.Add($bar)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $Seconds * 1000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
$form.Add_Shown({ [Console]::Out.WriteLine([int64]$form.Handle); [Console]::Out.Flush() })
[System.Windows.Forms.Application]::Run($form)
