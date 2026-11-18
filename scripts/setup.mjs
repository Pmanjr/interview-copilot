#!/usr/bin/env node
// Creates the Python venv for the STT sidecar and installs faster-whisper,
// with the CUDA runtime libraries when an NVIDIA GPU is present.
//
//   npm run setup               full setup, pre-downloads the default Whisper model
//   npm run setup -- --no-model skip the model download
//   npm run setup -- --cpu      skip the CUDA libraries even if an NVIDIA GPU is found

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
const isWin = process.platform === 'win32'
const venvDir = join(root, '.venv')
const venvPython = isWin ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')

function run(cmd, cmdArgs, opts = {}) {
  console.log(`\n> ${cmd} ${cmdArgs.join(' ')}`)
  const res = spawnSync(cmd, cmdArgs, { stdio: 'inherit', cwd: root, ...opts })
  if (res.status !== 0) {
    console.error(`\nCommand failed (${res.status ?? res.error?.message}).`)
    process.exit(1)
  }
}

function probe(cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, { encoding: 'utf8' })
  return res.status === 0 ? (res.stdout || res.stderr).trim() : null
}

function findPython() {
  // Prefer versions with the widest wheel coverage for CTranslate2 / onnxruntime.
  const candidates = isWin
    ? [['py', ['-3.12']], ['py', ['-3.11']], ['py', ['-3.10']], ['py', ['-3.13']], ['python', []]]
    : [['python3.12', []], ['python3.11', []], ['python3.10', []], ['python3', []]]
  for (const [cmd, pre] of candidates) {
    const version = probe(cmd, [...pre, '--version'])
    if (version) return { cmd, pre, version }
  }
  return null
}

if (!existsSync(venvPython)) {
  const py = findPython()
  if (!py) {
    console.error('Python 3.10+ not found. Install Python 3.12 from python.org, then re-run npm run setup.')
    process.exit(1)
  }
  console.log(`Creating venv with ${py.version}`)
  run(py.cmd, [...py.pre, '-m', 'venv', venvDir])
} else {
  console.log(`Using existing venv: ${venvDir}`)
}

run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'])
run(venvPython, ['-m', 'pip', 'install', '-r', join('sidecar', 'requirements.txt')])
// Only the bundled ONNX model is used, run on onnxruntime. --no-deps keeps torch out.
run(venvPython, ['-m', 'pip', 'install', '--no-deps', 'silero-vad>=5.1'])

const gpu = args.has('--cpu') ? null : probe('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'])
if (gpu) {
  console.log(`\nNVIDIA GPU found: ${gpu.split('\n')[0]}. Installing the CUDA 12 runtime (cuBLAS + cuDNN 9).`)
  run(venvPython, ['-m', 'pip', 'install', 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12>=9,<10'])
} else {
  console.log('\nNo NVIDIA GPU found (nvidia-smi missing). Transcription will run on the CPU.')
}

if (!args.has('--no-model')) {
  console.log('\nPre-downloading the default Whisper model (small.en, about 480 MB)...')
  run(venvPython, [
    '-c',
    "from faster_whisper import WhisperModel; WhisperModel('small.en', device='cpu', compute_type='int8'); print('model ready')"
  ])
}

console.log('\nSetup complete. Start the app with: npm run dev')
