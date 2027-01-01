"""Run from desktop with Chrome installed. Uses synthetic audio in an isolated profile."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Thread
import json
import os
import shutil
import subprocess

source = subprocess.check_output(['node', '-e', """
const ts = require('typescript')
const input = require('fs').readFileSync('src/features/voiceCapture.ts','utf8')
process.stdout.write(ts.transpileModule(input, {compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022
}}).outputText)
"""])
page = b"""<title>Voice test</title><script>
const cb = result => fetch('/result', {method:'POST', body:JSON.stringify(result)})

import('/capture.js').then(async m=>{
  const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  let stream
  navigator.mediaDevices.getUserMedia=async opts=>(stream=await get(opts))
  let frames=0,live=false
  const samples=await m.record(new AbortController().signal,(stop,streaming)=>{
    live=streaming
    setTimeout(stop,1500)
  },s=>{ if(s.length) frames++ })
  const pcm=m.encodeSamples(samples)
  const track=stream.getTracks()[0]
  const ctrl=new AbortController()
  let cancelled
  try { await m.record(ctrl.signal,()=>setTimeout(()=>ctrl.abort(),300),()=>{}) } catch(e){cancelled=String(e)}
  cb([atob(pcm).length,track.readyState,cancelled,stream.getTracks()[0].readyState, live, frames])
}).catch(e=>cb(String(e)))
</script>"""
results = Queue()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/voice-pcm.js':
            self.send_response(200)
            self.send_header('Content-type', 'text/javascript')
            self.end_headers()
            self.wfile.write(Path('public/voice-pcm.js').read_bytes())
            return
        script = self.path == '/capture.js'
        self.send_response(200)
        self.send_header('Content-type', 'text/javascript' if script else 'text/html')
        self.end_headers()
        self.wfile.write(source if script else page)

    def do_POST(self):
        if self.path != '/result':
            self.send_error(404)
            return
        data = self.rfile.read(min(1024, int(self.headers['Content-Length'])))
        self.send_response(204)
        self.end_headers()
        results.put(json.loads(data))


chrome = (os.environ.get('CHROME_BIN') or shutil.which('google-chrome') or shutil.which('chromium')
          or Path(os.environ.get('ProgramFiles', '')) / 'Google/Chrome/Application/chrome.exe')
with HTTPServer(('127.0.0.1', 0), Handler) as server, TemporaryDirectory() as profile:
    Thread(target=server.serve_forever, daemon=True).start()
    child = subprocess.Popen([
        chrome, '--headless=new', '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream', '--no-first-run', '--disable-background-networking',
        '--user-data-dir=' + profile, 'http://127.0.0.1:' + str(server.server_port),
    ])
    try:
        result = results.get(timeout=25)
        print('Synthetic recording bytes, track and cancellation:', result)
        assert isinstance(result, list) and 30000 < result[0] < 72000
        assert result[1:5] == ['ended', 'cancelled', 'ended', True]
        assert result[5] > 4
    finally:
        server.shutdown()
        child.terminate()
        child.wait(timeout=10)
