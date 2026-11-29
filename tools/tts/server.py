#!/usr/bin/env python3
"""Voce AI dell'ingegnere: Qwen3-TTS (Apache 2.0) sul Mac con MLX, gratis e senza internet dopo il primo download.

Resta acceso con il modello già caricato e riproduce la voce mentre la genera (si sente dopo meno di un secondo).
Lo avvia l'app (server/ai-voice.js); si può provare anche da solo:

  models/tts/.venv/bin/python tools/tts/server.py --port 18777
  curl -X POST localhost:18777/say -d '{"text": "Box questo giro."}'

POST /say  {"text", "speaker"?, "instruct"?, "language"? ("Italian" | "English")}  → riproduce e risponde a fine frase {"ok", "interrupted", "seconds"}
POST /render {"text", "speaker"?}             → restituisce il WAV senza riprodurlo (prove)
POST /stop                                   → zittisce subito
GET  /health                                 → {"ok", "model", "speakers"}
"""

import argparse
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import io

import numpy as np
import soundfile as sf
import sounddevice as sd
from mlx_audio.tts.utils import load_model

DEFAULT_MODEL = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-6bit"
DEFAULT_INSTRUCT = "Calmo, deciso e concentrato, come un ingegnere di Formula 1 via radio al pilota."
INSTRUCT = {"Italian": DEFAULT_INSTRUCT, "English": "Calm, decisive and focused, like a Formula 1 race engineer on the radio to the driver."}

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=18777)
parser.add_argument("--model", default=DEFAULT_MODEL)
parser.add_argument("--speaker", default="Aiden")
parser.add_argument("--instruct", default=DEFAULT_INSTRUCT)
args = parser.parse_args()

model = load_model(args.model)
SR = model.sample_rate
DESIGN = "VoiceDesign" in args.model
lock = threading.Lock()  # una frase alla volta
stop_flag = threading.Event()


def generate(text, speaker, instruct, language="Italian"):
    """Pezzi di audio man mano che vengono generati."""
    if DESIGN:
        it = model.generate_voice_design(text=text, language=language, instruct=instruct, stream=True, streaming_interval=0.4)
    else:
        it = model.generate_custom_voice(text=text, speaker=speaker, language=language, instruct=instruct, stream=True, streaming_interval=0.4)
    for r in it:
        yield np.asarray(r.audio, dtype=np.float32).reshape(-1)


def speak(text, speaker, instruct, language="Italian"):
    stop_flag.clear()
    played = 0
    with sd.OutputStream(samplerate=SR, channels=1, dtype="float32") as out:
        for chunk in generate(text, speaker, instruct, language):
            if stop_flag.is_set():
                return True, played / SR
            # scrivo a pezzi piccoli per potermi fermare subito
            for i in range(0, len(chunk), SR // 10):
                if stop_flag.is_set():
                    out.abort()
                    return True, played / SR
                part = chunk[i:i + SR // 10]
                out.write(part)
                played += len(part)
    return False, played / SR


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {"ok": True, "model": args.model, "speaker": args.speaker, "design": DESIGN})
        self.reply(404, {"error": "percorso sconosciuto"})

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        data = json.loads(self.rfile.read(n) or b"{}") if n else {}
        language = data.get("language") if data.get("language") in INSTRUCT else "Italian"
        instruct = data.get("instruct") or (args.instruct if language == "Italian" else INSTRUCT[language])
        if self.path == "/stop":
            stop_flag.set()
            return self.reply(200, {"ok": True})
        if self.path == "/render":
            text = str(data.get("text") or "").strip()
            t0 = time.time()
            with lock:
                chunks, first = [], None
                for c in generate(text, data.get("speaker") or args.speaker, instruct, language):
                    if first is None:
                        first = time.time() - t0
                    chunks.append(c)
            audio = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)
            buf = io.BytesIO()
            sf.write(buf, audio, SR, format="WAV")
            body = buf.getvalue()
            self.send_response(200)
            self.send_header("content-type", "audio/wav")
            self.send_header("x-first-chunk-ms", str(round((first or 0) * 1000)))
            self.send_header("x-total-ms", str(round((time.time() - t0) * 1000)))
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/say":
            text = str(data.get("text") or "").strip()
            if not text:
                return self.reply(400, {"error": "testo vuoto"})
            stop_flag.set()  # una nuova frase interrompe quella in corso
            with lock:
                t0 = time.time()
                try:
                    interrupted, seconds = speak(text, data.get("speaker") or args.speaker, instruct, language)
                except Exception as e:  # noqa: BLE001 — l'app ripiega sulla voce del Mac
                    return self.reply(500, {"error": str(e)})
                return self.reply(200, {"ok": True, "interrupted": interrupted, "seconds": round(seconds, 2), "ms": round((time.time() - t0) * 1000)})
        self.reply(404, {"error": "percorso sconosciuto"})


# riscaldamento: la prima generazione compila i kernel MLX
list(generate("Pronto.", args.speaker, args.instruct))
print(f"PRONTO porta {args.port} modello {args.model}", flush=True)
ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
