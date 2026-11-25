# A test window for scripts/verify-input.mjs: an edit box, a check box, a short list, a long list to scroll, a click target that counts
# clicks, double clicks and right clicks, a knob that can be dragged with the mouse inside a canvas, and two buttons that switch this
# window's own keyboard layout to Arabic and back. A status line (automation id "status") reports everything, so the checks read it back
# through UI Automation. It stays on top, prints its window handle on one line, restores its keyboard layout and closes itself after the
# given number of seconds.
param([int]$Seconds = 120, [int]$X = 160, [int]$Y = 120)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$state = @{ clicks = 0; dbl = 0; right = 0; ctrlA = 0; drag = $false; start = $null; keys = ''; original = [System.Windows.Forms.InputLanguage]::CurrentInputLanguage }

$form = New-Object System.Windows.Forms.Form
$form.Text = 'NAS Input Test'
$form.FormBorderStyle = 'FixedSingle'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point $X, $Y
$form.ClientSize = New-Object System.Drawing.Size 820, 520
$form.TopMost = $true

function Add-Control($control, $name, $x, $y, $w, $h) {
  $control.Name = $name # becomes the UI Automation id; the accessible name stays the control's own text (the status line is read by it)
  $control.Location = New-Object System.Drawing.Point $x, $y
  $control.Size = New-Object System.Drawing.Size $w, $h
  $form.Controls.Add($control); $control
}

$editor = Add-Control (New-Object System.Windows.Forms.TextBox) 'editor' 10 10 380 110
$editor.Multiline = $true; $editor.AcceptsReturn = $true; $editor.Font = New-Object System.Drawing.Font 'Segoe UI', 12
$editor.Add_KeyDown({ param($s, $e)
  $state.keys = "$($e.Modifiers)+$($e.KeyCode)"
  if ($e.Control -and -not $e.Alt -and $e.KeyCode -eq [System.Windows.Forms.Keys]::A) { $editor.SelectAll(); $state.ctrlA++; $e.SuppressKeyPress = $true }
})
$check = Add-Control (New-Object System.Windows.Forms.CheckBox) 'feature' 10 130 200 24
$check.Text = 'Enable feature'
$short = Add-Control (New-Object System.Windows.Forms.ListBox) 'items' 10 160 180 80
[void]$short.Items.AddRange(@('Alpha', 'Beta', 'Gamma'))
$long = Add-Control (New-Object System.Windows.Forms.ListBox) 'longList' 200 160 190 180
[void]$long.Items.AddRange(@(0..199 | ForEach-Object { "Row $_" }))
$target = Add-Control (New-Object System.Windows.Forms.Panel) 'clickTarget' 10 250 180 90
$target.BackColor = [System.Drawing.Color]::Khaki
$target.Add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { $state.clicks++ } elseif ($e.Button -eq 'Right') { $state.right++ } })
$target.Add_MouseDoubleClick({ param($s, $e) if ($e.Button -eq 'Left') { $state.dbl++ } })

$canvas = Add-Control (New-Object System.Windows.Forms.Panel) 'canvas' 410 10 400 330
$canvas.BackColor = [System.Drawing.Color]::Gainsboro
$knob = New-Object System.Windows.Forms.Panel
$knob.Name = 'knob';$knob.BackColor = [System.Drawing.Color]::RoyalBlue
$knob.Location = New-Object System.Drawing.Point 20, 20; $knob.Size = New-Object System.Drawing.Size 50, 50
$canvas.Controls.Add($knob)
$knob.Add_MouseDown({ param($s, $e) if ($e.Button -eq 'Left') { $state.drag = $true; $state.start = $e.Location } })
$knob.Add_MouseMove({ param($s, $e) if ($state.drag) { $knob.Left += $e.X - $state.start.X; $knob.Top += $e.Y - $state.start.Y } })
$knob.Add_MouseUp({ param($s, $e) $state.drag = $false })

$arabic = Add-Control (New-Object System.Windows.Forms.Button) 'layoutArabic' 410 350 190 32
$arabic.Text = 'Arabic layout'
$arabic.Add_Click({
  $ar = @([System.Windows.Forms.InputLanguage]::InstalledInputLanguages | Where-Object { $_.Culture.Name -like 'ar*' }) | Select-Object -First 1
  if ($ar) { [System.Windows.Forms.InputLanguage]::CurrentInputLanguage = $ar }
})
$other = Add-Control (New-Object System.Windows.Forms.Button) 'layoutOther' 410 390 190 32
$other.Text = 'Other layout'
$other.Add_Click({
  $en = @([System.Windows.Forms.InputLanguage]::InstalledInputLanguages | Where-Object { $_.Culture.Name -notlike 'ar*' }) | Select-Object -First 1
  if ($en) { [System.Windows.Forms.InputLanguage]::CurrentInputLanguage = $en }
})
$restore = Add-Control (New-Object System.Windows.Forms.Button) 'layoutRestore' 620 350 190 32
$restore.Text = 'Restore layout'
$restore.Add_Click({ [System.Windows.Forms.InputLanguage]::CurrentInputLanguage = $state.original })

$status = Add-Control (New-Object System.Windows.Forms.Label) 'status' 10 440 800 60
$status.Font = New-Object System.Drawing.Font 'Consolas', 10
$hasArabic = @([System.Windows.Forms.InputLanguage]::InstalledInputLanguages | Where-Object { $_.Culture.Name -like 'ar*' }).Count -gt 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
  $layout = '{0:X8}' -f [System.Windows.Forms.InputLanguage]::CurrentInputLanguage.Handle.ToInt64()
  $status.Text = "clicks=$($state.clicks);dbl=$($state.dbl);right=$($state.right);top=$($long.TopIndex);knob=$($knob.Left),$($knob.Top);check=$($check.Checked);sel=$($short.SelectedItem);ctrlA=$($state.ctrlA);keys=$($state.keys);layout=$layout;arabicInstalled=$hasArabic"
})
$timer.Start()
$closer = New-Object System.Windows.Forms.Timer
$closer.Interval = $Seconds * 1000
$closer.Add_Tick({ $form.Close() })
$closer.Start()
$form.Add_FormClosing({ try { [System.Windows.Forms.InputLanguage]::CurrentInputLanguage = $state.original } catch { } })
$form.Add_Shown({ [Console]::Out.WriteLine([int64]$form.Handle); [Console]::Out.Flush() })
[System.Windows.Forms.Application]::Run($form)
