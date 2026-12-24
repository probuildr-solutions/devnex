// Voice commands, recognized on this computer by Windows speech (System.Speech). No audio leaves
// the machine, and the recognizer only knows the phrases the app gives it. The microphone is in use
// only between voiceStart and voiceStop.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { VoiceEvent } from '../../../packages/contracts/voice.ts'

// Passed as one argument, so it holds no double quotes. Phrases arrive on stdin, never in the script.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Send-Event($payload) { [Console]::Out.WriteLine((ConvertTo-Json -Compress $payload)) }
try {
  Add-Type -AssemblyName System.Speech
  $culture = [System.Globalization.CultureInfo]::GetCultureInfo('en-US')
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
  if ($env:DEVNEX_VOICE_WAVE) { $engine.SetInputToWaveFile($env:DEVNEX_VOICE_WAVE) } else { $engine.SetInputToDefaultAudioDevice() }
  $lines = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
  $next = $lines.ReadLineAsync()
  # A microphone is listened to without a break, so no word is lost between two listens. The UI
  # tests take their recording one utterance at a time instead, to keep pace with the screen.
  $stepwise = [bool]$env:DEVNEX_VOICE_STEPWISE
  if (-not $stepwise) {
    foreach ($name in 'SpeechRecognized', 'SpeechRecognitionRejected', 'AudioSignalProblemOccurred') {
      Register-ObjectEvent -InputObject $engine -EventName $name -SourceIdentifier $name | Out-Null
    }
  }
  $grammar = $null
  while ($true) {
    if ($next.IsCompleted) {
      if ($null -eq $next.Result) { break }
      $phrases = [string[]](ConvertFrom-Json $next.Result)
      $builder = New-Object System.Speech.Recognition.GrammarBuilder
      $builder.Culture = $culture
      $builder.Append((New-Object System.Speech.Recognition.Choices(,$phrases)))
      $previous = $grammar
      $grammar = New-Object System.Speech.Recognition.Grammar($builder)
      $engine.LoadGrammar($grammar)
      if ($previous) { $engine.UnloadGrammar($previous) }
      else {
        if (-not $stepwise) { $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple) }
        Send-Event @{ type = 'ready' }
      }
      $next = $lines.ReadLineAsync()
    }
    if (-not $grammar) { Start-Sleep -Milliseconds 50; continue }
    if ($stepwise) {
      # A recording runs out, and then there is nothing left to hear.
      try { $result = $engine.Recognize([TimeSpan]::FromSeconds(2)) } catch { $result = $null }
      # A recording is read far faster than it was spoken: give the app time to act and send new phrases.
      if ($result) { Send-Event @{ type = 'heard'; text = $result.Text; confidence = [double]$result.Confidence }; Start-Sleep -Seconds 3 }
      else { Start-Sleep -Milliseconds 200 }
      continue
    }
    foreach ($item in @(Get-Event)) {
      $details = $item.SourceEventArgs
      if ($item.SourceIdentifier -eq 'AudioSignalProblemOccurred') { Send-Event @{ type = 'trouble'; problem = [string]$details.AudioSignalProblem } }
      elseif ($details.Result.Text) { Send-Event @{ type = 'heard'; text = $details.Result.Text; confidence = [double]$details.Result.Confidence } }
      Remove-Event -EventIdentifier $item.EventIdentifier
    }
    Start-Sleep -Milliseconds 80
  }
} catch {
  Send-Event @{ type = 'stopped'; message = $_.Exception.Message }
}
`

const phrasesSchema = z.array(z.string().regex(/^[a-z0-9 ]{1,80}$/)).min(1).max(800)

export function createVoice(send: (event: VoiceEvent) => void) {
  let child: ChildProcessWithoutNullStreams | undefined

  const stop = () => {
    const running = child
    child = undefined
    running?.kill()
  }

  return {
    stop,
    async voiceStart(input: unknown) {
      const phrases = phrasesSchema.parse(input)
      if (process.platform !== 'win32') throw new Error('Voice commands need Windows speech recognition')
      stop()
      const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const running = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true })
      child = running
      let reported = false
      createInterface({ input: running.stdout }).on('line', (line) => {
        if (child !== running) return
        try {
          const event = JSON.parse(line) as VoiceEvent
          if (event.type === 'stopped') reported = true
          send(event)
        } catch {
          // Anything that is not one of our events is ignored.
        }
      })
      running.stderr.resume()
      running.stdin.on('error', () => {})
      const ended = (message?: string) => {
        if (child !== running) return
        child = undefined
        if (!reported) send({ type: 'stopped', message })
      }
      running.on('error', (error) => ended(error.message))
      running.on('close', () => ended('Speech recognition stopped'))
      running.stdin.write(`${JSON.stringify(phrases)}\n`)
    },
    async voicePhrases(input: unknown) {
      child?.stdin.write(`${JSON.stringify(phrasesSchema.parse(input))}\n`)
    },
    async voiceStop() {
      stop()
    },
  }
}
